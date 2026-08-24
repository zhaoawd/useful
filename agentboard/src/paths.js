import os from "node:os";
import path from "node:path";
import fs from "node:fs";

/** 数据根目录。AGENTBOARD_HOME 用于测试与自定义安装。 */
export function dataHome() {
  if (process.env.AGENTBOARD_HOME) return path.resolve(process.env.AGENTBOARD_HOME);
  return path.join(os.homedir(), ".local", "share", "agentboard");
}

export function repoDir(repoId) {
  return path.join(dataHome(), "repos", repoId);
}

export function dbPath(repoId) {
  return path.join(repoDir(repoId), "board.sqlite");
}

export function evidenceDir(repoId, verificationId) {
  return path.join(repoDir(repoId), "evidence", verificationId);
}

/** 旁路摘要器的输入暂存：last_assistant_message 是语义输入，不属于 facts，不进 SQLite。 */
export function pendingDir(repoId) {
  return path.join(repoDir(repoId), "pending");
}

export function pendingInputPath(repoId, checkpointId) {
  return path.join(pendingDir(repoId), `${checkpointId}.json`);
}

export function configPath(repoId) {
  return path.join(repoDir(repoId), "config.json");
}

/**
 * canonical_worktree_path = realpath + 去尾斜杠（7.4）。
 * realpath 已按磁盘上的真实名称解析，因此在 macOS/Windows 这类大小写不敏感的
 * 文件系统上，不同写法的输入会收敛到同一个字符串；不再额外转小写，以免显示
 * 出来的路径与用户磁盘上的实际名称不一致。
 */
export function canonicalPath(p) {
  let real;
  try {
    real = fs.realpathSync(p);
  } catch {
    real = path.resolve(p);
  }
  return real.replace(/[/\\]+$/, "") || path.sep;
}
