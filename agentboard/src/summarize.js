import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { pendingInputPath, pendingDir } from "./paths.js";
import { criteriaOf } from "./tasks.js";
import { deriveVerification } from "./derive.js";
import { evaluate, loadBudget } from "./identity.js";
import { buildPrompt, runSummarizer, applySemantic, markSemanticFailed } from "./semantic.js";

/**
 * 旁路摘要器的执行入口（7.5）。
 *
 * 它是一个独立进程：Checkpoint 只负责把 semantic_status 置为 pending 并留下输入，
 * 主 Agent 的退出路径上不等待任何模型调用。失败留在 semantic_error 里，
 * 由 checkpoint_problem / semantic_failed 显示，可以对同一份输入重试。
 */

const BIN = path.resolve(fileURLToPath(new URL("../bin/agentboard", import.meta.url)));

/**
 * 把摘要排进独立进程。Hook 路径上绝不能等模型（16.5）：
 * detached + unref 之后，主 Agent 的退出不受摘要器影响，摘要失败也只落在
 * semantic_error 里，不会让 Hook 返回非零。
 */
export function scheduleSummarize(repoId, checkpoint, lastMessage, { cwd } = {}) {
  if (!checkpoint?.needs_summarizer) return false;
  stashSemanticInput(repoId, checkpoint.checkpoint_id, { last_message: lastMessage ?? null });
  try {
    const child = spawn(process.execPath, [BIN, "summarize", "--checkpoint", checkpoint.checkpoint_id], {
      cwd,
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return true;
  } catch {
    // 起不来就留在 pending，semantic_missing 会把它显示出来
    return false;
  }
}

export function stashSemanticInput(repoId, checkpointId, payload) {
  try {
    fs.mkdirSync(pendingDir(repoId), { recursive: true });
    fs.writeFileSync(pendingInputPath(repoId, checkpointId), `${JSON.stringify(payload)}\n`);
  } catch {
    // 暂存失败不该让 Checkpoint 失败：facts 已经落库，最差就是摘要少一段上下文
  }
}

function readSemanticInput(repoId, checkpointId) {
  try {
    return JSON.parse(fs.readFileSync(pendingInputPath(repoId, checkpointId), "utf8"));
  } catch {
    return {};
  }
}

function clearSemanticInput(repoId, checkpointId) {
  try {
    fs.rmSync(pendingInputPath(repoId, checkpointId));
  } catch {
    /* 已经不在了就算了 */
  }
}

export function pendingCheckpoint(db, repoId, worktreePath) {
  return db
    .prepare(
      `SELECT * FROM checkpoints
        WHERE repo_id = ? AND worktree_path = ? AND semantic_status = 'pending'
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(repoId, worktreePath);
}

/** 上一份真正生成过的摘要。deduplicated 的 Checkpoint 指向别人，这里要追到源头。 */
function previousSemantic(db, repoId, worktreePath, beforeCheckpointId) {
  const row = db
    .prepare(
      `SELECT semantic_json FROM checkpoints
        WHERE repo_id = ? AND worktree_path = ? AND semantic_status = 'succeeded'
          AND checkpoint_id != ?
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(repoId, worktreePath, beforeCheckpointId);
  if (!row?.semantic_json) return null;
  try {
    return JSON.parse(row.semantic_json);
  } catch {
    return null;
  }
}

/**
 * 当前每条 criterion 的验证结论，作为摘要输入的一部分（10.2）。
 * 与 Claim 绑定用同一个 revision——摘要要么整份基于 Checkpoint 当时的规格，
 * 要么整份基于最新规格，混着来会让 prompt 里的验收标准和结论对不上。
 */
function verificationSummary(db, repoId, worktreePath, taskRevisionId) {
  if (!taskRevisionId) return [];
  const evalResult = evaluate(repoId, worktreePath, loadBudget(repoId));
  return criteriaOf(db, taskRevisionId).map((c) => {
    const r = deriveVerification(
      db,
      repoId,
      c,
      evalResult.sourceContentIdentity,
      evalResult.availability,
    );
    return `${c.criterion_key}: ${r.verification}`;
  });
}

/**
 * 对一个 pending Checkpoint 执行摘要。
 * @returns {{status: "succeeded"|"failed"|"skipped", error?: string, semantic?: object}}
 */
export function summarizeCheckpoint(db, repoId, checkpoint) {
  if (checkpoint.semantic_status !== "pending") {
    return { status: "skipped", error: `semantic_status=${checkpoint.semantic_status}` };
  }

  let facts = null;
  try {
    facts = JSON.parse(checkpoint.facts_json);
  } catch {
    facts = null;
  }

  let task = null;
  if (checkpoint.task_id && checkpoint.task_revision_id) {
    const rev = db
      .prepare("SELECT * FROM task_spec_revisions WHERE revision_id = ?")
      .get(checkpoint.task_revision_id);
    if (rev) {
      task = {
        task_id: checkpoint.task_id,
        revision_number: rev.revision_number,
        goal: rev.goal,
        criteria: criteriaOf(db, rev.revision_id),
      };
    }
  }

  const input = readSemanticInput(repoId, checkpoint.checkpoint_id);
  const prompt = buildPrompt({
    task,
    facts,
    previous: previousSemantic(db, repoId, checkpoint.worktree_path, checkpoint.checkpoint_id),
    lastAssistantMessage: input.last_message ?? null,
    verificationSummary: verificationSummary(db, repoId, checkpoint.worktree_path, checkpoint.task_revision_id),
  });

  const result = runSummarizer(repoId, prompt);
  if (!result.ok) {
    markSemanticFailed(db, checkpoint.checkpoint_id, result.error);
    return { status: "failed", error: result.error };
  }
  const stored = applySemantic(db, repoId, checkpoint, result.semantic);
  clearSemanticInput(repoId, checkpoint.checkpoint_id);
  return { status: "succeeded", semantic: stored };
}
