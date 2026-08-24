import path from "node:path";
import { sha256, nowIso } from "./ids.js";
import { canonicalPath } from "./paths.js";
import * as G from "./git.js";

/** 5.1：一个 git common dir 对应一个 Repository，所有 linked worktree 共用 repo_id。 */
export function resolveRepo(cwd) {
  if (!G.isInsideRepo(cwd)) {
    throw new Error(`${cwd} 不在一个 Git 工作区内。`);
  }
  const commonDir = canonicalPath(G.gitCommonDir(cwd));
  return { repoId: sha256(commonDir), gitCommonDir: commonDir };
}

export function currentWorktree(cwd) {
  const top = G.gitText(["rev-parse", "--show-toplevel"], cwd).trim();
  return canonicalPath(top);
}

/**
 * 7.3 关联来源，由高到低。数值越小优先级越高。
 * commit_trailer 属于阶段二，这里保留位置以免阶段二插入时改变既有顺序语义。
 */
export const ASSIGNMENT_PRIORITY = {
  explicit: 0,
  commit_trailer: 1,
  task_creation_context: 2,
  exact_branch_task_id: 3,
  exact_directory_task_id: 4,
};

/** Task ID 必须以完整 token 出现，不做模糊匹配（7.3）。 */
export function exactIdMatch(haystack, taskId) {
  if (!haystack || !taskId) return false;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(taskId, from);
    if (at < 0) return false;
    const before = at === 0 ? "" : haystack[at - 1];
    const after = haystack[at + taskId.length] ?? "";
    const boundary = (c) => c === "" || !/[A-Za-z0-9]/.test(c);
    if (boundary(before) && boundary(after)) return true;
    from = at + 1;
  }
}

/**
 * 从 commit trailer、分支名与目录名推导候选关联。
 * trailer 属于阶段二（12.5），因此只有 phase >= 2 时才参与——否则试用中的
 * Queue 会因为一个从未验证过的来源改变关联结论。
 */
export function assignmentCandidates(db, worktreePath, branch, { phase = 1 } = {}) {
  const tasks = db.prepare("SELECT task_id FROM tasks WHERE archived_at IS NULL").all();
  const known = new Set(tasks.map((t) => t.task_id));
  const base = path.basename(worktreePath);
  const out = [];
  if (phase >= 2) {
    for (const value of trailerTaskIds(worktreePath)) {
      if (known.has(value)) {
        out.push({ task_id: value, source: "commit_trailer", evidence: `Agent-Task: ${value}` });
      }
    }
  }
  for (const { task_id } of tasks) {
    if (branch && exactIdMatch(branch, task_id)) {
      out.push({ task_id, source: "exact_branch_task_id", evidence: `branch=${branch}` });
    }
    if (exactIdMatch(base, task_id)) {
      out.push({ task_id, source: "exact_directory_task_id", evidence: `dirname=${base}` });
    }
  }
  return out.sort(
    (a, b) => ASSIGNMENT_PRIORITY[a.source] - ASSIGNMENT_PRIORITY[b.source],
  );
}

/** 最近提交里出现过的 Agent-Task。取值去重，顺序不重要——候选还要过唯一性检查。 */
function trailerTaskIds(worktreePath) {
  try {
    const seen = new Set();
    for (const c of G.commitTrailers(worktreePath, "Agent-Task")) {
      for (const v of c.values) seen.add(v);
    }
    return [...seen];
  } catch {
    return [];
  }
}

export function getAttempt(db, repoId, worktreePath) {
  return db
    .prepare("SELECT * FROM attempts WHERE repo_id = ? AND worktree_path = ?")
    .get(repoId, worktreePath);
}

export function upsertAttempt(db, repoId, worktreePath, patch = {}) {
  const now = nowIso();
  const existing = getAttempt(db, repoId, worktreePath);
  if (!existing) {
    db.prepare(
      `INSERT INTO attempts
         (repo_id, worktree_path, task_id, assignment_source, assignment_evidence,
          assigned_at, first_seen_at, last_seen_at, removed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(
      repoId,
      worktreePath,
      patch.task_id ?? null,
      patch.assignment_source ?? null,
      patch.assignment_evidence ?? null,
      patch.task_id ? now : null,
      now,
      now,
    );
    return getAttempt(db, repoId, worktreePath);
  }
  const next = {
    task_id: "task_id" in patch ? patch.task_id : existing.task_id,
    assignment_source:
      "assignment_source" in patch ? patch.assignment_source : existing.assignment_source,
    assignment_evidence:
      "assignment_evidence" in patch ? patch.assignment_evidence : existing.assignment_evidence,
    assigned_at:
      "task_id" in patch && patch.task_id !== existing.task_id ? now : existing.assigned_at,
  };
  db.prepare(
    `UPDATE attempts
        SET task_id = ?, assignment_source = ?, assignment_evidence = ?,
            assigned_at = ?, last_seen_at = ?, removed_at = NULL
      WHERE repo_id = ? AND worktree_path = ?`,
  ).run(
    next.task_id,
    next.assignment_source,
    next.assignment_evidence,
    next.assigned_at,
    now,
    repoId,
    worktreePath,
  );
  return getAttempt(db, repoId, worktreePath);
}

/**
 * 自动关联（7.3）。只在未关联时写入，且只接受唯一的精确匹配。
 * 多项匹配或无匹配都保持 UNASSIGNED，由 attempt_problem / unassigned 显示。
 * 已有关联一律不静默覆盖——冲突由 assignment_conflict 报告，纠正走 task assign。
 */
export function autoAssign(db, repoId, worktreePath, branch, phase = 1) {
  const attempt = getAttempt(db, repoId, worktreePath);
  if (attempt?.task_id) return attempt;
  const candidates = assignmentCandidates(db, worktreePath, branch, { phase });
  const distinct = new Set(candidates.map((c) => c.task_id));
  if (distinct.size !== 1) return attempt ?? upsertAttempt(db, repoId, worktreePath);
  const best = candidates[0];
  return upsertAttempt(db, repoId, worktreePath, {
    task_id: best.task_id,
    assignment_source: best.source,
    assignment_evidence: best.evidence,
  });
}

/** 扫描全部 worktree，刷新 last_seen / removed_at（12.1）。 */
export function scanWorktrees(db, repoId, cwd, phase = 1) {
  const list = G.worktreeList(cwd);
  const seen = new Set();
  for (const wt of list) {
    const p = canonicalPath(wt.path);
    seen.add(p);
    upsertAttempt(db, repoId, p);
    autoAssign(db, repoId, p, wt.branch, phase);
  }
  const known = db
    .prepare("SELECT worktree_path FROM attempts WHERE repo_id = ? AND removed_at IS NULL")
    .all(repoId);
  for (const { worktree_path } of known) {
    if (!seen.has(worktree_path)) {
      db.prepare(
        "UPDATE attempts SET removed_at = ? WHERE repo_id = ? AND worktree_path = ?",
      ).run(nowIso(), repoId, worktree_path);
    }
  }
  db.prepare("UPDATE repositories SET last_scanned_at = ? WHERE repo_id = ?").run(
    nowIso(),
    repoId,
  );
  return list;
}
