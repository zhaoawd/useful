import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { openDb } from "./db.js";
import { repoDir, configPath, canonicalPath } from "./paths.js";
import { resolveRepo, currentWorktree, scanWorktrees, getAttempt, upsertAttempt } from "./repo.js";
import { nowIso } from "./ids.js";
import { createTask, reviseTask, latestRevision, criteriaOf, currentCriterion } from "./tasks.js";
import { createRecipe } from "./recipes.js";
import { createCheckpoint } from "./checkpoint.js";
import { runVerification, assertSafeArtifactPath } from "./verify.js";
import { renderStatus } from "./status.js";
import { writeReport } from "./report.js";
import { loadConfig, updateConfig, phaseOf, semanticEnabled } from "./config.js";
import { scheduleSummarize, summarizeCheckpoint, pendingCheckpoint } from "./summarize.js";
import { recordDecision, withdrawDecision, archiveAttempt } from "./decisions.js";
import { computeAttention } from "./attention.js";
import { runDoctor } from "./doctor.js";
import { collectMetrics, renderMetrics } from "./metrics.js";
import { ignoredPaths } from "./git.js";
import { handleHookEvent, installHooks } from "./hooks.js";

const USAGE = `agentboard — 阶段一（facts-only Checkpoint + 已批准 Recipe 的 Verification + Attention Queue）

日常主命令：
  agentboard checkpoint [--provider P] [--session S]
  agentboard verify --criterion <KEY> [--task <ID>] [--ad-hoc -- <命令>]
  agentboard status [--all] [--json]
  agentboard report [--output <目录>]

设置命令：
  agentboard init [--install-hooks]
  agentboard task create <ID> --goal <目标> [--base <分支>] [--ac <KEY>=<可观察行为> ...]
  agentboard task revise <ID> [--goal <目标>] [--ac <KEY>=<行为> ...]
  agentboard task assign <ID> [--worktree <路径>] [--reason <理由>]
  agentboard recipe create --criterion <KEY> [--task <ID>] [--cwd <目录>]
                           [--expect-exit <N>] [--artifact <路径> ...] -- <验证命令>
  agentboard doctor [--identity-budget]
  agentboard metrics [--since <ISO8601>] [--json]

阶段二（默认关闭，开启后 rule_version 变为 2）：
  agentboard phase [--set 1|2] [--semantic on|off]
  agentboard summarize [--checkpoint <ID>] [--retry]
  agentboard decide <KEY> --choice <选择> [--reason <理由>] [--withdraw]
  agentboard attempt archive [--worktree <路径>] [--reason <理由>]
  agentboard attempt unarchive [--worktree <路径>]
`;

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  const repeatable = { ac: [], artifact: [] };
  let rest = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith("--")) {
      const name = a.slice(2);
      if (name === "ac" || name === "artifact") {
        repeatable[name].push(argv[++i]);
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) flags[name] = true;
      else flags[name] = argv[++i];
      continue;
    }
    positional.push(a);
  }
  return { flags, positional, rest, ac: repeatable.ac, artifacts: repeatable.artifact };
}

function need(flags, name, hint) {
  const v = flags[name];
  if (v === undefined || v === true) throw new Error(`缺少 --${name}${hint ? `（${hint}）` : ""}`);
  return String(v);
}

function parseAcceptance(entries) {
  return entries.map((raw) => {
    const at = String(raw).indexOf("=");
    if (at <= 0) {
      throw new Error(`--ac 需要 <KEY>=<可观察行为> 的形式，收到：${raw}`);
    }
    return { key: raw.slice(0, at).trim(), behavior: raw.slice(at + 1).trim() };
  });
}

function ctx(cwd, { create = false } = {}) {
  const { repoId, gitCommonDir } = resolveRepo(cwd);
  const db = openDb(repoId, { create });
  return { repoId, gitCommonDir, db, worktree: currentWorktree(cwd) };
}

/** 解析 --criterion：定位到当前 Task Spec Revision 下的该 criterion。 */
function resolveCriterion(db, repoId, worktree, flags) {
  const key = need(flags, "criterion", "验收标准 key，例如 AC-2");
  let taskId = flags.task && flags.task !== true ? String(flags.task) : null;
  if (!taskId) {
    const attempt = getAttempt(db, repoId, worktree);
    taskId = attempt?.task_id ?? null;
  }
  if (!taskId) {
    throw new Error(
      `当前 worktree 未关联 Task，无法定位 ${key}。\n` +
        `处理：agentboard task assign <task_id> --worktree ${worktree}`,
    );
  }
  const criterion = currentCriterion(db, taskId, key);
  if (!criterion) {
    const rev = latestRevision(db, taskId);
    const keys = rev ? criteriaOf(db, rev.revision_id).map((c) => c.criterion_key) : [];
    throw new Error(
      `Task ${taskId} 的当前规格中没有 ${key}。已有：${keys.join(", ") || "(无)"}`,
    );
  }
  return { taskId, criterion };
}

export async function main(argv) {
  const { flags, positional, rest, ac, artifacts } = parseArgs(argv);
  const cwd = process.cwd();
  const cmd = positional[0];
  const sub = positional[1];

  if (!cmd || flags.help || cmd === "help") {
    process.stdout.write(USAGE);
    return 0;
  }

  switch (cmd) {
    case "init":
      return cmdInit(cwd, flags);
    case "task":
      if (sub === "create") return cmdTaskCreate(cwd, positional[2], flags, ac);
      if (sub === "revise") return cmdTaskRevise(cwd, positional[2], flags, ac);
      if (sub === "assign") return cmdTaskAssign(cwd, positional[2], flags);
      throw new Error("用法：agentboard task <create|revise|assign>");
    case "recipe":
      if (sub === "create") return cmdRecipeCreate(cwd, flags, artifacts, rest);
      throw new Error("用法：agentboard recipe create --criterion <KEY> -- <验证命令>");
    case "checkpoint":
      return cmdCheckpoint(cwd, flags);
    case "verify":
      return cmdVerify(cwd, flags, rest);
    case "status":
      return cmdStatus(cwd, flags);
    case "report":
      return cmdReport(cwd, flags);
    case "phase":
      return cmdPhase(cwd, flags);
    case "summarize":
      return cmdSummarize(cwd, flags);
    case "decide":
      return cmdDecide(cwd, positional[1], flags);
    case "attempt":
      if (sub === "archive") return cmdAttemptArchive(cwd, flags, false);
      if (sub === "unarchive") return cmdAttemptArchive(cwd, flags, true);
      throw new Error("用法：agentboard attempt <archive|unarchive> [--worktree <路径>]");
    case "doctor":
      return cmdDoctor(cwd, flags);
    case "metrics":
      return cmdMetrics(cwd, flags);
    case "hook":
      return handleHookEvent(cwd, sub, flags, positional.slice(2));
    default:
      throw new Error(`未知命令：${cmd}\n\n${USAGE}`);
  }
}

function cmdInit(cwd, flags) {
  const { repoId, gitCommonDir } = resolveRepo(cwd);
  fs.mkdirSync(repoDir(repoId), { recursive: true });
  const db = openDb(repoId, { create: true });
  const existing = db.prepare("SELECT 1 FROM repositories WHERE repo_id = ?").get(repoId);
  if (!existing) {
    db.prepare(
      "INSERT INTO repositories (repo_id, git_common_dir, created_at) VALUES (?, ?, ?)",
    ).run(repoId, gitCommonDir, nowIso());
  }
  if (!fs.existsSync(configPath(repoId))) {
    fs.writeFileSync(
      configPath(repoId),
      `${JSON.stringify({ identity_budget: {} }, null, 2)}\n`,
    );
  }
  scanWorktrees(db, repoId, cwd);
  process.stdout.write(
    `已初始化 repo ${repoId.slice(0, 12)}\n` +
      `  git common dir: ${gitCommonDir}\n` +
      `  数据目录: ${repoDir(repoId)}\n`,
  );
  if (flags["install-hooks"]) {
    const installed = installHooks(cwd, flags.provider === true ? undefined : flags.provider);
    process.stdout.write(
      `  ${installed.changed === false ? "未改动" : "已安装 Hook"}: ${installed.provider} → ${installed.settingsPath}\n` +
        `  事件: ${(installed.events ?? []).join(", ")}\n`,
    );
    if (installed.conflict) process.stdout.write(`  已有配置（未覆盖）: ${installed.conflict}\n`);
    if (installed.note) process.stdout.write(`  ${installed.note.split("\n").join("\n  ")}\n`);
    for (const file of installed.migrated ?? []) {
      process.stdout.write(`  已从旧位置移除 agentboard Hook: ${file}\n`);
    }
    process.stdout.write("  阶段一只启用 Stop / SessionEnd，且不调用 LLM。\n");
  }
  return 0;
}

function cmdTaskCreate(cwd, taskId, flags, ac) {
  if (!taskId) throw new Error("用法：agentboard task create <TASK-ID> --goal <目标>");
  const { db, repoId, worktree } = ctx(cwd);
  const acceptance = parseAcceptance(ac);
  if (!acceptance.length) {
    throw new Error(
      "至少需要一条验收标准。\n" +
        "验收标准必须描述可观察行为（5.4），例如：\n" +
        '  --ac "AC-2=同一用户的多个并发 401 请求只触发一次 Refresh 请求"',
    );
  }
  createTask(db, repoId, worktree, {
    taskId,
    goal: need(flags, "goal"),
    baseBranch: flags.base === true ? null : flags.base ?? null,
    acceptance,
  });
  process.stdout.write(
    `Task ${taskId} 已创建（revision 1），关联到 ${worktree}\n` +
      acceptance.map((a) => `  ${a.key}: ${a.behavior}\n`).join("") +
      `\n下一步：为每条验收标准登记验证方式\n` +
      acceptance
        .map((a) => `  agentboard recipe create --criterion ${a.key} -- <验证命令>\n`)
        .join(""),
  );
  return 0;
}

function cmdTaskRevise(cwd, taskId, flags, ac) {
  if (!taskId) throw new Error("用法：agentboard task revise <TASK-ID>");
  const { db } = ctx(cwd);
  const revisionId = reviseTask(db, taskId, {
    goal: flags.goal === true ? undefined : flags.goal,
    baseBranch: flags.base === true ? undefined : flags.base,
    acceptance: ac.length ? parseAcceptance(ac) : undefined,
  });
  const rev = latestRevision(db, taskId);
  process.stdout.write(
    `Task ${taskId} 已修订为 revision ${rev.revision_number}（${revisionId}）\n` +
      "旧 revision 的证据不再验证新 revision，相关 criterion 会显示 stale_spec 或 no_recipe。\n",
  );
  return 0;
}

function cmdTaskAssign(cwd, taskId, flags) {
  if (!taskId) throw new Error("用法：agentboard task assign <TASK-ID> [--worktree <路径>]");
  const { db, repoId, worktree } = ctx(cwd);
  const target = flags.worktree && flags.worktree !== true ? canonicalPath(String(flags.worktree)) : worktree;
  if (!db.prepare("SELECT 1 FROM tasks WHERE task_id = ?").get(taskId)) {
    throw new Error(`Task ${taskId} 不存在。`);
  }
  const reason = flags.reason && flags.reason !== true ? String(flags.reason) : "explicit";
  upsertAttempt(db, repoId, target, {
    task_id: taskId,
    assignment_source: "explicit",
    assignment_evidence: `assigned by user (${reason})`,
  });
  process.stdout.write(
    `${target} 已显式关联到 ${taskId}\n` +
      "历史 Checkpoint 已绑定各自的 task_id / task_revision_id，不受本次纠正影响。\n",
  );
  return 0;
}

function cmdRecipeCreate(cwd, flags, artifacts, rest) {
  const { db, repoId, worktree } = ctx(cwd);
  if (!rest || !rest.length) {
    throw new Error("需要在 -- 之后给出验证命令，例如：-- npm test -- auth-refresh");
  }
  const { taskId, criterion } = resolveCriterion(db, repoId, worktree, flags);
  const expect = flags["expect-exit"] === undefined || flags["expect-exit"] === true
    ? 0
    : Number(flags["expect-exit"]);
  if (!Number.isInteger(expect)) throw new Error("--expect-exit 必须是整数");
  // -1 是"进程未启动/被信号终止"的占位值，允许它作为期望值会让这两种失败被判为通过
  if (expect < 0) throw new Error("--expect-exit 不能为负数");
  // 提前拦截 9.2 的常见陷阱：产物写在工作区内且未被 .gitignore 排除，
  // 会让每次执行都改变源码身份，证据永远判为 invalid。
  const recipeCwd = flags.cwd === true ? "." : flags.cwd ?? ".";
  for (const a of artifacts) assertSafeArtifactPath(a);
  const notIgnored = artifacts.length
    ? unignoredArtifacts(worktree, recipeCwd, artifacts)
    : [];

  const out = createRecipe(db, criterion.criterion_revision_id, {
    command: rest,
    cwd: recipeCwd,
    expectedExitCode: expect,
    artifacts,
    approvedBy: process.env.USER || os.userInfo().username || "unknown",
  });
  process.stdout.write(
    `Recipe ${out.recipe_revision_id}（revision ${out.revision_number}）已登记\n` +
      `  ${taskId} / ${criterion.criterion_key}\n` +
      `  命令: ${rest.join(" ")}\n` +
      `  期望退出码: ${expect}\n` +
      (out.revision_number > 1
        ? "  旧 Recipe 的成功记录已退出当前判定，需要用新 Recipe 重新验证。\n"
        : ""),
  );
  if (notIgnored.length) {
    process.stderr.write(
      `\n警告：产物 ${notIgnored.join(", ")} 位于工作区内且未被 .gitignore 排除。\n` +
        "执行验证会新增未跟踪文件，从而改变源码身份，证据将被判为 invalid_evidence。\n" +
        `处理：把它们加入 .gitignore 后再执行 verify。\n`,
    );
  }
  return 0;
}

/** 产物相对 Recipe 的 cwd，而 check-ignore 相对 worktree 根，先统一。 */
function unignoredArtifacts(worktree, recipeCwd, artifacts) {
  const rels = artifacts.map((a) =>
    path.relative(worktree, path.resolve(worktree, recipeCwd, String(a))),
  );
  const ignored = ignoredPaths(worktree, rels);
  return rels.filter((r) => !ignored.has(r));
}

function cmdCheckpoint(cwd, flags) {
  const { db, repoId, worktree } = ctx(cwd);
  const r = createCheckpoint(db, repoId, worktree, {
    provider: flags.provider === true ? null : flags.provider ?? null,
    sessionId: flags.session === true ? null : flags.session ?? null,
    lastMessage: flags.message && flags.message !== true ? String(flags.message) : null,
    force: flags.force === true,
  });
  // 摘要走独立进程；--sync 只在测试与手工排查时用，日常路径不能等模型（16.5）
  if (r.needs_summarizer) {
    if (flags.sync === true) {
      const row = db.prepare("SELECT * FROM checkpoints WHERE checkpoint_id = ?").get(r.checkpoint_id);
      const done = summarizeCheckpoint(db, repoId, row);
      // 同步执行完再报状态：还打印 "queued" 会让人以为摘要没跑
      r.semantic_status = done.status === "succeeded" ? "succeeded" : "failed";
      r.semantic_error = done.error ?? null;
    } else {
      scheduleSummarize(repoId, r, r.last_message, { cwd });
    }
  }
  const lines = [`Checkpoint ${r.checkpoint_id} recorded`];
  lines.push(
    `Task: ${r.task_id ?? "UNASSIGNED"}${r.task_revision_number ? ` (rev ${r.task_revision_number})` : ""}`,
  );
  if (r.facts_status === "succeeded") {
    if (r.workspace_state_hash) {
      lines.push(
        `Workspace: ${(r.facts.head_sha ?? "(no head)").slice(0, 7)}` +
          (r.facts.dirty ? ` + dirty(${r.facts.changed_files.length} files)` : " clean"),
      );
      lines.push(`Facts: succeeded  state=${r.workspace_state_hash.slice(0, 12)}`);
    } else {
      lines.push("Facts: succeeded");
      lines.push("Workspace identity: unavailable (untracked_budget_exceeded)");
      lines.push("Attention rule output: attempt_problem / identity_budget_exceeded");
    }
  } else {
    lines.push(`Facts: FAILED (${r.facts_error})`);
    lines.push("Attention rule output: repository_problem / git_scan_failed");
  }
  lines.push(semanticLine(db, r));
  process.stdout.write(`${lines.join("\n")}\n`);
  return r.facts_status === "succeeded" ? 0 : 1;
}

function cmdVerify(cwd, flags, rest) {
  const { db, repoId, worktree } = ctx(cwd);
  const { criterion } = resolveCriterion(db, repoId, worktree, flags);
  const adHoc = flags["ad-hoc"] === true;
  if (adHoc && (!rest || !rest.length)) {
    throw new Error("--ad-hoc 需要在 -- 之后给出命令");
  }
  if (!adHoc && rest && rest.length) {
    throw new Error(
      "verify 只执行已登记的 Recipe。临时命令请显式加 --ad-hoc，\n" +
        "它只产生 ad_hoc 证据，不参与 acceptance 推导（7.6）。",
    );
  }
  const r = runVerification(db, repoId, worktree, criterion, { adHoc, adHocCommand: rest });

  const evalNow = computeAttention(db, repoId, cwd);
  // 必须按当前 worktree + criterion revision 精确匹配：
  // 同一 criterion 在别的 worktree 上的结论与本次执行无关。
  const stillOpen = evalNow.items.find(
    (i) =>
      i.rule_family === "verification_problem" &&
      i.subject.worktree_path === worktree &&
      i.subject.criterion_revision_id === criterion.criterion_revision_id,
  );

  const lines = [`Verification ${r.verification_id}`];
  lines.push(`Run kind: ${r.run_kind}`);
  if (r.recipe_revision_id) lines.push(`Recipe: ${r.recipe_revision_id}`);
  lines.push(`Exit code: ${r.exit_code} (expected ${r.expected_exit_code})`);
  lines.push(`Evidence integrity (capture): ${r.capture_integrity_status}`);
  lines.push(`Identity equal before/after: ${r.identity_equal_before_after}`);
  if (r.identity_drift) {
    lines.push(`  新增未跟踪文件: ${r.identity_drift.added_untracked.join(", ") || "(无)"}`);
    lines.push(`  ${r.identity_drift.hint}`);
  }
  if (r.run_kind === "ad_hoc") {
    lines.push("Derived result: ad_hoc_evidence");
    lines.push("临时命令不参与 acceptance 推导，不能形成 passing_current。");
  } else if (!stillOpen) {
    lines.push("Derived result: passing_current");
    lines.push("已批准的检查在当前源码上通过。");
  } else {
    lines.push(`Derived result: ${stillOpen.reason}`);
    lines.push(stillOpen.message);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

function cmdStatus(cwd, flags) {
  const { db, repoId } = ctx(cwd);
  if (flags.json) {
    const { items, inputStateHash } = computeAttention(db, repoId, cwd);
    process.stdout.write(`${JSON.stringify({ input_state_hash: inputStateHash, attention: items }, null, 2)}\n`);
    return 0;
  }
  process.stdout.write(renderStatus(db, repoId, cwd, { all: flags.all === true }));
  return 0;
}

function semanticLine(db, r) {
  switch (r.semantic_status) {
    case "pending":
      return "Semantic: queued (旁路摘要器已排队，失败会显示 semantic_failed)";
    case "deduplicated":
      return `Semantic: deduplicated (输入未变，沿用 ${r.semantic_source_checkpoint_id})`;
    case "succeeded":
      return "Semantic: succeeded";
    case "failed":
      return `Semantic: FAILED${r.semantic_error ? ` (${r.semantic_error})` : ""}`;
    default:
      return "Semantic: not requested (阶段一，或未开启 semantic)";
  }
}

/** 阶段开关。试用与阶段二开发并行时，这是唯一决定 Queue 用哪套规则的地方。 */
function cmdPhase(cwd, flags) {
  const { repoId } = ctx(cwd);
  const patch = {};
  if (flags.set !== undefined && flags.set !== true) {
    const next = Number(flags.set);
    if (next !== 1 && next !== 2) throw new Error("--set 只能是 1 或 2");
    patch.phase = next;
  }
  if (flags.semantic !== undefined && flags.semantic !== true) {
    const on = String(flags.semantic) === "on";
    if (!on && String(flags.semantic) !== "off") throw new Error("--semantic 只能是 on 或 off");
    patch.semantic = { enabled: on };
  }
  if (Object.keys(patch).length) updateConfig(repoId, patch);

  const cfg = loadConfig(repoId);
  const phase = phaseOf(repoId);
  process.stdout.write(
    `阶段: ${phase}   rule_version: ${phase >= 2 ? 2 : 1}\n` +
      `语义摘要: ${semanticEnabled(repoId) ? "开启" : "关闭"}` +
      `（摘要器命令: ${(cfg.semantic.command ?? []).join(" ") || "(未配置)"}）\n` +
      (phase >= 2
        ? "阶段二 reason 已生效：binding_unresolved / semantic_failed / semantic_missing / orphaned / decision_required。\n" +
          "attention_observations 里的 rule_version 已变为 2，跨阶段的观测不要混在一起算指标。\n"
        : "阶段二 reason 全部关闭，Queue 与试用基线保持一致。\n"),
  );
  return 0;
}

function cmdSummarize(cwd, flags) {
  const { db, repoId, worktree } = ctx(cwd);
  if (!semanticEnabled(repoId)) {
    throw new Error(
      "语义摘要未开启。\n处理：agentboard phase --set 2 --semantic on",
    );
  }
  let row;
  if (flags.checkpoint && flags.checkpoint !== true) {
    row = db.prepare("SELECT * FROM checkpoints WHERE checkpoint_id = ?").get(String(flags.checkpoint));
    if (!row) throw new Error(`没有 Checkpoint ${flags.checkpoint}`);
  } else if (flags.retry === true) {
    // 重试针对同一份输入：失败的那个 Checkpoint 才是重试对象
    row = db
      .prepare(
        `SELECT * FROM checkpoints WHERE repo_id = ? AND worktree_path = ?
            AND semantic_status IN ('failed', 'pending')
          ORDER BY created_at DESC LIMIT 1`,
      )
      .get(repoId, worktree);
    if (!row) throw new Error("没有失败或排队中的摘要可重试。");
    if (row.semantic_status === "failed") {
      db.prepare("UPDATE checkpoints SET semantic_status = 'pending' WHERE checkpoint_id = ?").run(
        row.checkpoint_id,
      );
      row = db.prepare("SELECT * FROM checkpoints WHERE checkpoint_id = ?").get(row.checkpoint_id);
    }
  } else {
    row = pendingCheckpoint(db, repoId, worktree);
    if (!row) throw new Error("当前 worktree 没有排队中的摘要。");
  }

  const r = summarizeCheckpoint(db, repoId, row);
  if (r.status === "succeeded") {
    const s = r.semantic;
    process.stdout.write(
      `Checkpoint ${row.checkpoint_id} 摘要完成\n` +
        `  summary: ${s.summary}\n` +
        `  next: ${s.next.join("；") || "（空）"}\n` +
        `  blockers: ${s.blockers.join("；") || "（空）"}\n` +
        `  claims: ${s.claims.length}  decisions: ${s.decisions.length}\n` +
        "摘要是解释，不是事实：它不改变任何验证结论（4.2）。\n",
    );
    return 0;
  }
  if (r.status === "skipped") {
    process.stdout.write(`跳过：${row.checkpoint_id} ${r.error}\n`);
    return 0;
  }
  process.stderr.write(
    `摘要失败：${r.error}\n` +
      `facts 已经保存，缺的只是解释。重试：agentboard summarize --checkpoint ${row.checkpoint_id}\n`,
  );
  return 1;
}

function cmdDecide(cwd, key, flags) {
  if (!key) throw new Error("用法：agentboard decide <KEY> --choice <选择> [--reason <理由>]");
  const { db, repoId } = ctx(cwd);
  if (flags.withdraw === true) {
    const n = withdrawDecision(db, repoId, key);
    process.stdout.write(
      n
        ? `已撤回 ${n} 条 ${key} 的决策请求。撤回是显式事实，不靠“后续没再提到”推导。\n`
        : `没有 ${key} 的待决策请求。\n`,
    );
    return 0;
  }
  const choice = need(flags, "choice", "选择的结果");
  const reason = flags.reason && flags.reason !== true ? String(flags.reason) : null;
  const r = recordDecision(db, repoId, key, choice, reason);
  if (!r.matched) {
    throw new Error(
      `没有 ${key} 的待决策请求。\n` +
        "决策记录按 decision_key + context_hash 匹配，没有请求就没有可匹配的上下文。",
    );
  }
  process.stdout.write(
    `已记录决策 ${key} = ${choice}\n` +
      `  匹配 ${r.matched} 个 context，对应的 decision_required 会随之消失。\n`,
  );
  return 0;
}

function cmdAttemptArchive(cwd, flags, undo) {
  const { db, repoId, worktree } = ctx(cwd);
  const target = flags.worktree && flags.worktree !== true ? canonicalPath(String(flags.worktree)) : worktree;
  const reason = flags.reason && flags.reason !== true ? String(flags.reason) : null;
  const ok = archiveAttempt(db, repoId, target, undo ? null : reason ?? "explicit");
  if (!ok) throw new Error(`没有这个 Attempt：${target}`);
  process.stdout.write(
    undo
      ? `${target} 已取消归档，重新参与阶段二规则计算。\n`
      : `${target} 已归档，不再参与阶段二规则（orphaned）的计算。\n` +
          "阶段一规则不受影响：missing_facts 等仍会照常显示——归档是人工确认，\n" +
          "不是隐藏事实的开关。归档也不删除任何 Checkpoint 或证据。\n",
  );
  return 0;
}

/**
 * 13.9 / 15.3 静态报告。报告只渲染现算的结论，不写入任何状态，
 * 因此它不影响 Attention 与 acceptance 的判定是否有效。
 */
function cmdReport(cwd, flags) {
  const { db, repoId } = ctx(cwd);
  const out = flags.output && flags.output !== true ? String(flags.output) : "./agentboard-report";
  const r = writeReport(db, repoId, cwd, out);
  const n = r.snapshot.attention.length;
  process.stdout.write(
    `报告已生成：${r.indexPath}\n` +
      `  数据快照: ${r.dataPath}（只读，非业务真源）\n` +
      `  attention: ${n}  worktrees: ${r.snapshot.attempts.length}\n` +
      "  不做实时刷新，重新运行 agentboard report 即可得到最新报告。\n",
  );
  // 报告目录写在工作区内且未被 ignore，会新增未跟踪文件从而改变源码身份：
  // 所有证据变 stale_source，最近的 Checkpoint 也不再覆盖当前状态（9.2）。
  const worktree = currentWorktree(cwd);
  const rel = path.relative(worktree, r.dir);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel) && !ignoredPaths(worktree, [rel]).size) {
    process.stderr.write(
      `\n警告：报告目录 ${rel}/ 位于工作区内且未被 .gitignore 排除。\n` +
        "它会改变源码身份，使已通过的验证变成 stale_source、Checkpoint 不再覆盖当前状态。\n" +
        `处理：把 ${rel}/ 加入 .gitignore，或用 --output 写到工作区外。\n`,
    );
  }
  return 0;
}

function cmdMetrics(cwd, flags) {
  const { db, repoId } = ctx(cwd);
  // 先算一次当前 Queue：若与上次不同会写入观测，保证指标读到的是最新状态
  computeAttention(db, repoId, cwd);
  const m = collectMetrics(db, repoId, cwd, {
    since: flags.since && flags.since !== true ? String(flags.since) : null,
    provider: flags.provider && flags.provider !== true ? String(flags.provider) : "claude-code",
  });
  process.stdout.write(flags.json ? `${JSON.stringify(m, null, 2)}\n` : renderMetrics(m));
  return 0;
}

function cmdDoctor(cwd, flags) {
  const { db, repoId } = ctx(cwd);
  process.stdout.write(runDoctor(db, repoId, cwd, { identityBudget: flags["identity-budget"] === true }));
  return 0;
}
