import fs from "node:fs";
import path from "node:path";
import { sha256, canonicalJson } from "./ids.js";
import * as G from "./git.js";
import { configPath } from "./paths.js";

/** 9.5 身份计算预算。默认值可由 repo 配置覆盖。 */
export const DEFAULT_BUDGET = {
  max_untracked_files: 2000,
  max_untracked_total_bytes: 128 * 1024 * 1024,
};

export function loadBudget(repoId) {
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath(repoId), "utf8"));
    return { ...DEFAULT_BUDGET, ...(cfg.identity_budget ?? {}) };
  } catch {
    return { ...DEFAULT_BUDGET };
  }
}

/**
 * untracked manifest（9.2）。
 * 只接受 Git 报告的非 ignored untracked 路径，禁止自行遍历工作区。
 * 预算检查发生在内容哈希之前；超限时不生成截断哈希（9.5）。
 */
function untrackedManifest(worktree, budget) {
  const paths = G.untrackedPaths(worktree).sort();
  let totalBytes = 0;
  const sized = [];
  const largest = [];
  for (const rel of paths) {
    let size = 0;
    let kind = "file";
    try {
      const st = fs.lstatSync(path.join(worktree, rel));
      // 符号链接也是 Git 会跟踪的内容，只是内容是链接目标而不是文件字节。
      // 按 isFile() 跳过会让新增或改向一个未跟踪的符号链接完全不改变源码身份，
      // 已通过的 Verification 仍然是 passing_current——一个安静的错误结论。
      if (st.isSymbolicLink()) kind = "symlink";
      else if (st.isFile()) kind = "file";
      // 其余类型（fifo、socket、设备）无法读出内容，但它们的出现与消失仍然是
      // 工作区的变化。记下路径与类型，内容标为 unhashable，不假装没看见。
      else kind = "unhashable";
      size = kind === "unhashable" ? 0 : st.size;
    } catch {
      continue; // 列出后被删除：本轮跳过，下轮扫描自然收敛
    }
    totalBytes += size;
    sized.push({ rel, size, kind });
    largest.push({ path: rel, bytes: size });
  }

  if (
    sized.length > budget.max_untracked_files ||
    totalBytes > budget.max_untracked_total_bytes
  ) {
    largest.sort((a, b) => b.bytes - a.bytes);
    return {
      status: "unavailable",
      reason: "untracked_budget_exceeded",
      observed_files: sized.length,
      observed_bytes: totalBytes,
      limit_files: budget.max_untracked_files,
      limit_bytes: budget.max_untracked_total_bytes,
      largest_untracked_paths: largest.slice(0, 5),
    };
  }

  const lines = [];
  for (const { rel, size, kind } of sized) {
    let contentHash;
    try {
      if (kind === "symlink") contentHash = sha256(fs.readlinkSync(path.join(worktree, rel)));
      else if (kind === "file") contentHash = sha256(fs.readFileSync(path.join(worktree, rel)));
      else contentHash = "unhashable";
    } catch {
      continue;
    }
    lines.push(`${rel}\0${kind}\0${size}\0${contentHash}`);
  }
  return { status: "available", sha256: sha256(lines.join("\n")), files: sized.length };
}

/**
 * Source Content Identity（9.2）：只描述源码内容，用于 Verification 过期判定。
 * index_tree_sha 由 `git ls-files -s` 的完整索引条目摘要得出——它覆盖整个索引，
 * 且不像 `git write-tree` 那样会向对象库写入新对象。
 */
export function sourceContentIdentity(worktree, budget) {
  const untracked = untrackedManifest(worktree, budget);
  if (untracked.status !== "available") {
    return { status: "unavailable", detail: untracked };
  }
  return {
    status: "available",
    value: {
      head_sha: G.headSha(worktree),
      index_tree_sha: sha256(G.indexEntries(worktree).join("\0")),
      tracked_patch_sha256: sha256(G.trackedPatch(worktree)),
      untracked_manifest_sha256: untracked.sha256,
    },
  };
}

/**
 * Workspace Context Identity（9.2）：源码内容 + 现场位置，用于 Checkpoint 覆盖关系。
 * criterion_sha256 不进入任何一层身份，单独比较（否则无法区分 stale_spec 与 stale_source）。
 */
export function workspaceContextIdentity(repoId, worktree, sourceIdentity) {
  return {
    repo_id: repoId,
    canonical_worktree_path: worktree,
    branch: G.currentBranch(worktree),
    source_content_identity: sourceIdentity,
  };
}

export function workspaceStateHash(contextIdentity) {
  return sha256(canonicalJson(contextIdentity));
}

export function sourceIdentityEquals(a, b) {
  if (!a || !b) return false;
  return canonicalJson(a) === canonicalJson(b);
}

/**
 * 9.6 evaluation_availability。
 * 所有依赖当前状态比较的派生结论都必须先检查它。
 */
export function evaluate(repoId, worktree, budget) {
  let source;
  try {
    source = sourceContentIdentity(worktree, budget);
  } catch (e) {
    if (e instanceof G.GitScanError) {
      return {
        availability: "git_state_unavailable",
        gitError: { command: e.command, exit_code: e.exitCode, stderr_tail: e.stderrTail },
      };
    }
    throw e;
  }
  if (source.status !== "available") {
    return { availability: "source_identity_unavailable", identityDetail: source.detail };
  }
  const context = workspaceContextIdentity(repoId, worktree, source.value);
  return {
    availability: "available",
    sourceContentIdentity: source.value,
    workspaceContextIdentity: context,
    workspaceStateHash: workspaceStateHash(context),
  };
}
