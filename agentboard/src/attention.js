import fs from "node:fs";
import { newId, nowIso, sha256, canonicalJson } from "./ids.js";
import * as G from "./git.js";
import { evaluate, loadBudget } from "./identity.js";
import { scanWorktrees, assignmentCandidates, ASSIGNMENT_PRIORITY } from "./repo.js";
import { latestRevision, criteriaOf } from "./tasks.js";
import { deriveVerification, deriveClaim } from "./derive.js";
import { parseRecipe } from "./recipes.js";
import { recheckEvidence } from "./evidence.js";

/** 规则版本。规则条件、优先级或抑制关系变化时必须递增（写入 attention_observations）。 */
export const RULE_VERSION = "1";

/** 14.3 的 severity 基线。Claim 只在阶段二把 no_recipe / no_evidence 提到 P0。 */
const BASE_SEVERITY = {
  missing_facts: "P0",
  binding_unresolved: "P1",
  semantic_failed: "P1",
  semantic_missing: "P2",
  no_recipe: "P2",
  no_evidence: "P1",
  failing_current: "P0",
  invalid_evidence: "P0",
  stale_source: "P1",
  stale_spec: "P1",
  pending: "P0",
  identity_budget_exceeded: "P0",
  assignment_conflict: "P1",
  unassigned: "P1",
  orphaned: "P2",
  git_scan_failed: "P0",
};

/** 14.2 族内选择顺序。verification_problem 不在此列——它的 reason 由 9.4 唯一确定。 */
const FAMILY_ORDER = {
  checkpoint_problem: ["missing_facts", "binding_unresolved", "semantic_failed", "semantic_missing"],
  attempt_problem: ["identity_budget_exceeded", "assignment_conflict", "unassigned", "orphaned"],
  decision_required: ["pending"],
  repository_problem: ["git_scan_failed"],
};

const SEVERITY_RANK = { P0: 0, P1: 1, P2: 2 };

function item(family, subjectType, subjectId, reason, fields) {
  return {
    rule_family: family,
    reason,
    severity: fields.severity ?? BASE_SEVERITY[reason],
    phase: fields.phase ?? 1,
    attention_key: `${family}:${subjectType}:${subjectId}`,
    subject: fields.subject,
    evaluation_availability: fields.availability ?? "available",
    message: fields.message,
    why: fields.why ?? {},
    clear_when: fields.clear_when ?? [],
    suggested_action: fields.suggested_action ?? {},
  };
}

/** 同一 (rule_family, subject) 只保留族内顺序最靠前的一项（14.2）。 */
function collapseFamily(items) {
  const byKey = new Map();
  for (const it of items) {
    const prev = byKey.get(it.attention_key);
    if (!prev) {
      byKey.set(it.attention_key, it);
      continue;
    }
    const order = FAMILY_ORDER[it.rule_family];
    if (!order) continue;
    if (order.indexOf(it.reason) < order.indexOf(prev.reason)) byKey.set(it.attention_key, it);
  }
  return [...byKey.values()];
}

/**
 * 14.2 跨族抑制：只显示因，不显示果。
 * 被抑制项的底层原因就是抑制它的那一项，解决后它们会自行重新出现或消失。
 */
export function applyCrossFamilySuppression(items) {
  const gitFailed = items.some((i) => i.reason === "git_scan_failed");
  if (gitFailed) {
    return items.filter(
      (i) => i.rule_family === "repository_problem" || i.reason === "assignment_conflict",
    );
  }
  const budgetBlocked = new Set(
    items.filter((i) => i.reason === "identity_budget_exceeded").map((i) => i.subject.worktree_path),
  );
  if (!budgetBlocked.size) return items;
  return items.filter((i) => {
    if (!budgetBlocked.has(i.subject.worktree_path)) return true;
    if (i.reason === "identity_budget_exceeded") return true;
    if (i.reason === "assignment_conflict") return true;
    if (i.reason === "unassigned") return true;
    // invalid_evidence 只校验产物哈希，不依赖工作区身份，因此不被抑制
    if (i.reason === "invalid_evidence") return true;
    return false;
  });
}

function sortItems(items) {
  return items.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      a.attention_key.localeCompare(b.attention_key),
  );
}

function attemptSubject(repoId, attempt) {
  return { repo_id: repoId, worktree_path: attempt.worktree_path, task_id: attempt.task_id };
}

function verificationItem(db, repoId, attempt, criterion, taskId, result, availability) {
  const REASON_FROM = {
    no_recipe: "no_recipe",
    none: "no_evidence",
    failing_current: "failing_current",
    invalid_evidence: "invalid_evidence",
    stale_source: "stale_source",
    stale_spec: "stale_spec",
  };
  if (result.verification === "passing_current" || result.verification === "unavailable") return null;
  const reason = REASON_FROM[result.verification];
  if (!reason) return null;

  const claim = deriveClaim(db, criterion.criterion_revision_id);
  let severity = BASE_SEVERITY[reason];
  // 阶段二：Claim 只提升 severity 与改写文案，不改变激活与清除条件
  if (claim === "present" && (reason === "no_recipe" || reason === "no_evidence")) severity = "P0";

  const key = criterion.criterion_key;
  const recipe = parseRecipe(result.recipe);
  const run = result.selectedRun;

  const MESSAGES = {
    no_recipe:
      claim === "present"
        ? `${key} 已声称完成，且尚未定义验证方式`
        : `${key} 尚未登记验证方式`,
    no_evidence:
      claim === "present"
        ? `${key} 已声称完成，但已批准的检查尚未在当前源码上执行`
        : `${key} 的已批准检查尚未在当前源码上执行`,
    failing_current: `${key} 的已批准检查在当前源码上未通过`,
    invalid_evidence: `${key} 的证据已损坏或不完整`,
    stale_source: `${key} 的检查通过时的源码与当前不一致`,
    stale_spec: `${key} 的证据绑定的是旧的验收标准版本`,
  };

  const why = { criterion_key: key, criterion_revision_id: criterion.criterion_revision_id };
  if (reason === "no_recipe") why.behavior = criterion.behavior;
  if (recipe) {
    why.current_recipe_revision_id = recipe.recipe_revision_id;
    why.recipe_command = recipe.command;
  }
  if (run) {
    why.verification_id = run.verification_id;
    why.finished_at = run.finished_at;
  }
  if (reason === "failing_current" && run) {
    why.exit_code = run.exit_code;
    why.expected_exit_code = recipe?.expected_exit_code;
  }
  if (reason === "invalid_evidence" && result.detail) {
    why.missing_or_mismatched_files = result.detail.missing_or_mismatched_files;
    if (result.detail.identity_equal_before_after === false) {
      why.identity_equal_before_after = false;
      // 从 envelope 里取回执行时记录的漂移说明，避免用户只看到一个 false
      const drift = readDrift(repoId, run);
      if (drift) why.identity_drift = drift;
    }
  }
  if (reason === "stale_source" && run) {
    why.evidence_source_content_identity = JSON.parse(run.source_content_identity_json);
  }
  if (reason === "stale_spec" && run) {
    why.evidence_criterion_revision_id = run.criterion_revision_id;
    why.current_criterion_revision_id = criterion.criterion_revision_id;
  }

  const action =
    reason === "no_recipe"
      ? { command: `agentboard recipe create --criterion ${key} -- <验证命令>` }
      : { command: `agentboard verify --criterion ${key}` };

  // no_evidence 但其实执行过：说明上一次 run 被拒绝了，必须说清原因，
  // 否则用户只会反复执行同一条 verify（18.4 的“项不可行动”）。
  if (reason === "no_evidence" && result.rejectedRun) {
    const rejected = result.rejectedRun;
    const drift = readDrift(repoId, rejected.run);
    why.last_run_rejected = {
      verification_id: rejected.run.verification_id,
      finished_at: rejected.run.finished_at,
      reason: rejected.reason,
    };
    if (drift) {
      why.last_run_rejected.identity_drift = drift;
      if (drift.caused_by_declared_artifacts) {
        action.procedure = drift.hint;
      }
    }
  }

  // Verification 是针对**每个 worktree 的当前源码**计算的：同一个 criterion 在两个
  // worktree 上可以同时是 stale_source 和 failing_current。只用 criterion_revision_id
  // 做 key 会让两者共用一条，collapseFamily 静默丢掉其中一个真实结论。
  // 因此主体是 (attempt, criterion_revision)。
  return item(
    "verification_problem",
    "criterion",
    `${attempt.worktree_path}:${criterion.criterion_revision_id}`,
    reason,
    {
      severity,
      subject: {
        ...attemptSubject(repoId, attempt),
        task_id: taskId,
        criterion_key: key,
        criterion_revision_id: criterion.criterion_revision_id,
      },
      availability,
      message: MESSAGES[reason],
      why,
      clear_when:
        reason === "no_recipe"
          ? ["为该 criterion 登记 Recipe"]
          : ["用当前 Recipe 在当前源码上验证通过"],
      suggested_action: action,
    },
  );
}

/**
 * 该 criterion 这一轮判定实际消费掉的输入。
 * 包含证据当前完整性——产物被删除时 attempt 与 run 行都没变，只有它会变。
 */
function criterionInput(db, repoId, criterion, result) {
  const runs = db
    .prepare(
      `SELECT verification_id, run_kind, recipe_revision_id, exit_code,
              source_content_identity_json, identity_equal_before_after
         FROM verification_runs WHERE criterion_revision_id = ?
        ORDER BY finished_at`,
    )
    .all(criterion.criterion_revision_id)
    .map((r) => ({
      id: r.verification_id,
      kind: r.run_kind,
      recipe: r.recipe_revision_id,
      exit: r.exit_code,
      src: sha256(r.source_content_identity_json),
      equal: r.identity_equal_before_after,
    }));
  return {
    criterion_revision_id: criterion.criterion_revision_id,
    criterion_sha256: criterion.criterion_sha256,
    current_recipe: result.recipe?.recipe_revision_id ?? null,
    selected_run: result.selectedRun?.verification_id ?? null,
    selected_run_integrity: result.selectedRun
      ? recheckEvidence(repoId, result.selectedRun).status
      : null,
    runs,
  };
}

function readDrift(repoId, run) {
  if (!run) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(run.evidence_manifest_path, "utf8"));
    return manifest.integrity?.identity_drift ?? null;
  } catch {
    return null;
  }
}

function latestCheckpoint(db, repoId, worktreePath) {
  return db
    .prepare(
      `SELECT * FROM checkpoints
        WHERE repo_id = ? AND worktree_path = ?
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(repoId, worktreePath);
}

function hasCoveringCheckpoint(db, repoId, worktreePath, stateHash) {
  if (!stateHash) return false;
  return !!db
    .prepare(
      `SELECT 1 FROM checkpoints
        WHERE repo_id = ? AND worktree_path = ?
          AND facts_status = 'succeeded' AND workspace_state_hash = ?
        LIMIT 1`,
    )
    .get(repoId, worktreePath, stateHash);
}

/**
 * 计算整份 Attention Queue。
 * 返回 { items, inputStateHash }，items 已完成族内收敛、跨族抑制与排序。
 */
export function computeAttention(db, repoId, cwd) {
  const raw = [];
  const inputs = { repo_id: repoId, attempts: [] };

  try {
    scanWorktrees(db, repoId, cwd);
  } catch (e) {
    if (!(e instanceof G.GitScanError)) throw e;
    raw.push(
      item("repository_problem", "repository", repoId, "git_scan_failed", {
        subject: { repo_id: repoId, worktree_path: null },
        availability: "git_state_unavailable",
        message: "Git 扫描失败，当前仓库状态未知",
        why: { command: e.command, exit_code: e.exitCode, stderr_tail: e.stderrTail, repo_id: repoId },
        clear_when: ["下次扫描成功"],
        suggested_action: { command: "agentboard doctor" },
      }),
    );
    return finish(db, raw, inputs);
  }

  const budget = loadBudget(repoId);
  const attempts = db
    .prepare("SELECT * FROM attempts WHERE repo_id = ? AND removed_at IS NULL ORDER BY worktree_path")
    .all(repoId);

  for (const attempt of attempts) {
    const evalResult = evaluate(repoId, attempt.worktree_path, budget);
    const availability = evalResult.availability;
    const attemptInput = {
      worktree_path: attempt.worktree_path,
      task_id: attempt.task_id,
      assignment_source: attempt.assignment_source,
      availability,
      workspace_state_hash: evalResult.workspaceStateHash ?? null,
      // 14.5 要求 input_state_hash 能区分"输入变化"和"相同输入产生不同输出"。
      // 只放 attempt 层的字段不够：verify 之后 attempt 层完全没变，
      // 哈希却必须变，否则两种情况分不开。
      covering_checkpoint: null,
      criteria: [],
    };
    inputs.attempts.push(attemptInput);

    if (availability === "git_state_unavailable") {
      raw.push(
        item("repository_problem", "repository", repoId, "git_scan_failed", {
          subject: { repo_id: repoId, worktree_path: attempt.worktree_path },
          availability,
          message: "Git 扫描失败，当前仓库状态未知",
          why: { ...evalResult.gitError, repo_id: repoId },
          clear_when: ["下次扫描成功"],
          suggested_action: { command: "agentboard doctor" },
        }),
      );
      continue;
    }

    if (availability === "source_identity_unavailable") {
      const d = evalResult.identityDetail;
      raw.push(
        item("attempt_problem", "attempt", attempt.worktree_path, "identity_budget_exceeded", {
          subject: attemptSubject(repoId, attempt),
          availability,
          message: "未跟踪文件超过身份计算预算，无法判断证据是否对应当前源码",
          why: {
            observed_files: d.observed_files,
            observed_bytes: d.observed_bytes,
            limit_files: d.limit_files,
            limit_bytes: d.limit_bytes,
            largest_untracked_paths: d.largest_untracked_paths,
          },
          clear_when: ["将产物加入 .gitignore 或调整预算后，身份计算成功"],
          suggested_action: {
            procedure: "编辑 .gitignore 排除产物目录，或调整 identity budget 配置",
            inspect_command: "agentboard doctor --identity-budget",
          },
        }),
      );
    }

    // attempt_problem / unassigned 与 assignment_conflict（不依赖源码身份）
    const branch = availability === "available"
      ? evalResult.workspaceContextIdentity.branch
      : null;
    if (!attempt.task_id) {
      const candidates = assignmentCandidates(db, attempt.worktree_path, branch);
      const distinct = [...new Set(candidates.map((c) => c.task_id))];
      if (hasActivity(db, repoId, attempt.worktree_path, evalResult)) {
        raw.push(
          item("attempt_problem", "attempt", attempt.worktree_path, "unassigned", {
            subject: attemptSubject(repoId, attempt),
            availability,
            message: "该 worktree 有代码活动，但无法识别对应 Task",
            why: {
              worktree_path: attempt.worktree_path,
              branch,
              matched_candidates: distinct,
            },
            clear_when: ["创建 Task 或显式 assign"],
            suggested_action: {
              command: `agentboard task assign <task_id> --worktree ${attempt.worktree_path}`,
            },
          }),
        );
      }
    } else {
      const candidates = assignmentCandidates(db, attempt.worktree_path, branch);
      const currentRank = ASSIGNMENT_PRIORITY[attempt.assignment_source] ?? 99;
      const conflict = candidates.find(
        (c) => c.task_id !== attempt.task_id && ASSIGNMENT_PRIORITY[c.source] < currentRank,
      );
      if (conflict) {
        raw.push(
          item("attempt_problem", "attempt", attempt.worktree_path, "assignment_conflict", {
            subject: attemptSubject(repoId, attempt),
            availability,
            message: "更高优先级的关联来源指向另一个 Task",
            why: {
              current_task_id: attempt.task_id,
              current_assignment_source: attempt.assignment_source,
              current_assignment_evidence: attempt.assignment_evidence,
              candidate_task_id: conflict.task_id,
              candidate_assignment_source: conflict.source,
              candidate_assignment_evidence: conflict.evidence,
            },
            clear_when: ["显式确认关联"],
            suggested_action: {
              command: `agentboard task assign <task_id> --worktree ${attempt.worktree_path} --reason correction`,
            },
          }),
        );
      }
    }

    attemptInput.covering_checkpoint = evalResult.workspaceStateHash
      ? (db
          .prepare(
            `SELECT checkpoint_id FROM checkpoints
              WHERE repo_id = ? AND worktree_path = ?
                AND facts_status = 'succeeded' AND workspace_state_hash = ?
              ORDER BY created_at LIMIT 1`,
          )
          .get(repoId, attempt.worktree_path, evalResult.workspaceStateHash)?.checkpoint_id ?? null)
      : null;

    // checkpoint_problem / missing_facts
    if (
      availability === "available" &&
      hasActivity(db, repoId, attempt.worktree_path, evalResult) &&
      !hasCoveringCheckpoint(db, repoId, attempt.worktree_path, evalResult.workspaceStateHash)
    ) {
      const latest = latestCheckpoint(db, repoId, attempt.worktree_path);
      const facts = evalResult.workspaceContextIdentity;
      const counts = countChanges(attempt.worktree_path);
      raw.push(
        item("checkpoint_problem", "attempt", attempt.worktree_path, "missing_facts", {
          subject: attemptSubject(repoId, attempt),
          availability,
          message: "当前代码变化没有结构化交接",
          why: {
            current_workspace_state_hash: evalResult.workspaceStateHash,
            latest_checkpoint_state_hash: latest?.workspace_state_hash ?? null,
            latest_checkpoint_at: latest?.created_at ?? null,
            // 未跟踪文件同样构成"代码活动"并改变 workspace_state_hash。
            // 只显示已跟踪的变更数会出现 "dirty files: 0" 却报缺失交接的自相矛盾。
            changed_file_count: counts.changed,
            untracked_count: counts.untracked,
            new_commit_count: null,
            branch: facts.branch,
          },
          clear_when: ["生成覆盖当前 workspace_state_hash 的 Checkpoint"],
          suggested_action: { command: "agentboard checkpoint" },
        }),
      );
    }

    // verification_problem：criterion 驱动
    if (attempt.task_id) {
      const rev = latestRevision(db, attempt.task_id);
      const task = db.prepare("SELECT * FROM tasks WHERE task_id = ?").get(attempt.task_id);
      if (rev && task && !task.archived_at) {
        for (const criterion of criteriaOf(db, rev.revision_id)) {
          const result = deriveVerification(
            db,
            repoId,
            criterion,
            evalResult.sourceContentIdentity,
            availability,
          );
          attemptInput.criteria.push(criterionInput(db, repoId, criterion, result));
          const it = verificationItem(
            db,
            repoId,
            attempt,
            criterion,
            attempt.task_id,
            result,
            availability,
          );
          if (it) raw.push(it);
        }
      }
    }
  }

  return finish(db, raw, inputs);
}

/** “近期存在代码或 Agent 活动”：有未提交变化、有 Session 记录，或已有过 Checkpoint。 */
function hasActivity(db, repoId, worktreePath, evalResult) {
  if (evalResult.availability !== "available") return true;
  const counts = countChanges(worktreePath);
  if (counts.changed > 0 || counts.untracked > 0) return true;
  const session = db
    .prepare("SELECT 1 FROM sessions WHERE repo_id = ? AND worktree_path = ? LIMIT 1")
    .get(repoId, worktreePath);
  if (session) return true;
  return !!latestCheckpoint(db, repoId, worktreePath);
}

function countChanges(worktreePath) {
  try {
    const st = G.statusV2(worktreePath);
    return { changed: st.trackedChangedCount, untracked: st.untrackedCount };
  } catch {
    return { changed: 0, untracked: 0 };
  }
}

function finish(db, raw, inputs) {
  const items = sortItems(applyCrossFamilySuppression(collapseFamily(raw)));
  const inputStateHash = sha256(canonicalJson(inputs));
  recordObservation(db, items, inputStateHash);
  return { items, inputStateHash };
}

/**
 * 14.5：只在输出变化时写入。一条记录是整份 Queue 的快照，不是单个事项；
 * 指标计算必须按 attention_key 对相邻快照做 diff。
 */
export function recordObservation(db, items, inputStateHash) {
  const outputJson = canonicalJson(items);
  const outputHash = sha256(outputJson);
  const last = db
    .prepare("SELECT output_hash FROM attention_observations ORDER BY observed_at DESC LIMIT 1")
    .get();
  if (last?.output_hash === outputHash) return null;
  const id = newId("obs");
  db.prepare(
    `INSERT INTO attention_observations
       (observation_id, observed_at, rule_version, input_state_hash, output_hash, output_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, nowIso(), RULE_VERSION, inputStateHash, outputHash, outputJson);
  return id;
}
