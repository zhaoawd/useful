import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canonicalPath } from "./paths.js";
import { loadBudget, evaluate } from "./identity.js";
import { computeAttention } from "./attention.js";
import { hooksInstalledAt } from "./hooks.js";
import { phaseOf } from "./config.js";

/**
 * 18.2 阶段一指标的读出口。
 *
 * 六个指标里只有三个能由程序直接算出（Hook 覆盖率、facts 覆盖率、可行动率）。
 * Ghost Attention 只能提供生命周期数据，最终判定仍需规则测试或输入快照重放；
 * Verification 状态正确率与 Queue 信任度完全依赖人工判断。
 * 这里如实区分，不为了凑满六项而编造数字。
 */

/**
 * 假设 A 的分母不在 AgentBoard 里。
 *
 * 如果 Hook 没触发，系统压根不知道有过一次会话——分子和分母都来自同一个 Hook，
 * 比值会恒等于 1，假设 A 无法证伪。因此分母必须从 Provider 自己的 transcript 取。
 */
const PROVIDER_TRANSCRIPTS = {
  "claude-code": {
    root: () => path.join(os.homedir(), ".claude", "projects"),
    /** 每个 .jsonl 是一次会话；cwd 写在行里，不必猜目录名编码。 */
    readSession(file) {
      let text;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        return null;
      }
      const out = { session_id: path.basename(file, ".jsonl"), cwd: null, first_timestamp: null };
      let scanned = 0;
      for (const line of text.split("\n")) {
        if (!line || scanned++ > 200) break;
        let d;
        try {
          d = JSON.parse(line);
        } catch {
          continue;
        }
        if (!out.cwd && d.cwd) out.cwd = d.cwd;
        if (!out.first_timestamp && d.timestamp) out.first_timestamp = d.timestamp;
        if (d.sessionId) out.session_id = d.sessionId;
        if (out.cwd && out.first_timestamp) break;
      }
      return out.cwd ? out : null;
    },
  },
};

function listProviderSessions(provider, worktreePaths, since) {
  const spec = PROVIDER_TRANSCRIPTS[provider];
  if (!spec) return { available: false, reason: `没有 ${provider} 的 transcript 适配器` };
  const root = spec.root();
  if (!fs.existsSync(root)) {
    return { available: false, reason: `${root} 不存在，无法取得会话总数` };
  }
  const sessions = [];
  for (const dir of fs.readdirSync(root)) {
    const dirPath = path.join(root, dir);
    let entries;
    try {
      if (!fs.statSync(dirPath).isDirectory()) continue;
      entries = fs.readdirSync(dirPath);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith(".jsonl")) continue;
      const file = path.join(dirPath, name);
      const s = spec.readSession(file);
      if (!s) continue;
      // 会话可能从仓库子目录启动，cwd 不等于 worktree 根，必须按前缀归属；
      // 否则这些会话不进分母，覆盖率会偏高。
      if (!belongsTo(canonicalPath(s.cwd), worktreePaths)) continue;
      let mtime = null;
      try {
        mtime = fs.statSync(file).mtime.toISOString();
      } catch {
        /* 文件刚被删除 */
      }
      if (since && mtime && mtime < since) continue;
      sessions.push({ ...s, last_activity_at: mtime });
    }
  }
  return { available: true, root, sessions };
}

/** 会话 cwd 落在某个 worktree 之内即归属于它（子目录启动的会话同样计入分母）。 */
function belongsTo(cwd, worktreePaths) {
  return worktreePaths.some((w) => cwd === w || cwd.startsWith(`${w}${path.sep}`));
}

/** 按 attention_key 对相邻快照做 diff（14.5 / 18.2.B）。 */
export function diffSnapshots(rows) {
  const open = new Map();
  const closed = [];
  const transitions = [];
  const ruleVersionChanges = [];
  let prev = null;

  for (const row of rows) {
    let items;
    try {
      items = JSON.parse(row.output_json);
    } catch {
      continue;
    }
    if (prev && prev.rule_version !== row.rule_version) {
      ruleVersionChanges.push({
        at: row.observed_at,
        from: prev.rule_version,
        to: row.rule_version,
      });
    }
    const byKey = new Map(items.map((i) => [i.attention_key, i]));

    for (const [key, item] of byKey) {
      const existing = open.get(key);
      if (!existing) {
        open.set(key, {
          attention_key: key,
          rule_family: item.rule_family,
          subject: item.subject ?? null,
          first_seen_at: row.observed_at,
          reason: item.reason,
          severity: item.severity,
          // 第一份快照里已经存在的项，其真实出现时刻早于本次观测
          first_seen_is_lower_bound: prev === null,
        });
        continue;
      }
      if (existing.reason !== item.reason) {
        transitions.push({
          attention_key: key,
          at: row.observed_at,
          from: existing.reason,
          to: item.reason,
        });
        existing.reason = item.reason;
        existing.severity = item.severity;
      }
    }

    for (const [key, entry] of [...open]) {
      if (byKey.has(key)) continue;
      open.delete(key);
      closed.push({
        ...entry,
        closed_at: row.observed_at,
        duration_seconds: Math.round(
          (Date.parse(row.observed_at) - Date.parse(entry.first_seen_at)) / 1000,
        ),
      });
    }
    prev = row;
  }

  return { open: [...open.values()], closed, transitions, ruleVersionChanges };
}

/** 18.2.C 可行动率：每个 reason 是否都带 why / clear_when / suggested_action。 */
export function actionability(rows, catalog = PHASE1_REASONS) {
  const byReason = new Map();
  for (const row of rows) {
    let items;
    try {
      items = JSON.parse(row.output_json);
    } catch {
      continue;
    }
    for (const it of items) {
      const key = `${it.rule_family} / ${it.reason}`;
      const ok =
        it.why &&
        Object.keys(it.why).length > 0 &&
        Array.isArray(it.clear_when) &&
        it.clear_when.length > 0 &&
        it.suggested_action &&
        (it.suggested_action.command || it.suggested_action.procedure);
      const prev = byReason.get(key);
      byReason.set(key, {
        reason: key,
        seen: (prev?.seen ?? 0) + 1,
        actionable: (prev?.actionable ?? true) && !!ok,
      });
    }
  }
  const observed = [...byReason.values()];
  // 18.2.C 的目标是"每个 reason 100%"，而不是"历史里出现过的 reason 100%"。
  // 没观测到的 reason 不能算通过，也不能算失败——单列出来。
  const observedNames = new Set(observed.map((r) => r.reason));
  const notObserved = catalog.filter((r) => !observedNames.has(r));
  return {
    reasons: observed,
    catalog_size: catalog.length,
    observed: observed.length,
    actionable: observed.filter((r) => r.actionable).length,
    not_observed: notObserved,
  };
}

/** 阶段一实际会产生的 reason（14.2）。阶段二的 reason 不计入目录。 */
export const PHASE1_REASONS = [
  "checkpoint_problem / missing_facts",
  "verification_problem / no_recipe",
  "verification_problem / no_evidence",
  "verification_problem / failing_current",
  "verification_problem / invalid_evidence",
  "verification_problem / stale_source",
  "verification_problem / stale_spec",
  "attempt_problem / identity_budget_exceeded",
  "attempt_problem / assignment_conflict",
  "attempt_problem / unassigned",
  "repository_problem / git_scan_failed",
];

export function collectMetrics(db, repoId, cwd, { since = null, provider = "claude-code" } = {}) {
  // 不指定窗口时默认从 Hook 安装时刻算起。否则 Hook 覆盖率的分母会包含安装之前的
  // 全部历史会话，得出一个必然极低且无意义的比值。
  const installedAt = hooksInstalledAt(repoId, provider);
  const windowSince = since ?? installedAt;
  const sinceSource = since ? "explicit" : installedAt ? "hooks_installed_at" : "none";
  since = windowSince;
  const attempts = db
    .prepare("SELECT * FROM attempts WHERE repo_id = ? AND removed_at IS NULL")
    .all(repoId);
  // 分母要含试用期内已删除的 worktree：那些会话真实发生过，
  // 只统计当前存在的 worktree 会让覆盖率偏高。
  const allWorktreePaths = db
    .prepare("SELECT worktree_path FROM attempts WHERE repo_id = ?")
    .all(repoId)
    .map((a) => a.worktree_path);

  // --- 假设 A：Hook 覆盖率 ---
  const external = listProviderSessions(provider, allWorktreePaths, since);
  const hookSessions = db
    .prepare("SELECT DISTINCT session_id FROM sessions WHERE repo_id = ? AND provider = ?")
    .all(repoId, provider)
    .map((r) => r.session_id);
  const hookSessionSet = new Set(hookSessions);
  const hook = external.available
    ? {
        available: true,
        transcript_root: external.root,
        provider_sessions: external.sessions.length,
        sessions_with_hook: external.sessions.filter((s) => hookSessionSet.has(s.session_id)).length,
        sessions_without_hook: external.sessions
          .filter((s) => !hookSessionSet.has(s.session_id))
          .map((s) => ({ session_id: s.session_id, last_activity_at: s.last_activity_at }))
          .slice(0, 10),
      }
    : { available: false, reason: external.reason };

  // --- 假设 A：facts 覆盖率（当前快照）---
  const budget = loadBudget(repoId);
  const coverage = [];
  for (const attempt of attempts) {
    const ev = evaluate(repoId, attempt.worktree_path, budget);
    if (ev.availability !== "available") {
      coverage.push({
        worktree_path: attempt.worktree_path,
        state: "unavailable",
        availability: ev.availability,
      });
      continue;
    }
    const covered = !!db
      .prepare(
        `SELECT 1 FROM checkpoints
          WHERE repo_id = ? AND worktree_path = ?
            AND facts_status = 'succeeded' AND workspace_state_hash = ? LIMIT 1`,
      )
      .get(repoId, attempt.worktree_path, ev.workspaceStateHash);
    coverage.push({
      worktree_path: attempt.worktree_path,
      state: covered ? "covered" : "uncovered",
    });
  }

  // --- 假设 B：Attention 生命周期与可行动率 ---
  const rows = since
    ? db
        .prepare("SELECT * FROM attention_observations WHERE observed_at >= ? ORDER BY observed_at")
        .all(since)
    : db.prepare("SELECT * FROM attention_observations ORDER BY observed_at").all();

  const checkpointCount = since
    ? db
        .prepare("SELECT COUNT(*) AS n FROM checkpoints WHERE repo_id = ? AND created_at >= ?")
        .get(repoId, since).n
    : db.prepare("SELECT COUNT(*) AS n FROM checkpoints WHERE repo_id = ?").get(repoId).n;

  // 窗口里混了两个 rule_version，说明中途换过规则：生命周期与可行动率跨越规则变更，
  // 不能当成同一套规则下的观测来读（14.5）。
  const ruleVersions = [...new Set(rows.map((r) => r.rule_version))];

  return {
    since,
    since_source: sinceSource,
    hooks_installed_at: installedAt,
    provider,
    phase: phaseOf(repoId),
    rule_versions: ruleVersions,
    hook_coverage: hook,
    facts_coverage: coverage,
    checkpoints: checkpointCount,
    observations: rows.length,
    lifecycle: diffSnapshots(rows),
    actionability: actionability(rows),
    semantic: semanticMetrics(db, repoId, since),
  };
}

/**
 * 18.2 阶段二指标里程序能算的那部分：摘要成败，以及 next / blocker / decision 的
 * 非空率。"可执行"没法自动判断——一句无意义的 next 同样非空，因此这里只报非空率，
 * 并明确写出它不等于完整率。
 */
function semanticMetrics(db, repoId, since) {
  const rows = since
    ? db
        .prepare(
          `SELECT semantic_status, semantic_json FROM checkpoints
            WHERE repo_id = ? AND created_at >= ? AND semantic_status != 'not_requested'`,
        )
        .all(repoId, since)
    : db
        .prepare(
          `SELECT semantic_status, semantic_json FROM checkpoints
            WHERE repo_id = ? AND semantic_status != 'not_requested'`,
        )
        .all(repoId);
  if (!rows.length) return { requested: 0 };

  const byStatus = {};
  let withNext = 0;
  let withBlocker = 0;
  let withDecision = 0;
  let succeeded = 0;
  for (const r of rows) {
    byStatus[r.semantic_status] = (byStatus[r.semantic_status] ?? 0) + 1;
    if (r.semantic_status !== "succeeded") continue;
    succeeded += 1;
    let sem;
    try {
      sem = JSON.parse(r.semantic_json);
    } catch {
      continue;
    }
    if ((sem.next ?? []).length) withNext += 1;
    if ((sem.blockers ?? []).length) withBlocker += 1;
    if ((sem.decisions ?? []).length) withDecision += 1;
  }
  return {
    requested: rows.length,
    by_status: byStatus,
    succeeded,
    with_next: withNext,
    with_blockers: withBlocker,
    with_decisions: withDecision,
  };
}

export function renderMetrics(m) {
  const L = [];
  const pct = (a, b) => (b === 0 ? "n/a" : `${((a / b) * 100).toFixed(0)}%`);

  L.push(`AgentBoard 指标（阶段 ${m.phase ?? 1}）`);
  L.push(
    m.since
      ? `窗口: ${m.since} 起` +
          (m.since_source === "hooks_installed_at" ? "（Hook 安装时刻，默认）" : "")
      : "窗口: 全部历史（Hook 尚未安装，覆盖率分母含安装前的历史会话，仅供参考）",
  );
  if ((m.rule_versions ?? []).length > 1) {
    L.push(
      `警告: 窗口内出现多个 rule_version（${m.rule_versions.join(", ")}）。` +
        "中途换过规则，下面的生命周期与可行动率跨越了规则变更，不能当成同一套规则的观测。",
    );
  }
  L.push("");

  L.push("假设 A — Agent 停止时能自动留下事实记录");
  const h = m.hook_coverage;
  if (!h.available) {
    L.push(`  Hook 覆盖率: 无法测量 — ${h.reason}`);
    L.push("  注意：分子分母若都来自 Hook，比值恒为 1，假设 A 无法证伪。");
  } else {
    L.push(
      `  Hook 覆盖率: ${h.sessions_with_hook}/${h.provider_sessions} ` +
        `(${pct(h.sessions_with_hook, h.provider_sessions)})`,
    );
    L.push(`  分母来源: ${h.transcript_root}（Provider 自己的 transcript）`);
    if (h.sessions_without_hook.length) {
      L.push("  未触发 Hook 的会话:");
      for (const s of h.sessions_without_hook) {
        L.push(`    ${s.session_id}  最后活动 ${s.last_activity_at ?? "?"}`);
      }
    }
    L.push(
      "  口径: 会话中至少触发过一次 Hook 的比例。transcript 在会话开始时即存在，" +
        "因此正在进行的会话会压低该值。",
    );
  }
  const covered = m.facts_coverage.filter((c) => c.state === "covered").length;
  const total = m.facts_coverage.filter((c) => c.state !== "unavailable").length;
  L.push(`  facts 覆盖率(当前): ${covered}/${total} (${pct(covered, total)})`);
  for (const c of m.facts_coverage) {
    if (c.state !== "covered") L.push(`    ${c.state}: ${c.worktree_path}`);
  }
  L.push(`  Checkpoint 总数: ${m.checkpoints}`);
  L.push("");

  L.push("假设 B — Verification 与 Attention 可信");
  L.push(`  Queue 快照变更数: ${m.observations}`);
  const lc = m.lifecycle;
  L.push(`  当前未消除: ${lc.open.length}  已消除: ${lc.closed.length}  reason 变更: ${lc.transitions.length}`);
  if (lc.ruleVersionChanges.length) {
    L.push("  规则版本变化（跨越处的 diff 不能归因于事实变化）:");
    for (const c of lc.ruleVersionChanges) L.push(`    ${c.at}  ${c.from} → ${c.to}`);
  }
  if (lc.closed.length) {
    L.push("  已消除项的存活时长:");
    for (const c of lc.closed.slice(-10)) {
      L.push(
        `    ${fmtDuration(c.duration_seconds)}  ${c.rule_family} / ${c.reason}` +
          `  ${subjectLabel(c.subject)}` +
          (c.first_seen_is_lower_bound ? "  (时长为下界)" : ""),
      );
    }
  }
  if (lc.open.length) {
    L.push("  当前未消除项:");
    for (const o of lc.open) {
      L.push(
        `    ${o.severity}  ${o.rule_family} / ${o.reason}  ${subjectLabel(o.subject)}` +
          `  自 ${o.first_seen_at}`,
      );
    }
  }
  const a = m.actionability;
  L.push(
    `  可行动率: ${a.actionable}/${a.observed} (${pct(a.actionable, a.observed)})` +
      `  — 已观测到 ${a.observed}/${a.catalog_size} 个 reason`,
  );
  for (const r of a.reasons) {
    if (!r.actionable) L.push(`    缺 why / clear_when / suggested_action: ${r.reason}`);
  }
  if (a.not_observed.length) {
    L.push(`    尚未观测到（无法据此判定可行动性）: ${a.not_observed.join("、")}`);
  }
  L.push("");

  if (m.semantic?.requested) {
    const s2 = m.semantic;
    L.push("");
    L.push("阶段二 — 语义摘要");
    L.push(
      `  摘要请求: ${s2.requested}  ` +
        Object.entries(s2.by_status ?? {})
          .map(([k, v]) => `${k}=${v}`)
          .join("  "),
    );
    if (s2.succeeded) {
      L.push(
        `  非空率: next ${s2.with_next}/${s2.succeeded} (${pct(s2.with_next, s2.succeeded)})  ` +
          `blockers ${s2.with_blockers}/${s2.succeeded}  decisions ${s2.with_decisions}/${s2.succeeded}`,
      );
      L.push("  口径: 只统计字段非空。“可执行”无法自动判断——一句无意义的 next 同样非空。");
    }
  }
  L.push("");
  L.push("无法自动测量（需人工判断，见 18.2）");
  L.push("  Verification 状态正确率: 抽查 status --all 的判定是否与实际相符");
  L.push("  Queue 信任度: 是否开始习惯性跳过某类项");
  L.push("  Ghost Attention: 上表只给出生命周期。判定“谓词已为 false 但项仍显示”");
  L.push("    仍需规则测试或输入快照重放——input_state_hash 只标识输入，不能单独证明。");

  return `${L.join("\n")}\n`;
}

/** 同一 reason 可能落在不同 worktree 或 criterion 上，必须把 subject 显示出来。 */
function subjectLabel(subject) {
  if (!subject) return "";
  const parts = [];
  if (subject.worktree_path) parts.push(subject.worktree_path);
  if (subject.criterion_key) parts.push(subject.criterion_key);
  return parts.join(" ") || subject.repo_id || "";
}

function fmtDuration(sec) {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.round(sec / 60)}m`;
  if (sec < 86400) return `${(sec / 3600).toFixed(1)}h`;
  return `${(sec / 86400).toFixed(1)}d`;
}
