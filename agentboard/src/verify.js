import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { newId, nowIso, sha256, canonicalJson } from "./ids.js";
import { evidenceDir } from "./paths.js";
import { evaluate, loadBudget, sourceIdentityEquals } from "./identity.js";
import { currentRecipe, parseRecipe } from "./recipes.js";
import * as G from "./git.js";

/**
 * 11.3 执行流程。
 *
 * verify 只执行 current_recipe。临时命令走 --ad-hoc，产生 run_kind = ad_hoc 的记录，
 * 可供人查看但不参与 acceptance 推导（7.6）。
 */
export function runVerification(
  db,
  repoId,
  worktreePath,
  criterion,
  { adHoc = false, adHocCommand = null } = {},
) {
  const recipe = adHoc ? null : parseRecipe(currentRecipe(db, criterion.criterion_revision_id));
  if (!adHoc && !recipe) {
    const err = new Error(
      `${criterion.criterion_key} 尚未登记验证方式，无法执行 verify。\n` +
        `处理：agentboard recipe create --criterion ${criterion.criterion_key} -- <验证命令>`,
    );
    err.code = "NO_RECIPE";
    throw err;
  }

  const command = adHoc ? adHocCommand : recipe.command;
  const expectedExitCode = adHoc ? 0 : recipe.expected_exit_code;
  const artifacts = adHoc ? [] : recipe.artifacts;
  const cwd = path.resolve(worktreePath, adHoc ? "." : recipe.cwd || ".");

  const budget = loadBudget(repoId);

  // 2. 执行前 Source Content Identity（超预算则中止，见 9.5）
  const before = evaluate(repoId, worktreePath, budget);
  if (before.availability !== "available") {
    const err = new Error(
      before.availability === "git_state_unavailable"
        ? `Git 状态不可用，无法执行 verify：${before.gitError.command}`
        : identityBudgetMessage(before.identityDetail),
    );
    err.code = "IDENTITY_UNAVAILABLE";
    err.detail = before;
    throw err;
  }

  const verificationId = newId("verify");
  const dir = evidenceDir(repoId, verificationId);
  fs.mkdirSync(path.join(dir, "artifacts"), { recursive: true });

  const untrackedBefore = new Set(safeUntracked(worktreePath));

  const startedAt = nowIso();
  const proc = spawnSync(command[0], command.slice(1), {
    cwd,
    encoding: "buffer",
    maxBuffer: 256 * 1024 * 1024,
  });
  const finishedAt = nowIso();

  const stdout = proc.stdout ?? Buffer.alloc(0);
  const stderr = Buffer.concat([
    proc.stderr ?? Buffer.alloc(0),
    proc.error ? Buffer.from(`\n[agentboard] spawn 失败：${proc.error.message}\n`) : Buffer.alloc(0),
  ]);
  fs.writeFileSync(path.join(dir, "stdout.log"), stdout);
  fs.writeFileSync(path.join(dir, "stderr.log"), stderr);

  // 4/5. 收集 Recipe 声明的产物并生成 manifest
  const files = [];
  let missingArtifacts = 0;
  for (const rel of artifacts) {
    assertSafeArtifactPath(rel);
    const src = path.resolve(cwd, rel);
    try {
      const buf = fs.readFileSync(src);
      const dest = path.join(dir, "artifacts", rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      files.push({ path: rel, sha256: sha256(buf) });
    } catch {
      missingArtifacts += 1;
    }
  }

  // 6/7. 执行后身份；只能确认前后相同，无法确认执行期间未变化
  const after = evaluate(repoId, worktreePath, budget);
  const identityEqual =
    after.availability === "available" &&
    sourceIdentityEquals(before.sourceContentIdentity, after.sourceContentIdentity);

  // 4.3 fail-visible：身份变了必须说清是什么变了。
  // 最常见的原因是 Recipe 声明的产物写在工作区内且未被 .gitignore 排除（9.2）。
  // untracked 路径相对 worktree 根，而 artifacts 相对 Recipe 的 cwd，先统一
  const artifactsFromRoot = artifacts.map((a) =>
    path.relative(worktreePath, path.resolve(cwd, a)),
  );
  const identityDrift = identityEqual
    ? null
    : describeDrift(worktreePath, untrackedBefore, artifactsFromRoot);

  // 进程未启动或被信号终止：用 -1 占位。expected_exit_code 已在登记时禁止为负，
  // 因此这两种情况永远不可能与期望值相等，不会被误判为通过。
  const spawnFailed = !!proc.error;
  const signal = proc.signal ?? null;
  const exitCode = proc.status === null || proc.status === undefined ? -1 : proc.status;
  const captureIntegrity =
    !identityEqual || missingArtifacts > 0 || spawnFailed || signal ? "invalid" : "valid";

  const envelope = {
    verification_id: verificationId,
    run_kind: adHoc ? "ad_hoc" : "recipe",
    recipe_revision_id: recipe?.recipe_revision_id ?? null,
    source_content_identity: before.sourceContentIdentity,
    context: {
      repo_id: repoId,
      worktree_path: worktreePath,
      branch: before.workspaceContextIdentity.branch,
    },
    criterion: {
      criterion_revision_id: criterion.criterion_revision_id,
      criterion_key: criterion.criterion_key,
      criterion_sha256: criterion.criterion_sha256,
    },
    declared_artifacts: artifacts,
    execution: {
      command,
      cwd,
      expected_exit_code: expectedExitCode,
      exit_code: exitCode,
      spawn_failed: spawnFailed,
      signal,
      os: os.platform(),
      architecture: os.arch(),
      started_at: startedAt,
      finished_at: finishedAt,
    },
    evidence: {
      stdout_sha256: sha256(stdout),
      stderr_sha256: sha256(stderr),
      artifact_manifest_sha256: sha256(canonicalJson(files)),
      files,
    },
    integrity: {
      identity_equal_before_after: identityEqual,
      capture_integrity_status: captureIntegrity,
      missing_artifacts: missingArtifacts,
      identity_drift: identityDrift,
    },
  };

  const manifestPath = path.join(dir, "manifest.json");
  const manifestBuf = Buffer.from(`${JSON.stringify(envelope, null, 2)}\n`, "utf8");
  fs.writeFileSync(manifestPath, manifestBuf);

  db.prepare(
    `INSERT INTO verification_runs
       (verification_id, repo_id, worktree_path, criterion_revision_id, recipe_revision_id,
        run_kind, source_content_identity_json, command_json, cwd, os, architecture, exit_code,
        evidence_manifest_path, evidence_manifest_sha256, capture_integrity_status,
        identity_equal_before_after, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    verificationId,
    repoId,
    worktreePath,
    criterion.criterion_revision_id,
    recipe?.recipe_revision_id ?? null,
    adHoc ? "ad_hoc" : "recipe",
    canonicalJson(before.sourceContentIdentity),
    canonicalJson(command),
    cwd,
    os.platform(),
    os.arch(),
    exitCode,
    manifestPath,
    sha256(manifestBuf),
    captureIntegrity,
    identityEqual ? 1 : 0,
    startedAt,
    finishedAt,
  );

  return {
    verification_id: verificationId,
    run_kind: adHoc ? "ad_hoc" : "recipe",
    recipe_revision_id: recipe?.recipe_revision_id ?? null,
    exit_code: exitCode,
    expected_exit_code: expectedExitCode,
    identity_equal_before_after: identityEqual,
    capture_integrity_status: captureIntegrity,
    identity_drift: identityDrift,
    evidence_dir: dir,
  };
}

function safeUntracked(worktreePath) {
  try {
    return G.untrackedPaths(worktreePath);
  } catch {
    return [];
  }
}

/**
 * 解释“执行前后源码身份不同”。
 * 若新增的未跟踪文件恰好就是 Recipe 声明的产物，直接给出 .gitignore 的处理方式——
 * 否则用户只会看到一个 identity_equal_before_after: false，无从下手。
 */
function describeDrift(worktreePath, untrackedBefore, artifacts) {
  const nowUntracked = safeUntracked(worktreePath);
  const added = nowUntracked.filter((p) => !untrackedBefore.has(p));
  const removed = [...untrackedBefore].filter((p) => !nowUntracked.includes(p));
  const declared = new Set(artifacts.map((a) => a.replace(/^\.\//, "")));

  const addedAreDeclaredArtifacts =
    added.length > 0 && added.every((p) => declared.has(p));
  return {
    added_untracked: added.slice(0, 20),
    removed_untracked: removed.slice(0, 20),
    caused_by_declared_artifacts: addedAreDeclaredArtifacts,
    hint: addedAreDeclaredArtifacts
      ? `Recipe 声明的产物写在工作区内且未被 .gitignore 排除，因此执行本身改变了源码身份。` +
        `处理：把 ${added.join(", ")} 加入 .gitignore 后重新 verify。`
      : "执行期间工作区内容发生了变化。处理：确认没有其他进程在改动该 worktree，然后重新 verify。",
  };
}

/**
 * 产物路径必须落在执行目录内。
 * 否则 `../../../board.sqlite` 一类的路径会逃出 evidence 目录，覆盖仓库数据库。
 */
export function assertSafeArtifactPath(rel) {
  const p = String(rel);
  if (path.isAbsolute(p)) {
    throw new Error(`产物路径不能是绝对路径：${p}`);
  }
  if (p.split(/[/\\]/).includes("..")) {
    throw new Error(`产物路径不能包含 ..：${p}`);
  }
}

export function identityBudgetMessage(detail) {
  const mib = (n) => `${(n / 1024 / 1024).toFixed(0)} MiB`;
  return (
    `当前工作区包含 ${mib(detail.observed_bytes)} / ${detail.observed_files} 个未跟踪文件，` +
    `超过 ${mib(detail.limit_bytes)} / ${detail.limit_files} 个的身份计算预算。\n` +
    "无法判断 Checkpoint 或 Verification 是否对应当前源码。\n" +
    "处理：将生成产物加入 .gitignore，或调整 identity budget。"
  );
}
