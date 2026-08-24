import { newId, nowIso, sha256, canonicalJson } from "./ids.js";
import * as G from "./git.js";
import { evaluate, loadBudget } from "./identity.js";
import { getAttempt, upsertAttempt } from "./repo.js";
import { latestRevision } from "./tasks.js";
import { tx } from "./db.js";
import { semanticEnabled } from "./config.js";
import { semanticInputHash } from "./semantic.js";

/**
 * 10.3 阶段 A：确定性事实采集。
 *
 * 阶段一到此为止：semantic_status 固定写 not_requested，
 * 因此不会产生 checkpoint_problem / semantic_failed（v1.1 的假失败路径）。
 */
export function createCheckpoint(
  db,
  repoId,
  worktreePath,
  { provider, sessionId, lastMessage = null, force = false } = {},
) {
  const now = nowIso();
  upsertAttempt(db, repoId, worktreePath);
  const attempt = getAttempt(db, repoId, worktreePath);
  const taskRevision = attempt?.task_id ? latestRevision(db, attempt.task_id) : null;

  let facts;
  let factsStatus = "succeeded";
  let factsError = null;
  let stateHash = null;
  let availability = "available";
  let gitObservation = null;

  try {
    const budget = loadBudget(repoId);
    const evalResult = evaluate(repoId, worktreePath, budget);
    availability = evalResult.availability;

    if (availability === "git_state_unavailable") {
      factsStatus = "failed";
      factsError = `git_scan_failed: ${evalResult.gitError.command}`;
      facts = { git_error: evalResult.gitError };
    } else {
      const status = G.statusV2(worktreePath);
      facts = {
        head_sha: status.headSha,
        branch: status.branch,
        upstream: status.upstream,
        ahead: status.ahead,
        behind: status.behind,
        dirty: status.trackedChangedCount > 0 || status.untrackedCount > 0,
        changed_files: G.changedFiles(worktreePath),
        untracked_count: status.untrackedCount,
        new_commit_count: G.commitsAhead(worktreePath, status.upstream),
        verification_ids: recentVerificationIds(db, repoId, worktreePath),
        provider: provider ?? null,
        session_id: sessionId ?? null,
        observed_at: now,
      };
      if (availability === "source_identity_unavailable") {
        // 9.5：facts 仍然可用，但该 Checkpoint 不能宣称覆盖完整工作区身份。
        // 禁止退化为只使用 HEAD SHA，因此 workspace_state_hash 留空。
        facts.workspace_identity_status = "unavailable";
        facts.workspace_identity_detail = evalResult.identityDetail;
      } else {
        stateHash = evalResult.workspaceStateHash;
        facts.workspace_context_identity = evalResult.workspaceContextIdentity;
        gitObservation = { status, evalResult };
      }
    }
  } catch (e) {
    factsStatus = "failed";
    factsError = String(e?.message ?? e);
    facts = { error: factsError };
  }

  const checkpointId = newId("cp");

  // 阶段 B 的计划。阶段一（或未开启语义）恒为 not_requested，因此不产生任何语义失败项。
  const plan = planSemantic(db, repoId, worktreePath, {
    enabled: semanticEnabled(repoId),
    factsStatus,
    stateHash,
    lastMessage,
    verificationIds: facts?.verification_ids ?? [],
    taskRevisionId: taskRevision?.revision_id ?? null,
    force,
  });

  // 并发 Stop Hook 会同时写这里，走带重试的写事务（见 db.js）
  tx(db, () => {
    if (gitObservation) {
      recordObservationRow(
        db,
        repoId,
        worktreePath,
        gitObservation.status,
        gitObservation.evalResult,
        now,
      );
    }
    db.prepare(
      `INSERT INTO checkpoints
       (checkpoint_id, repo_id, worktree_path, task_id, task_revision_id, provider, session_id,
        workspace_state_hash, semantic_input_hash, facts_json, facts_status, facts_error,
        semantic_json, semantic_status, semantic_error, semantic_source_checkpoint_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    ).run(
      checkpointId,
      repoId,
      worktreePath,
      attempt?.task_id ?? null,
      taskRevision?.revision_id ?? null,
      provider ?? null,
      sessionId ?? null,
      stateHash,
      plan.semanticInputHash,
      canonicalJson(facts),
      factsStatus,
      factsError,
      plan.semanticJson,
      plan.semanticStatus,
      plan.sourceCheckpointId,
      now,
    );
  });

  return {
    checkpoint_id: checkpointId,
    semantic_status: plan.semanticStatus,
    semantic_input_hash: plan.semanticInputHash,
    semantic_source_checkpoint_id: plan.sourceCheckpointId,
    needs_summarizer: plan.semanticStatus === "pending",
    last_message: lastMessage,
    task_id: attempt?.task_id ?? null,
    task_revision_id: taskRevision?.revision_id ?? null,
    task_revision_number: taskRevision?.revision_number ?? null,
    workspace_state_hash: stateHash,
    facts_status: factsStatus,
    facts_error: factsError,
    availability,
    facts,
  };
}

/**
 * 10.5：Stop 每轮都可能触发，不能每次无条件调模型。
 * 只有 semantic_input_hash 变化、上次失败或用户 --force 时才排队摘要。
 *
 * 命中去重时不复制上一份摘要内容：那会让两个 Checkpoint 看起来各自生成过一次。
 * 记 deduplicated + semantic_source_checkpoint_id，读的人始终能追到唯一的那一份。
 */
function planSemantic(db, repoId, worktreePath, opts) {
  const none = {
    semanticStatus: "not_requested",
    semanticInputHash: null,
    semanticJson: null,
    sourceCheckpointId: null,
  };
  // facts 都没采到就没有可摘要的输入，此时缺的是事实不是解释（10.4）
  if (!opts.enabled || opts.factsStatus !== "succeeded") return none;

  const previous = db
    .prepare(
      `SELECT * FROM checkpoints WHERE repo_id = ? AND worktree_path = ?
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(repoId, worktreePath);

  const hash = semanticInputHash({
    workspaceStateHash: opts.stateHash,
    lastAssistantMessage: opts.lastMessage,
    verificationIds: opts.verificationIds,
    taskRevisionId: opts.taskRevisionId,
  });

  if (!opts.force && previous && previous.semantic_input_hash === hash) {
    const source =
      previous.semantic_status === "succeeded"
        ? previous.checkpoint_id
        : previous.semantic_source_checkpoint_id;
    if (source) {
      return {
        semanticStatus: "deduplicated",
        semanticInputHash: hash,
        semanticJson: null,
        sourceCheckpointId: source,
      };
    }
  }
  return {
    semanticStatus: "pending",
    semanticInputHash: hash,
    semanticJson: null,
    sourceCheckpointId: null,
  };
}

function recentVerificationIds(db, repoId, worktreePath) {
  return db
    .prepare(
      `SELECT verification_id FROM verification_runs
        WHERE repo_id = ? AND worktree_path = ?
        ORDER BY finished_at DESC LIMIT 20`,
    )
    .all(repoId, worktreePath)
    .map((r) => r.verification_id);
}

function recordObservationRow(db, repoId, worktreePath, status, evalResult, now) {
  const contextJson = canonicalJson(evalResult.workspaceContextIdentity);
  db.prepare(
    `INSERT INTO git_observations
       (observation_id, repo_id, worktree_path, observed_at, branch_name, head_sha,
        base_branch, ahead_count, behind_count, workspace_context_identity_json, observation_sha256)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    newId("obsv"),
    repoId,
    worktreePath,
    now,
    status.branch,
    status.headSha,
    status.upstream,
    status.ahead,
    status.behind,
    contextJson,
    sha256(contextJson),
  );
}
