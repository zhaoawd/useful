import * as G from "./git.js";
import { computeAttention } from "./attention.js";
import { latestRevision, criteriaOf } from "./tasks.js";
import { deriveVerification } from "./derive.js";
import { evaluate, loadBudget } from "./identity.js";
import { currentRecipe, parseRecipe } from "./recipes.js";
import { phaseOf } from "./config.js";

/** 15.1 终端默认输出：只显示 Attention 和必要上下文。 */
export function renderStatus(db, repoId, cwd, { all = false } = {}) {
  const { items } = computeAttention(db, repoId, cwd);
  const lines = [];

  const repoName = repoLabel(cwd);
  const phase = phaseOf(repoId);
  lines.push(`AgentBoard — ${repoName}${phase >= 2 ? "  [阶段二]" : ""}`);

  const attempts = db
    .prepare("SELECT * FROM attempts WHERE repo_id = ? AND removed_at IS NULL ORDER BY worktree_path")
    .all(repoId);
  const recentSessions = db
    .prepare("SELECT COUNT(*) AS n FROM sessions WHERE repo_id = ?")
    .get(repoId).n;
  // 阶段一只接 Stop / SessionEnd，没有 SessionStart 与心跳，因此只能说“最近有过
  // 会话活动”。阶段二有了 SessionStart，才能说某个 Session 开始了且尚未结束——
  // 但仍然没有心跳，所以是 "open"（未收到结束事件）而不是 "alive"（16.2 / 15.1）。
  const openSessions =
    phase >= 2
      ? db
          .prepare(
            "SELECT COUNT(*) AS n FROM sessions WHERE repo_id = ? AND started_at IS NOT NULL AND end_reason IS NULL",
          )
          .get(repoId).n
      : null;
  lines.push(
    `worktrees: ${attempts.length} | recent sessions: ${recentSessions}` +
      (openSessions === null ? "" : ` (open: ${openSessions})`) +
      ` | attention: ${items.length}`,
  );
  lines.push("");

  if (!items.length) {
    lines.push("NEEDS ATTENTION");
    lines.push("");
    lines.push("  （无）");
  } else {
    lines.push("NEEDS ATTENTION");
    lines.push("");
    for (const it of items) {
      lines.push(
        `${it.severity}  ${it.subject.task_id ?? "UNASSIGNED"}  ${it.subject.worktree_path ?? ""}`.trimEnd(),
      );
      lines.push(`    ${it.rule_family} / ${it.reason}`);
      lines.push(`    ${it.message}`);
      for (const [k, v] of Object.entries(whyLines(it))) lines.push(`    ${k}: ${v}`);
      if (it.suggested_action.command) {
        lines.push(`    Clear: ${it.suggested_action.command}`);
      } else if (it.suggested_action.procedure) {
        lines.push(`    Clear: ${it.suggested_action.procedure}`);
        if (it.suggested_action.inspect_command) {
          lines.push(`           ${it.suggested_action.inspect_command}`);
        }
      }
      lines.push("");
    }
  }

  if (all) lines.push(...renderAll(db, repoId, attempts, phase));
  return lines.join("\n").replace(/\n+$/, "\n");
}

function whyLines(it) {
  const w = it.why ?? {};
  const out = {};
  const pick = (key, label, fmt = (v) => v) => {
    if (w[key] !== undefined && w[key] !== null) out[label] = fmt(w[key]);
  };
  pick("branch", "branch");
  if (w.changed_file_count !== undefined) {
    const parts = [`${w.changed_file_count} tracked`];
    if (w.untracked_count) parts.push(`${w.untracked_count} untracked`);
    out["dirty files"] = parts.join(", ");
  }
  pick("exit_code", "exit code", (v) => `${v} (expected ${w.expected_exit_code})`);
  pick("evidence_source_content_identity", "evidence source", (v) => shortSha(v.head_sha));
  pick("current_source_content_identity", "current source", (v) => shortSha(v.head_sha));
  pick("evidence_criterion_revision_id", "evidence spec");
  pick("current_criterion_revision_id", "current spec");
  pick("observed_bytes", "untracked", (v) => `${(v / 1024 / 1024).toFixed(0)} MiB`);
  pick("current_task_id", "current task", (v) => `${v} (${w.current_assignment_source})`);
  pick("candidate_task_id", "candidate", (v) => `${v} (${w.candidate_assignment_source})`);
  pick("command", "git command");
  if (Array.isArray(w.missing_or_mismatched_files) && w.missing_or_mismatched_files.length) {
    out["evidence"] = w.missing_or_mismatched_files
      .map((f) => `${f.path} ${f.problem}`)
      .join(", ");
  }
  return out;
}

function shortSha(sha) {
  return sha ? String(sha).slice(0, 7) : "(none)";
}

/** 15.2 `--all`：在 Attention 之外展示 Task、现场、acceptance 与证据。 */
function renderAll(db, repoId, attempts, phase = 1) {
  const lines = ["", "ALL WORKTREES", ""];
  const budget = loadBudget(repoId);
  for (const attempt of attempts) {
    lines.push(`${attempt.worktree_path}`);
    lines.push(`  task: ${attempt.task_id ?? "UNASSIGNED"} (${attempt.assignment_source ?? "-"})`);
    const evalResult = evaluate(repoId, attempt.worktree_path, budget);
    lines.push(`  availability: ${evalResult.availability}`);
    if (evalResult.availability === "available") {
      const ctx = evalResult.workspaceContextIdentity;
      lines.push(`  branch: ${ctx.branch ?? "(detached)"}  head: ${shortSha(ctx.source_content_identity.head_sha)}`);
      lines.push(`  workspace_state_hash: ${evalResult.workspaceStateHash.slice(0, 12)}`);
    }
    const cp = db
      .prepare(
        `SELECT * FROM checkpoints WHERE repo_id = ? AND worktree_path = ?
          ORDER BY created_at DESC LIMIT 1`,
      )
      .get(repoId, attempt.worktree_path);
    lines.push(
      cp
        ? `  latest checkpoint: ${cp.checkpoint_id} facts=${cp.facts_status} semantic=${cp.semantic_status} @ ${cp.created_at}`
        : "  latest checkpoint: (none)",
    );
    if (phase >= 2 && cp) lines.push(...semanticLines(db, cp));

    if (attempt.task_id) {
      const rev = latestRevision(db, attempt.task_id);
      if (rev) {
        lines.push(`  spec revision: ${rev.revision_number} — ${rev.goal}`);
        for (const c of criteriaOf(db, rev.revision_id)) {
          const r = deriveVerification(
            db,
            repoId,
            c,
            evalResult.sourceContentIdentity,
            evalResult.availability,
          );
          const recipe = parseRecipe(currentRecipe(db, c.criterion_revision_id));
          lines.push(
            `    ${c.criterion_key}: ${r.verification}` +
              (recipe ? `  recipe=${recipe.recipe_revision_id} rev${recipe.revision_number}` : "  recipe=(none)"),
          );
        }
      }
      const runs = db
        .prepare(
          `SELECT verification_id, run_kind, exit_code, finished_at
             FROM verification_runs WHERE repo_id = ? AND worktree_path = ?
            ORDER BY finished_at DESC LIMIT 5`,
        )
        .all(repoId, attempt.worktree_path);
      for (const run of runs) {
        const note = run.run_kind === "ad_hoc" ? "  (ad_hoc — 不参与推导)" : "";
        lines.push(`    run ${run.verification_id} exit=${run.exit_code} @ ${run.finished_at}${note}`);
      }
    }
    lines.push("");
  }
  return lines;
}

/**
 * 15.2 的 completed / current / next。
 * 语义层与事实层分开显示，并标注它是解释而非事实——4.2 的分层如果只体现在
 * 数据库里而不体现在输出上，读的人还是会把摘要当结论。
 */
function semanticLines(db, cp) {
  let row = cp;
  if (cp.semantic_status === "deduplicated" && cp.semantic_source_checkpoint_id) {
    row = db.prepare("SELECT * FROM checkpoints WHERE checkpoint_id = ?").get(cp.semantic_source_checkpoint_id) ?? cp;
  }
  if (row.semantic_status === "failed") {
    return [`    semantic: FAILED (${row.semantic_error}) — 事实已在，缺的只是解释`];
  }
  if (!row.semantic_json) return [];
  let sem;
  try {
    sem = JSON.parse(row.semantic_json);
  } catch {
    return ["    semantic: (无法解析)"];
  }
  const out = [`    summary: ${sem.summary}  (模型生成的解释，不是事实)`];
  const list = (label, arr) => {
    if (arr?.length) out.push(`    ${label}: ${arr.join("；")}`);
  };
  list("completed", sem.completed);
  list("current", sem.current);
  list("next", sem.next);
  list("blockers", sem.blockers);
  if (sem.claims?.length) {
    out.push(
      `    claims: ${sem.claims
        .map((c) => `${c.raw_criterion_key}=${c.claim_type}${c.criterion_revision_id ? "" : " (未绑定)"}`)
        .join("；")}`,
    );
  }
  return out;
}

function repoLabel(cwd) {
  try {
    return G.gitText(["rev-parse", "--show-toplevel"], cwd).trim().split("/").pop();
  } catch {
    return "(unknown)";
  }
}
