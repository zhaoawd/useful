import { canonicalJson } from "./ids.js";
import { currentRecipe } from "./recipes.js";
import { logicalCriterionId } from "./tasks.js";
import { recheckEvidence } from "./evidence.js";

/**
 * 第 9.4 节的判定算法。
 *
 * 关键约束：**先选出当前有效记录，再对它判断结果**。
 * 用 any() 扫描全部历史会让第一次的失败或损坏永久压过后来的成功，
 * 与场景 3、场景 8、场景 10 直接冲突。
 */

function runExitOk(db, run) {
  if (!run.recipe_revision_id) return false;
  const recipe = db
    .prepare("SELECT expected_exit_code FROM verification_recipe_revisions WHERE recipe_revision_id = ?")
    .get(run.recipe_revision_id);
  if (!recipe) return false;
  return run.exit_code === recipe.expected_exit_code;
}

function recipeRuns(db, criterionRevisionId, recipeRevisionId) {
  return db
    .prepare(
      `SELECT * FROM verification_runs
        WHERE run_kind = 'recipe'
          AND criterion_revision_id = ?
          AND recipe_revision_id = ?
        ORDER BY finished_at DESC`,
    )
    .all(criterionRevisionId, recipeRevisionId);
}

/**
 * @returns {{verification: string, selectedRun?: object, recipe?: object, detail?: object}}
 *   verification ∈ unavailable | no_recipe | invalid_evidence | failing_current |
 *                  passing_current | stale_source | stale_spec | none
 */
export function deriveVerification(db, repoId, criterionRevision, currentSourceIdentity, availability) {
  const recipe = currentRecipe(db, criterionRevision.criterion_revision_id);

  // 0. 不可用时不做任何需要与当前状态比较的判定（9.6）。
  //    例外：invalid_evidence 只校验产物哈希，不依赖工作区身份，
  //    因此按 14.3 它不被 identity_budget_exceeded 抑制，这里仍然计算。
  if (availability !== "available") {
    if (!recipe) return { verification: "unavailable" };
    const latest = recipeRuns(
      db,
      criterionRevision.criterion_revision_id,
      recipe.recipe_revision_id,
    )[0];
    if (latest) {
      const integrity = recheckEvidence(repoId, latest);
      if (integrity.status !== "valid") {
        return {
          verification: "invalid_evidence",
          selectedRun: latest,
          recipe,
          detail: integrity.detail,
        };
      }
    }
    return { verification: "unavailable" };
  }

  // 1. 当前 Recipe Revision（7.6 / 8.3）
  if (!recipe) return { verification: "no_recipe" };

  const scoped = recipeRuns(db, criterionRevision.criterion_revision_id, recipe.recipe_revision_id);
  const currentKey = canonicalJson(currentSourceIdentity);

  // 2. 当前源码上最新完成的一次 run —— 只对它判断结果
  const currentRuns = scoped.filter(
    (r) => canonicalJson(JSON.parse(r.source_content_identity_json)) === currentKey,
  );
  if (currentRuns.length) {
    const latest = currentRuns.reduce((a, b) => (a.finished_at >= b.finished_at ? a : b));
    const integrity = recheckEvidence(repoId, latest);
    if (integrity.status !== "valid") {
      return { verification: "invalid_evidence", selectedRun: latest, recipe, detail: integrity.detail };
    }
    if (!runExitOk(db, latest)) {
      return { verification: "failing_current", selectedRun: latest, recipe };
    }
    return { verification: "passing_current", selectedRun: latest, recipe };
  }

  // 3. 没有当前源码的 run 时，才看旧源码
  for (const run of scoped) {
    if (runExitOk(db, run) && recheckEvidence(repoId, run).status === "valid") {
      return { verification: "stale_source", selectedRun: run, recipe };
    }
  }

  // 4. 没有当前 revision 的 run 时，才看同一逻辑 Criterion 的历史 revision
  const logicalId = logicalCriterionId(db, criterionRevision.criterion_revision_id);
  const historical = db
    .prepare(
      `SELECT v.* FROM verification_runs v
         JOIN acceptance_criterion_revisions a
           ON a.criterion_revision_id = v.criterion_revision_id
         JOIN task_spec_revisions t
           ON t.revision_id = a.task_revision_id
        WHERE v.run_kind = 'recipe'
          AND v.criterion_revision_id != ?
          AND (t.task_id || ' ' || a.criterion_key) = ?
        ORDER BY v.finished_at DESC`,
    )
    .all(criterionRevision.criterion_revision_id, logicalId ?? "");
  for (const run of historical) {
    if (runExitOk(db, run) && recheckEvidence(repoId, run).status === "valid") {
      return { verification: "stale_spec", selectedRun: run, recipe };
    }
  }

  // 走到这里表示当前源码上没有可用证据。
  // 但可能已经执行过：例如某次 run 把自己搞失效了（执行期间工作区变化），
  // 它的 before 身份与当前不一致，因此第 2 步永远选不中它。
  // 只报 none 会让用户看到“尚未执行”并无限重跑，违反 18.4 的“项必须可行动”。
  // 这里不改变 reason，只把被拒绝的最近一次 run 及原因带出去供展示。
  const latestScoped = scoped[0];
  if (latestScoped) {
    return {
      verification: "none",
      recipe,
      rejectedRun: {
        run: latestScoped,
        reason: !latestScoped.identity_equal_before_after
          ? "identity_changed_during_run"
          : recheckEvidence(repoId, latestScoped).status !== "valid"
            ? "evidence_invalid"
            : "source_changed_since_run",
      },
    };
  }
  return { verification: "none", recipe };
}

/**
 * 阶段二叠加的 Claim 维度。撤回是显式事实，不由“最新 Checkpoint 未提及”推导（5.8）。
 * 阶段一 claims 表为空，此函数恒返回 none。
 */
export function deriveClaim(db, criterionRevisionId) {
  const latest = db
    .prepare(
      `SELECT * FROM claims
        WHERE criterion_revision_id = ? AND claim_scope = 'criterion'
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(criterionRevisionId);
  if (!latest) return "none";
  return latest.claim_type === "retracted" ? "retracted" : "present";
}
