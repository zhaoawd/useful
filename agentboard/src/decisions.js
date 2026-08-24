import { newId, nowIso } from "./ids.js";
import { tx } from "./db.js";

/**
 * 13.10 / 5.11 Decision Record 与显式失效。
 *
 * Decision Record 按 `decision_key + context_hash` 匹配：同一个问题在新的上下文里
 * 重新提出时，旧决策不自动适用——这正是 context_hash 进入唯一键的原因。
 *
 * 请求的失效只有两条显式路径：`withdrawn_at` 与 `supersedes_request_id`。
 * 系统**不**采用“后续 Checkpoint 没有再提到，因此自动关闭”的推导。
 */

function currentRequests(db, repoId, decisionKey) {
  return db
    .prepare(
      `SELECT * FROM decision_requests
        WHERE repo_id = ? AND decision_key = ? AND withdrawn_at IS NULL
          AND request_id NOT IN (SELECT supersedes_request_id FROM decision_requests
                                  WHERE supersedes_request_id IS NOT NULL)
        ORDER BY created_at`,
    )
    .all(repoId, decisionKey);
}

/**
 * 记录决策。只对当前存在的请求上下文写记录：凭空写一条 context_hash
 * 不可能匹配任何请求，只会让用户以为已经决定过了。
 */
export function recordDecision(db, repoId, decisionKey, choice, rationale) {
  const requests = currentRequests(db, repoId, decisionKey);
  if (!requests.length) return { matched: 0 };
  return tx(db, () => {
    const now = nowIso();
    let matched = 0;
    for (const req of requests) {
      const existing = db
        .prepare("SELECT 1 FROM decision_records WHERE decision_key = ? AND context_hash = ?")
        .get(decisionKey, req.context_hash);
      if (existing) {
        db.prepare(
          `UPDATE decision_records SET choice = ?, rationale = ?
            WHERE decision_key = ? AND context_hash = ?`,
        ).run(choice, rationale, decisionKey, req.context_hash);
      } else {
        db.prepare(
          `INSERT INTO decision_records
             (decision_id, decision_key, context_hash, choice, rationale, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(newId("dec"), decisionKey, req.context_hash, choice, rationale, now);
      }
      matched += 1;
    }
    return { matched };
  });
}

export function withdrawDecision(db, repoId, decisionKey) {
  const requests = currentRequests(db, repoId, decisionKey);
  if (!requests.length) return 0;
  return tx(db, () => {
    const now = nowIso();
    for (const req of requests) {
      db.prepare("UPDATE decision_requests SET withdrawn_at = ? WHERE request_id = ?").run(
        now,
        req.request_id,
      );
    }
    return requests.length;
  });
}

/**
 * attempt_problem / orphaned 的“显式归档”清除条件（14.3）。
 * 归档只是人工确认，不删除 Checkpoint、证据或任何历史事实。
 */
export function archiveAttempt(db, repoId, worktreePath, reason) {
  const existing = db
    .prepare("SELECT 1 FROM attempts WHERE repo_id = ? AND worktree_path = ?")
    .get(repoId, worktreePath);
  if (!existing) return false;
  db.prepare(
    "UPDATE attempts SET archived_at = ?, archived_reason = ? WHERE repo_id = ? AND worktree_path = ?",
  ).run(reason ? nowIso() : null, reason, repoId, worktreePath);
  return true;
}
