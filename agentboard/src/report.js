import fs from "node:fs";
import path from "node:path";
import * as G from "./git.js";
import { computeAttention, RULE_VERSION } from "./attention.js";
import { latestRevision, criteriaOf } from "./tasks.js";
import { deriveVerification } from "./derive.js";
import { evaluate, loadBudget } from "./identity.js";
import { currentRecipe, parseRecipe } from "./recipes.js";
import { nowIso } from "./ids.js";
import { phaseOf } from "./config.js";

/**
 * 15.3 静态报告。
 *
 * 报告不参与任何状态推导：它只把 status / 派生结果渲染成一页。data.json 是
 * 报告时刻的只读快照（15.4），不是新的业务真源——所有结论仍然只能由
 * computeAttention 与 deriveVerification 从 SQLite 现算。
 *
 * 阶段一没有 Claim 与语义摘要，因此“验收与验证”一块只有 current / stale /
 * invalid，没有 Claim 列；报告里显式写出这一点，避免空栏被读成“没有人声称完成”。
 */

const SCHEMA = "agentboard.report/1";

/** 阶段一缺席的报告内容，如实列出而不是留空（4.3 fail-visible）。 */
const PHASE1_ABSENT = [
  "Claim（Agent 自报完成）——依赖语义摘要，阶段一不采集",
  "Checkpoint 语义层（做了什么 / 下一步 / 阻塞）——阶段一 semantic_status = not_requested",
  "Decision Request / Record——阶段二",
  "Session 存活状态——阶段一只接 Stop / SessionEnd，只能显示最近活动",
];

/** 阶段二也仍然没有的东西。空栏必须有解释，否则会被读成“没有这回事”。 */
const PHASE2_ABSENT = [
  "Session 心跳——只有 SessionStart / SessionEnd，能说“开始了且未收到结束”，不能说“此刻仍在运行”",
  "摘要的正确性——摘要是模型生成的解释，任何结论仍以 Verification 为准（4.2）",
];

export function collectSnapshot(db, repoId, cwd) {
  const phase = phaseOf(repoId);
  const { items, inputStateHash } = computeAttention(db, repoId, cwd);
  const budget = loadBudget(repoId);
  const repoRow = db.prepare("SELECT * FROM repositories WHERE repo_id = ?").get(repoId);

  const attempts = db
    .prepare("SELECT * FROM attempts WHERE repo_id = ? AND removed_at IS NULL ORDER BY worktree_path")
    .all(repoId)
    .map((attempt) => describeAttempt(db, repoId, attempt, budget));

  return {
    schema: SCHEMA,
    phase,
    generated_at: nowIso(),
    rule_version: RULE_VERSION,
    input_state_hash: inputStateHash,
    repository: {
      repo_id: repoId,
      name: repoLabel(cwd),
      git_common_dir: repoRow?.git_common_dir ?? null,
      last_scanned_at: repoRow?.last_scanned_at ?? null,
    },
    sessions_recent: db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE repo_id = ?").get(repoId).n,
    attention: items,
    attempts,
    not_available: phase >= 2 ? PHASE2_ABSENT : PHASE1_ABSENT,
  };
}

function describeAttempt(db, repoId, attempt, budget) {
  const worktree = attempt.worktree_path;
  const evalResult = evaluate(repoId, worktree, budget);

  const out = {
    worktree_path: worktree,
    task_id: attempt.task_id,
    assignment_source: attempt.assignment_source,
    assignment_evidence: attempt.assignment_evidence,
    first_seen_at: attempt.first_seen_at,
    last_seen_at: attempt.last_seen_at,
    availability: evalResult.availability,
    workspace_state_hash: evalResult.workspaceStateHash ?? null,
    git: gitScene(worktree),
    latest_checkpoint: latestCheckpoint(db, repoId, worktree),
    claims: criterionClaims(db, repoId, worktree),
    task: null,
    runs: recentRuns(db, repoId, worktree),
  };

  if (evalResult.availability !== "available") {
    out.availability_detail = evalResult.gitError ?? evalResult.identityDetail ?? null;
  }

  if (!attempt.task_id) return out;
  const rev = latestRevision(db, attempt.task_id);
  if (!rev) return out;

  out.task = {
    task_id: attempt.task_id,
    revision_number: rev.revision_number,
    goal: rev.goal,
    created_at: rev.created_at,
    criteria: criteriaOf(db, rev.revision_id).map((c) => {
      const derived = deriveVerification(
        db,
        repoId,
        c,
        evalResult.sourceContentIdentity,
        evalResult.availability,
      );
      const recipe = parseRecipe(currentRecipe(db, c.criterion_revision_id));
      return {
        criterion_key: c.criterion_key,
        behavior: c.behavior,
        criterion_revision_id: c.criterion_revision_id,
        verification: derived.verification,
        detail: derived.detail ?? null,
        recipe: recipe
          ? {
              recipe_revision_id: recipe.recipe_revision_id,
              revision_number: recipe.revision_number,
              command: recipe.command,
              cwd: recipe.cwd,
              expected_exit_code: recipe.expected_exit_code,
              approved_by: recipe.approved_by,
            }
          : null,
        selected_run: derived.selectedRun
          ? {
              verification_id: derived.selectedRun.verification_id,
              exit_code: derived.selectedRun.exit_code,
              finished_at: derived.selectedRun.finished_at,
            }
          : null,
      };
    }),
  };
  return out;
}

/** 15.3 第四块：Git 现场。失败时返回原因而不是抛出（4.3）。 */
function gitScene(worktree) {
  try {
    const st = G.statusV2(worktree);
    const log = G.gitText(["log", "-1", "--format=%H%x00%an%x00%aI%x00%s"], worktree, {
      allowFail: true,
    });
    const [sha, author, date, subject] = log.split("\0");
    return {
      branch: st.branch,
      head_sha: st.headSha,
      upstream: st.upstream,
      ahead: st.ahead,
      behind: st.behind,
      tracked_changed_count: st.trackedChangedCount,
      untracked_count: st.untrackedCount,
      last_commit: sha ? { sha, author, date, subject: (subject ?? "").trim() } : null,
    };
  } catch (e) {
    if (e instanceof G.GitScanError) {
      return { error: { command: e.command, exit_code: e.exitCode, stderr_tail: e.stderrTail } };
    }
    throw e;
  }
}

function latestCheckpoint(db, repoId, worktree) {
  const cp = db
    .prepare(
      `SELECT * FROM checkpoints WHERE repo_id = ? AND worktree_path = ?
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(repoId, worktree);
  if (!cp) return null;
  let facts = null;
  try {
    facts = JSON.parse(cp.facts_json);
  } catch {
    facts = null;
  }
  return {
    checkpoint_id: cp.checkpoint_id,
    created_at: cp.created_at,
    provider: cp.provider,
    session_id: cp.session_id,
    task_id: cp.task_id,
    facts_status: cp.facts_status,
    facts_error: cp.facts_error,
    semantic_status: cp.semantic_status,
    workspace_state_hash: cp.workspace_state_hash,
    semantic_source_checkpoint_id: cp.semantic_source_checkpoint_id ?? null,
    semantic: parseJson(cp.semantic_json),
    facts,
  };
}

/**
 * 该 worktree 上所有仍然成立的 Claim。
 * 撤回是显式事实：这里按 5.8 只排除被 retract 或 supersede 的，
 * 不做“最新 Checkpoint 没提到就当撤回”的推导。
 */
function criterionClaims(db, repoId, worktree) {
  return db
    .prepare(
      `SELECT c.claim_id, c.raw_criterion_key, c.criterion_revision_id, c.claim_type,
              c.claim_text, c.created_at
         FROM claims c
         JOIN checkpoints cp ON cp.checkpoint_id = c.checkpoint_id
        WHERE cp.repo_id = ? AND cp.worktree_path = ?
          AND c.claim_type = 'asserted'
          AND c.claim_id NOT IN (SELECT supersedes_claim_id FROM claims
                                  WHERE supersedes_claim_id IS NOT NULL)
        ORDER BY c.created_at`,
    )
    .all(repoId, worktree);
}

function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function recentRuns(db, repoId, worktree) {
  return db
    .prepare(
      `SELECT r.verification_id, r.run_kind, r.exit_code, r.finished_at,
              r.capture_integrity_status, r.identity_equal_before_after,
              r.criterion_revision_id, c.criterion_key,
              p.expected_exit_code
         FROM verification_runs r
         LEFT JOIN acceptance_criterion_revisions c
                ON c.criterion_revision_id = r.criterion_revision_id
         LEFT JOIN verification_recipe_revisions p
                ON p.recipe_revision_id = r.recipe_revision_id
        WHERE r.repo_id = ? AND r.worktree_path = ?
        ORDER BY r.finished_at DESC LIMIT 20`,
    )
    .all(repoId, worktree)
    .map((r) => ({
      ...r,
      identity_equal_before_after: Boolean(r.identity_equal_before_after),
      // ad_hoc 记录必须显示，但要明确标注不参与推导（15.2、7.6）
      counts_toward_derivation: r.run_kind === "recipe",
    }));
}

function repoLabel(cwd) {
  try {
    return G.gitText(["rev-parse", "--show-toplevel"], cwd).trim().split("/").pop();
  } catch {
    return "(unknown)";
  }
}

/* ---------------------------------------------------------------- 渲染 */

const VERIFICATION_LABEL = {
  passing_current: "已批准的检查在当前源码上通过",
  failing_current: "已批准的检查在当前源码上未通过",
  stale_source: "通过时的源码与当前不一致",
  stale_spec: "证据对应的是旧规格",
  invalid_evidence: "证据完整性受损",
  no_recipe: "尚未登记验证方式",
  none: "已批准的检查尚未在当前源码上执行",
  unavailable: "工作区身份不可用，无法判定",
};

const VERIFICATION_TONE = {
  passing_current: "ok",
  failing_current: "bad",
  invalid_evidence: "bad",
  stale_source: "warn",
  stale_spec: "warn",
  no_recipe: "warn",
  none: "warn",
  unavailable: "muted",
};

function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

const shortSha = (sha) => (sha ? String(sha).slice(0, 7) : "(none)");

export function renderHtml(snap) {
  const s = snap;
  const counts = { P0: 0, P1: 0, P2: 0 };
  for (const it of s.attention) counts[it.severity] = (counts[it.severity] ?? 0) + 1;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AgentBoard — ${esc(s.repository.name)}</title>
<link rel="stylesheet" href="assets/report.css">
</head>
<body>
<header class="top">
  <div>
    <h1>AgentBoard — ${esc(s.repository.name)}</h1>
    <p class="sub">${s.phase >= 2 ? "阶段二（含语义摘要）" : "阶段一（facts-only）"} · 生成于 ${esc(
      s.generated_at,
    )} · 静态快照，不自动刷新</p>
  </div>
  <div class="tally">
    <span class="pill ${s.attention.length ? "bad" : "ok"}">attention ${s.attention.length}</span>
    <span class="pill muted">worktrees ${s.attempts.length}</span>
    <span class="pill muted">recent sessions ${s.sessions_recent}</span>
  </div>
</header>

<main>
${sectionAttention(s, counts)}
${sectionAttempts(s)}
${sectionAcceptance(s)}
${sectionGit(s)}
</main>

<footer>
  <p><strong>这份报告承诺什么</strong>：<code>passing_current</code> 表示已批准 Recipe 的最近一次检查，
  在当前源码身份和当前 criterion revision 上执行并通过。它<strong>不</strong>表示验收标准描述的行为已经成立。</p>
  <p class="muted">rule_version ${esc(s.rule_version)} · input_state_hash ${esc(String(s.input_state_hash).slice(0, 16))}
  · 数据快照见同目录 <code>data.json</code>（只读，非业务真源）</p>
  <p class="muted">${s.phase >= 2 ? "阶段二仍未提供" : "阶段一未提供"}：${s.not_available.map((x) => esc(x)).join("；")}</p>
</footer>
</body>
</html>
`;
}

function sectionAttention(s, counts) {
  if (!s.attention.length) {
    return `<section id="attention">
  <h2>需要关注</h2>
  <p class="empty">当前没有 Attention。所有规则族的谓词都为 false。</p>
</section>`;
  }
  const rows = s.attention
    .map((it) => {
      const why = Object.entries(it.why ?? {})
        // 空数组渲染成 "[]" 只是噪声：没有匹配到候选，本来就由 message 说明
        .filter(([, v]) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length))
        .map(([k, v]) => `<div><span class="k">${esc(k)}</span><span class="v">${esc(fmtWhy(v))}</span></div>`)
        .join("");
      const action = it.suggested_action?.command
        ? `<code>${esc(it.suggested_action.command)}</code>`
        : esc(it.suggested_action?.procedure ?? "");
      return `<article class="item sev-${esc(it.severity)}">
  <div class="item-head">
    <span class="sev">${esc(it.severity)}</span>
    <span class="rule">${esc(it.rule_family)} / ${esc(it.reason)}</span>
    <span class="who">${esc(it.subject.task_id ?? "UNASSIGNED")}${
      it.subject.criterion_key ? ` · ${esc(it.subject.criterion_key)}` : ""
    }</span>
  </div>
  <p class="msg">${esc(it.message)}</p>
  <p class="path">${esc(it.subject.worktree_path ?? "")}</p>
  <div class="why">${why}</div>
  <div class="clear"><span class="k">clear_when</span><span class="v">${esc(
    (it.clear_when ?? []).join("；"),
  )}</span></div>
  <div class="clear"><span class="k">下一步</span><span class="v">${action}</span></div>
</article>`;
    })
    .join("\n");
  return `<section id="attention">
  <h2>需要关注 <span class="count">P0 ${counts.P0 ?? 0} · P1 ${counts.P1 ?? 0} · P2 ${counts.P2 ?? 0}</span></h2>
  <p class="note">每个 (rule_family, subject) 只出现一项，且已执行跨族抑制（14.2）。</p>
  ${rows}
</section>`;
}

function fmtWhy(v) {
  if (v && typeof v === "object") {
    if (v.head_sha) return shortSha(v.head_sha);
    return JSON.stringify(v);
  }
  return v;
}

/** 语义层单独成块并标注来源：读的人必须能一眼分清事实与解释（4.2）。 */
function semanticBlock(cp) {
  if (cp.semantic_status === "failed") {
    return `<div class="kv"><span class="k">semantic</span><span class="v tone-bad">FAILED — ${esc(
      cp.semantic_error,
    )}<div class="muted small">事实已记录，缺的只是解释</div></span></div>`;
  }
  const sem = cp.semantic;
  if (!sem) return "";
  const list = (label, arr) =>
    arr?.length
      ? `<div class="kv"><span class="k">${label}</span><span class="v">${esc(arr.join("；"))}</span></div>`
      : "";
  return `<div class="semantic">
    <div class="kv"><span class="k">summary</span><span class="v">${esc(sem.summary)}</span></div>
    ${list("completed", sem.completed)}${list("current", sem.current)}
    ${list("next", sem.next)}${list("blockers", sem.blockers)}
    <p class="muted small">以上由模型生成，是解释不是事实；任何结论仍以 Verification 为准。</p>
  </div>`;
}

function sectionAttempts(s) {
  const cards = s.attempts
    .map((a) => {
      const cp = a.latest_checkpoint;
      const cpBlock = cp
        ? `<div class="kv"><span class="k">最近交接</span><span class="v">${esc(cp.checkpoint_id)} @ ${esc(cp.created_at)}</span></div>
           <div class="kv"><span class="k">facts</span><span class="v tone-${cp.facts_status === "succeeded" ? "ok" : "bad"}">${esc(cp.facts_status)}${
             cp.facts_error ? ` — ${esc(cp.facts_error)}` : ""
           }</span></div>
           <div class="kv"><span class="k">semantic</span><span class="v muted">${esc(cp.semantic_status)}${
             cp.semantic_status === "not_requested" ? "（阶段一不生成）" : ""
           }</span></div>
           ${
             cp.facts
               ? `<div class="kv"><span class="k">变更</span><span class="v">${esc(
                   `${(cp.facts.changed_files ?? []).length} tracked, ${cp.facts.untracked_count ?? 0} untracked`,
                 )}</span></div>`
               : ""
           }
           ${
             cp.provider
               ? `<div class="kv"><span class="k">来源</span><span class="v">${esc(cp.provider)}${cp.session_id ? ` / ${esc(cp.session_id)}` : ""}</span></div>`
               : ""
           }
           ${semanticBlock(cp)}`
        : `<p class="empty">没有 Checkpoint。这个 worktree 上的代码变化没有结构化交接。</p>`;
      return `<article class="card">
  <h3>${esc(a.worktree_path)}</h3>
  <div class="kv"><span class="k">task</span><span class="v">${esc(a.task_id ?? "UNASSIGNED")}${
    a.assignment_source ? ` <span class="muted">(${esc(a.assignment_source)})</span>` : ""
  }</span></div>
  <div class="kv"><span class="k">availability</span><span class="v tone-${
    a.availability === "available" ? "ok" : "bad"
  }">${esc(a.availability)}</span></div>
  <div class="kv"><span class="k">workspace_state_hash</span><span class="v mono">${esc(
    a.workspace_state_hash ? a.workspace_state_hash.slice(0, 16) : "(unavailable)",
  )}</span></div>
  ${cpBlock}
</article>`;
    })
    .join("\n");
  return `<section id="attempts">
  <h2>活跃 Attempt</h2>
  <p class="note">${
    s.phase >= 2
      ? "按 worktree 展示最近一次交接。事实层由程序采集，语义层由模型生成——两者分开显示。"
      : "按 worktree 展示最近一次交接。阶段一的 Checkpoint 只有事实层，没有“下一步”。"
  }</p>
  <div class="cards">${cards}</div>
</section>`;
}

function claimBadge(a, criterionRevisionId) {
  const hit = (a.claims ?? []).find((c) => c.criterion_revision_id === criterionRevisionId);
  if (!hit) return '<span class="muted small">—</span>';
  return `<span class="badge warn">asserted</span><div class="muted small">${esc(hit.claim_text)}</div>`;
}

function sectionAcceptance(s) {
  const withTask = s.attempts.filter((a) => a.task);
  if (!withTask.length) {
    return `<section id="acceptance">
  <h2>验收与验证</h2>
  <p class="empty">还没有 worktree 关联到 Task。</p>
</section>`;
  }
  const blocks = withTask
    .map((a) => {
      const rows = a.task.criteria
        .map((c) => {
          const tone = VERIFICATION_TONE[c.verification] ?? "muted";
          return `<tr>
  <td class="mono nowrap">${esc(c.criterion_key)}</td>
  <td>${esc(c.behavior)}</td>
  ${s.phase >= 2 ? `<td>${claimBadge(a, c.criterion_revision_id)}</td>` : ""}
  <td><span class="badge ${tone}">${esc(c.verification)}</span><div class="muted small">${esc(
    VERIFICATION_LABEL[c.verification] ?? "",
  )}</div></td>
  <td class="mono small">${
    c.recipe
      ? `${esc(c.recipe.command.join(" "))}<div class="muted">rev${esc(c.recipe.revision_number)} · 期望退出码 ${esc(
          c.recipe.expected_exit_code,
        )} · 批准人 ${esc(c.recipe.approved_by)}</div>`
      : '<span class="muted">（未登记）</span>'
  }</td>
  <td class="mono small">${
    c.selected_run
      ? `${esc(c.selected_run.verification_id)}<div class="muted">exit=${esc(c.selected_run.exit_code)} @ ${esc(
          c.selected_run.finished_at,
        )}</div>`
      : '<span class="muted">（无）</span>'
  }</td>
</tr>`;
        })
        .join("\n");

      const runRows = a.runs
        .map(
          (r) => `<tr class="${r.counts_toward_derivation ? "" : "dim"}">
  <td class="mono small">${esc(r.verification_id)}</td>
  <td class="mono small">${esc(r.criterion_key ?? "-")}</td>
  <td class="small">${esc(r.run_kind)}${
    r.counts_toward_derivation ? "" : '<div class="muted">不参与推导</div>'
  }</td>
  <td class="small">exit=${esc(r.exit_code)}${
    r.expected_exit_code === null || r.expected_exit_code === undefined
      ? ""
      : ` / 期望 ${esc(r.expected_exit_code)}`
  }</td>
  <td class="small">${esc(r.capture_integrity_status)}</td>
  <td class="small">${r.identity_equal_before_after ? "身份未漂移" : '<span class="tone-bad">执行期间身份漂移</span>'}</td>
  <td class="mono small">${esc(r.finished_at)}</td>
</tr>`,
        )
        .join("\n");

      return `<div class="taskblock">
  <h3>${esc(a.task.task_id)} <span class="muted">rev ${esc(a.task.revision_number)}</span></h3>
  <p class="goal">${esc(a.task.goal)}</p>
  <div class="tablewrap"><table>
    <thead><tr><th>AC</th><th>可观察行为</th>${
      s.phase >= 2 ? "<th>Claim</th>" : ""
    }<th>验证状态</th><th>当前 Recipe</th><th>选中的记录</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  ${
    runRows
      ? `<h4>验证记录（最近 20 条）</h4>
  <div class="tablewrap"><table>
    <thead><tr><th>run</th><th>AC</th><th>kind</th><th>退出码</th><th>capture</th><th>执行期间</th><th>完成时间</th></tr></thead>
    <tbody>${runRows}</tbody>
  </table></div>`
      : ""
  }
</div>`;
    })
    .join("\n");
  return `<section id="acceptance">
  <h2>验收与验证</h2>
  <p class="note">${
    s.phase >= 2
      ? "Claim 是 Agent 的陈述，不是结论：它只提升 severity 与改写文案，永远不能让某条 AC 变成通过（7.6）。"
      : "阶段一没有 Claim 列：Claim 由语义摘要提取，属于阶段二。这里只有 current / stale / invalid。"
  }</p>
  ${blocks}
</section>`;
}

function sectionGit(s) {
  const rows = s.attempts
    .map((a) => {
      const g = a.git;
      if (g.error) {
        return `<tr><td class="mono small">${esc(a.worktree_path)}</td>
  <td colspan="5" class="tone-bad small">git 扫描失败：${esc(g.error.command)} (exit ${esc(
    g.error.exit_code,
  )})<div class="muted">${esc(g.error.stderr_tail)}</div></td></tr>`;
      }
      const ab =
        g.ahead === null && g.behind === null
          ? '<span class="muted">无 upstream</span>'
          : `+${esc(g.ahead)} / -${esc(g.behind)} <span class="muted">${esc(g.upstream ?? "")}</span>`;
      return `<tr>
  <td class="mono small">${esc(a.worktree_path)}</td>
  <td class="mono small">${esc(g.branch ?? "(detached)")}</td>
  <td class="mono small">${esc(shortSha(g.head_sha))}</td>
  <td class="small">${ab}</td>
  <td class="small">${esc(g.tracked_changed_count)} tracked, ${esc(g.untracked_count)} untracked</td>
  <td class="small">${
    g.last_commit
      ? `${esc(g.last_commit.subject)}<div class="muted">${esc(g.last_commit.author)} · ${esc(
          g.last_commit.date,
        )}</div>`
      : '<span class="muted">（无提交）</span>'
  }</td>
</tr>`;
    })
    .join("\n");
  return `<section id="git">
  <h2>Git 现场</h2>
  <div class="tablewrap"><table>
    <thead><tr><th>worktree</th><th>branch</th><th>HEAD</th><th>ahead/behind</th><th>dirty</th><th>最近提交</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
</section>`;
}

const CSS = `:root {
  --bg: #fbfbfa; --fg: #1c1b19; --muted: #6b6a66; --line: #e2e0db; --card: #ffffff;
  --ok: #2f6f43; --warn: #96650b; --bad: #a33227; --accent: #3a5ccc;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #171716; --fg: #e8e6e1; --muted: #9a9791; --line: #302f2c; --card: #1f1f1d;
    --ok: #6fc08a; --warn: #d9a441; --bad: #e0796c; --accent: #8ba4f2;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0; padding: 0 1.5rem 4rem; background: var(--bg); color: var(--fg);
  font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Helvetica Neue", "PingFang SC", "Microsoft YaHei", sans-serif;
}
main, header, footer { max-width: 1080px; margin: 0 auto; }
.top { display: flex; flex-wrap: wrap; gap: 1rem; justify-content: space-between;
  align-items: flex-end; padding: 2rem 0 1rem; border-bottom: 1px solid var(--line); }
h1 { font-size: 1.5rem; margin: 0; letter-spacing: -0.01em; }
.sub { margin: .35rem 0 0; color: var(--muted); font-size: .85rem; }
.tally { display: flex; gap: .5rem; }
.pill { font-size: .78rem; padding: .2rem .6rem; border-radius: 999px; border: 1px solid var(--line); }
.pill.ok { color: var(--ok); border-color: var(--ok); }
.pill.bad { color: var(--bad); border-color: var(--bad); }
.pill.muted { color: var(--muted); }
section { padding: 2rem 0; border-bottom: 1px solid var(--line); }
h2 { font-size: 1.1rem; margin: 0 0 .25rem; }
h2 .count { font-size: .78rem; font-weight: 400; color: var(--muted); margin-left: .5rem; }
h3 { font-size: .95rem; margin: 0 0 .5rem; }
h4 { font-size: .85rem; margin: 1.25rem 0 .5rem; color: var(--muted); }
.note, .empty { color: var(--muted); font-size: .85rem; margin: .25rem 0 1rem; }
.empty { padding: .75rem 0; }
.item { background: var(--card); border: 1px solid var(--line); border-left: 3px solid var(--muted);
  border-radius: 6px; padding: .85rem 1rem; margin-bottom: .75rem; }
.item.sev-P0 { border-left-color: var(--bad); }
.item.sev-P1 { border-left-color: var(--warn); }
.item-head { display: flex; flex-wrap: wrap; gap: .6rem; align-items: baseline; }
.sev { font-weight: 600; font-size: .8rem; }
.sev-P0 .sev { color: var(--bad); } .sev-P1 .sev { color: var(--warn); }
.rule { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .82rem; color: var(--accent); }
.who { font-size: .8rem; color: var(--muted); }
.msg { margin: .4rem 0 .2rem; }
.path { margin: 0 0 .5rem; font-size: .78rem; color: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
.why div, .clear, .kv { display: flex; gap: .6rem; font-size: .8rem; padding: .1rem 0; }
.why .k, .clear .k, .kv .k { color: var(--muted); min-width: 11rem; flex-shrink: 0; }
.why .v, .clear .v, .kv .v { word-break: break-word; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: .75rem; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: .85rem 1rem; }
.card h3 { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .8rem;
  word-break: break-all; color: var(--accent); }
.taskblock { margin-bottom: 2rem; }
.goal { margin: 0 0 .75rem; }
.tablewrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 6px; background: var(--card); }
table { border-collapse: collapse; width: 100%; min-width: 640px; }
th, td { text-align: left; padding: .5rem .7rem; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-size: .75rem; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); font-weight: 500; }
tr:last-child td { border-bottom: none; }
tr.dim td { opacity: .6; }
.badge { display: inline-block; font-size: .75rem; padding: .1rem .5rem; border-radius: 4px;
  border: 1px solid currentColor; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.badge.ok, .tone-ok { color: var(--ok); }
.badge.warn { color: var(--warn); }
.badge.bad, .tone-bad { color: var(--bad); }
.badge.muted { color: var(--muted); }
.mono, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .82em; }
.small { font-size: .8rem; }
.nowrap { white-space: nowrap; }
.muted { color: var(--muted); }
footer { padding: 1.5rem 0; font-size: .82rem; }
footer p { margin: .35rem 0; }
`;

/** 13.9：写出 index.html / data.json / assets/。 */
export function writeReport(db, repoId, cwd, outDir) {
  const snapshot = collectSnapshot(db, repoId, cwd);
  const dir = path.resolve(cwd, outDir);
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  const indexPath = path.join(dir, "index.html");
  const dataPath = path.join(dir, "data.json");
  fs.writeFileSync(indexPath, renderHtml(snapshot));
  fs.writeFileSync(dataPath, `${JSON.stringify(snapshot, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "assets", "report.css"), CSS);
  return { dir, indexPath, dataPath, snapshot };
}
