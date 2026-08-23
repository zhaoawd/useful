import { newId, nowIso, canonicalJson } from "./ids.js";
import { tx } from "./db.js";

/**
 * 7.6 / 8.3：current_recipe = 同一 criterion_revision_id 下 revision_number 最大的一行。
 * 新 Revision 创建后，旧 Recipe 的成功记录立即退出候选集（9.4）。
 */
export function currentRecipe(db, criterionRevisionId) {
  return db
    .prepare(
      `SELECT * FROM verification_recipe_revisions
        WHERE criterion_revision_id = ?
        ORDER BY revision_number DESC LIMIT 1`,
    )
    .get(criterionRevisionId);
}

export function parseRecipe(row) {
  if (!row) return null;
  return {
    ...row,
    command: JSON.parse(row.command_json),
    artifacts: row.artifacts_json ? JSON.parse(row.artifacts_json) : [],
  };
}

/**
 * 登记 Recipe。按 7.9 的威胁模型，创建行为本身即表示用户批准，
 * 因此没有独立的 proposal / approval / withdrawal 事实表。
 * supersedes_recipe_id 必须指向此前的 current_recipe 且同属一个 criterion_revision，
 * 因此 supersedes 链是线性的。
 */
export function createRecipe(
  db,
  criterionRevisionId,
  { command, cwd, expectedExitCode = 0, artifacts = [], approvedBy },
) {
  if (!Array.isArray(command) || command.length === 0) {
    throw new Error("Recipe 必须给出验证命令：agentboard recipe create --criterion <key> -- <命令>");
  }
  return tx(db, () => {
    const prev = currentRecipe(db, criterionRevisionId);
    const revisionNumber = prev ? prev.revision_number + 1 : 1;
    const id = newId("vr");
    db.prepare(
      `INSERT INTO verification_recipe_revisions
         (recipe_revision_id, criterion_revision_id, revision_number, command_json, cwd,
          expected_exit_code, artifacts_json, supersedes_recipe_id, approved_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      criterionRevisionId,
      revisionNumber,
      canonicalJson(command),
      cwd ?? ".",
      expectedExitCode,
      canonicalJson(artifacts),
      prev ? prev.recipe_revision_id : null,
      approvedBy,
      nowIso(),
    );
    return { recipe_revision_id: id, revision_number: revisionNumber };
  });
}
