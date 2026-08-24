import fs from "node:fs";
import { newId, nowIso, sha256, canonicalJson } from "./ids.js";
import * as G from "./git.js";
import { evaluate, loadBudget } from "./identity.js";
import { scanWorktrees, assignmentCandidates, ASSIGNMENT_PRIORITY } from "./repo.js";
import { latestRevision, criteriaOf } from "./tasks.js";
import { deriveVerification, deriveClaim } from "./derive.js";
import { parseRecipe } from "./recipes.js";
import { recheckEvidence } from "./evidence.js";
import { loadConfig, phaseOf, ruleVersion } from "./config.js";

/**
 * 规则版本。规则条件、优先级或抑制关系变化时必须递增（写入 attention_observations）。
 * 阶段二会启用四个新 reason，因此版本随阶段变化：14.5 要求能区分
 * “输入变了”和“规则变了”，否则跨越阶段切换的观测无法解释。
 */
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
    // 抑制表只列了三个族：checkpoint_problem 全部、verification_problem 全部、
    // attempt_problem 除 assignment_conflict 外全部。decision_required 不在表里——
    // 它是人工决策，与 Git 状态无关，不能因为扫描失败就消失。
    return items.filter(
      (i) =>
        i.rule_family === "repository_problem" ||
        i.rule_family === "decision_required" ||
        i.reason === "assignment_conflict",
    );
  }
  const budgetBlocked = new Set(
    items.filter((i) => i.reason === "identity_budget_exceeded").map((i) => i.subject.worktree_path),
  );
  if (!budgetBlocked.size) return items;
  return items.filter((i) => {
    if (!budgetBlocked.has(i.subject.worktree_path)) return true;
    if (i.rule_family === "verification_problem") {
      // invalid_evidence 只校验产物哈希，不依赖工作区身份，因此不被抑制
      return i.reason === "invalid_evidence";
    }
    // checkpoint_problem 只抑制 missing_facts：它是"当前身份没有被覆盖"的结论，
    // 依赖身份计算。binding_unresolved 与 semantic_failed 都不依赖，必须留下。
    if (i.reason === "missing_facts") return false;
    return true;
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
  const phase = phaseOf(repoId);
  const config = loadConfig(repoId);
  // 阶段是规则输入的一部分：同一份事实在阶段一和阶段二下输出不同，
  // 不放进 input_state_hash 就会看起来像“相同输入产生了不同输出”。
  const inputs = { repo_id: repoId, phase, attempts: [] };

  try {
    scanWorktrees(db, repoId, cwd, phase);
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
    return finish(db, raw, inputs, phase);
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
      const candidates = assignmentCandidates(db, attempt.worktree_path, branch, { phase });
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
      const candidates = assignmentCandidates(db, attempt.worktree_path, branch, { phase });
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

  if (phase >= 2) {
    collectPhase2(db, repoId, raw, inputs, config);
  }

  return finish(db, raw, inputs, phase);
}

/**
 * 阶段二的四个 reason。
 *
 * 全部只在 phase = 2 时计算：试用期间把没验证过的规则塞进 Queue，会同时污染
 * 「已消除项存活时长」和「可行动率」两项指标，而这正是阶段一要测的东西。
 */
function collectPhase2(db, repoId, raw, inputs, config) {
  const attempts = db
    .prepare(
      `SELECT * FROM attempts WHERE repo_id = ? AND removed_at IS NULL AND archived_at IS NULL
        ORDER BY worktree_path`,
    )
    .all(repoId);

  const phase2Input = { unresolved_claims: [], checkpoints: [], decisions: [], orphaned: [] };
  inputs.phase2 = phase2Input;

  // checkpoint_problem / binding_unresolved：必须扫全部未 supersede/retract 的 Claim，
  // 不能只看最新 Checkpoint——只看最新等于允许“下一次没提到就自动消失”，
  // 与 5.8 的显式撤回原则冲突。
  const unresolved = db
    .prepare(
      `SELECT c.*, cp.worktree_path, cp.task_id, cp.task_revision_id
         FROM claims c
         JOIN checkpoints cp ON cp.checkpoint_id = c.checkpoint_id
        WHERE cp.repo_id = ?
          AND c.claim_scope = 'criterion'
          AND c.criterion_revision_id IS NULL
          AND c.claim_type = 'asserted'
          AND c.claim_id NOT IN (SELECT supersedes_claim_id FROM claims
                                  WHERE supersedes_claim_id IS NOT NULL)
        ORDER BY c.created_at`,
    )
    .all(repoId);
  for (const claim of unresolved) {
    const attempt = attempts.find((a) => a.worktree_path === claim.worktree_path);
    if (!attempt) continue;
    phase2Input.unresolved_claims.push(claim.claim_id);
    const keys = availableCriterionKeys(db, claim.task_id);
    raw.push(
      item("checkpoint_problem", "attempt", claim.worktree_path, "binding_unresolved", {
        phase: 2,
        subject: attemptSubject(repoId, attempt),
        message: `摘要声称 ${claim.raw_criterion_key} 完成，但当前规格里没有这条验收标准`,
        why: {
          claim_id: claim.claim_id,
          raw_criterion_key: claim.raw_criterion_key,
          task_revision_id: claim.task_revision_id,
          available_criterion_keys: keys,
        },
        clear_when: [
          "该 Claim 被显式 retract 或 supersede",
          "补充对应验收标准后重新生成 Checkpoint",
        ],
        suggested_action: { command: `agentboard task revise ${claim.task_id ?? "<task_id>"}` },
      }),
    );
  }

  // checkpoint_problem / semantic_failed 与 semantic_missing：只看每个 attempt 的最新 Checkpoint
  const pendingThreshold = Number(config.semantic.pending_threshold_ms) || 0;
  for (const attempt of attempts) {
    const cp = latestCheckpoint(db, repoId, attempt.worktree_path);
    if (!cp) continue;
    phase2Input.checkpoints.push({
      checkpoint_id: cp.checkpoint_id,
      semantic_status: cp.semantic_status,
    });
    if (cp.semantic_status === "failed") {
      raw.push(
        item("checkpoint_problem", "attempt", attempt.worktree_path, "semantic_failed", {
          phase: 2,
          subject: attemptSubject(repoId, attempt),
          message: "事实已记录，但本轮语义交接生成失败；下一步未知",
          why: {
            checkpoint_id: cp.checkpoint_id,
            semantic_error: cp.semantic_error,
            semantic_input_hash: cp.semantic_input_hash,
            facts_status: cp.facts_status,
          },
          clear_when: ["对相同 semantic_input_hash 成功重试摘要"],
          suggested_action: { command: "agentboard summarize --retry" },
        }),
      );
    } else if (cp.semantic_status === "pending" && pendingThreshold > 0) {
      const pendingMs = Date.now() - Date.parse(cp.created_at);
      if (pendingMs > pendingThreshold) {
        raw.push(
          item("checkpoint_problem", "attempt", attempt.worktree_path, "semantic_missing", {
            phase: 2,
            subject: attemptSubject(repoId, attempt),
            message: "语义摘要排队后一直没有结果",
            why: {
              checkpoint_id: cp.checkpoint_id,
              pending_since: cp.created_at,
              threshold_ms: pendingThreshold,
            },
            clear_when: ["摘要完成，或显式放弃该轮摘要"],
            suggested_action: { command: "agentboard summarize --retry" },
          }),
        );
      }
    }

    // attempt_problem / orphaned：时间只是合取项之一，还要求有未提交修改且没有下一步
    const orphan = orphanedCheck(db, repoId, attempt, config);
    if (orphan) {
      phase2Input.orphaned.push(attempt.worktree_path);
      raw.push(
        item("attempt_problem", "attempt", attempt.worktree_path, "orphaned", {
          phase: 2,
          subject: attemptSubject(repoId, attempt),
          message: "这个 worktree 长期没有活动，改动未提交，也没有记录下一步",
          why: orphan,
          clear_when: ["继续工作、提交或清理修改、或显式归档"],
          suggested_action: {
            procedure: "继续该 worktree 的工作，或提交/清理后 git worktree remove",
            inspect_command: `agentboard attempt archive --worktree ${attempt.worktree_path}`,
          },
        }),
      );
    }
  }

  // decision_required / pending：失效只能由 withdrawn_at 或 supersedes_request_id 表达
  const requests = db
    .prepare(
      `SELECT * FROM decision_requests
        WHERE repo_id = ? AND withdrawn_at IS NULL
          AND request_id NOT IN (SELECT supersedes_request_id FROM decision_requests
                                  WHERE supersedes_request_id IS NOT NULL)
        ORDER BY created_at`,
    )
    .all(repoId);
  for (const req of requests) {
    const decided = db
      .prepare("SELECT 1 FROM decision_records WHERE decision_key = ? AND context_hash = ?")
      .get(req.decision_key, req.context_hash);
    if (decided) continue;
    phase2Input.decisions.push(req.request_id);
    const attempt = attempts.find((a) => a.worktree_path === req.worktree_path);
    raw.push(
      item("decision_required", "decision", `${req.decision_key}:${req.context_hash}`, "pending", {
        phase: 2,
        subject: {
          repo_id: repoId,
          worktree_path: req.worktree_path,
          task_id: attempt?.task_id ?? null,
          decision_key: req.decision_key,
          context_hash: req.context_hash,
        },
        message: `等待人工决策：${req.question}`,
        why: {
          decision_key: req.decision_key,
          context_hash: req.context_hash,
          question: req.question,
          options: safeParse(req.options_json) ?? [],
          requested_at: req.created_at,
          checkpoint_id: req.checkpoint_id,
        },
        clear_when: ["记录明确决策", "该请求被显式 withdraw 或 supersede"],
        suggested_action: {
          command: `agentboard decide ${req.decision_key} --choice <option> --reason <理由>`,
        },
      }),
    );
  }
}

function availableCriterionKeys(db, taskId) {
  if (!taskId) return [];
  const rev = latestRevision(db, taskId);
  return rev ? criteriaOf(db, rev.revision_id).map((c) => c.criterion_key) : [];
}

function safeParse(json) {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * orphaned 的三个合取项：超过阈值无 Agent 活动、存在未提交修改、最新 Checkpoint 的
 * semantic.next 为空。只满足"时间久"不构成异常（14.6）。
 *
 * deduplicated 的 Checkpoint 自己没有 semantic，要追到 semantic_source_checkpoint_id
 * 指向的那一份，否则去重会把"有下一步"误读成"没有下一步"。
 */
function orphanedCheck(db, repoId, attempt, config) {
  const threshold = Number(config.orphaned.threshold_ms) || 0;
  if (threshold <= 0) return null;

  const lastSession = db
    .prepare(
      `SELECT MAX(last_seen_at) AS at FROM sessions WHERE repo_id = ? AND worktree_path = ?`,
    )
    .get(repoId, attempt.worktree_path)?.at;
  const cp = latestCheckpoint(db, repoId, attempt.worktree_path);
  const lastActivity = lastSession ?? cp?.created_at ?? attempt.first_seen_at;
  const idleMs = Date.now() - Date.parse(lastActivity);
  if (!(idleMs > threshold)) return null;

  const counts = countChanges(attempt.worktree_path);
  if (counts.changed === 0 && counts.untracked === 0) return null;

  const semantic = resolveSemantic(db, cp);
  if (semantic && (semantic.next ?? []).length) return null;

  return {
    last_session_at: lastSession ?? null,
    last_activity_at: lastActivity,
    idle_ms: idleMs,
    threshold_ms: threshold,
    uncommitted_file_count: counts.changed + counts.untracked,
    latest_checkpoint_id: cp?.checkpoint_id ?? null,
  };
}

function resolveSemantic(db, cp) {
  if (!cp) return null;
  let row = cp;
  if (cp.semantic_status === "deduplicated" && cp.semantic_source_checkpoint_id) {
    row = db
      .prepare("SELECT * FROM checkpoints WHERE checkpoint_id = ?")
      .get(cp.semantic_source_checkpoint_id) ?? cp;
  }
  return row.semantic_json ? safeParse(row.semantic_json) : null;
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

function finish(db, raw, inputs, phase = 1) {
  const items = sortItems(applyCrossFamilySuppression(collapseFamily(raw)));
  const inputStateHash = sha256(canonicalJson(inputs));
  recordObservation(db, items, inputStateHash, ruleVersion(phase));
  return { items, inputStateHash };
}

/**
 * 14.5：只在输出变化时写入。一条记录是整份 Queue 的快照，不是单个事项；
 * 指标计算必须按 attention_key 对相邻快照做 diff。
 */
export function recordObservation(db, items, inputStateHash, rule = RULE_VERSION) {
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
  ).run(id, nowIso(), rule, inputStateHash, outputHash, outputJson);
  return id;
}
