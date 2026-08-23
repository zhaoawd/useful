import fs from "node:fs";
import path from "node:path";
import * as G from "./git.js";
import { repoDir, dbPath } from "./paths.js";
import { loadBudget, DEFAULT_BUDGET } from "./identity.js";
import { recheckEvidence } from "./evidence.js";

export function runDoctor(db, repoId, cwd, { identityBudget = false } = {}) {
  const lines = [];
  lines.push(`repo_id: ${repoId}`);
  lines.push(`db: ${dbPath(repoId)}`);
  lines.push(`data dir: ${repoDir(repoId)}`);

  try {
    const list = G.worktreeList(cwd);
    lines.push(`git worktree scan: ok (${list.length} 个)`);
  } catch (e) {
    lines.push(`git worktree scan: FAILED — ${e.command}`);
    lines.push(`  ${e.stderrTail}`);
  }

  const budget = loadBudget(repoId);
  lines.push(
    `identity budget: files ${budget.max_untracked_files}` +
      `${budget.max_untracked_files === DEFAULT_BUDGET.max_untracked_files ? " (默认)" : ""}` +
      `, bytes ${budget.max_untracked_total_bytes}` +
      `${budget.max_untracked_total_bytes === DEFAULT_BUDGET.max_untracked_total_bytes ? " (默认)" : ""}`,
  );

  if (identityBudget) {
    lines.push("", "未跟踪文件明细（非 ignored，按体积降序）：");
    const attempts = db
      .prepare("SELECT worktree_path FROM attempts WHERE repo_id = ? AND removed_at IS NULL")
      .all(repoId);
    for (const { worktree_path } of attempts) {
      let entries = [];
      try {
        entries = G.untrackedPaths(worktree_path)
          .map((rel) => {
            try {
              const st = fs.lstatSync(path.join(worktree_path, rel));
              return st.isFile() ? { rel, bytes: st.size } : null;
            } catch {
              return null;
            }
          })
          .filter(Boolean)
          .sort((a, b) => b.bytes - a.bytes);
      } catch (e) {
        lines.push(`  ${worktree_path}: 扫描失败 — ${e.message}`);
        continue;
      }
      const total = entries.reduce((n, e) => n + e.bytes, 0);
      lines.push(
        `  ${worktree_path}: ${entries.length} 个文件，${(total / 1024 / 1024).toFixed(1)} MiB`,
      );
      for (const e of entries.slice(0, 10)) {
        lines.push(`    ${(e.bytes / 1024 / 1024).toFixed(1)} MiB  ${e.rel}`);
      }
    }
  }

  // 证据完整性巡检：读取的是 current_evidence_integrity，不是创建时的 capture 字段
  const runs = db.prepare("SELECT * FROM verification_runs ORDER BY finished_at DESC").all();
  let invalid = 0;
  for (const run of runs) {
    if (recheckEvidence(repoId, run).status !== "valid") invalid += 1;
  }
  lines.push("", `verification runs: ${runs.length}，当前完整性校验失败 ${invalid} 条`);

  const failLog = path.join(repoDir(repoId), "hook-failures.log");
  if (fs.existsSync(failLog)) {
    const entries = fs.readFileSync(failLog, "utf8").trim().split("\n").filter(Boolean);
    lines.push("", `Hook 失败记录: ${entries.length} 条 — ${failLog}`);
    for (const e of entries.slice(-5)) lines.push(`  ${e}`);
  } else {
    lines.push("", "Hook 失败记录: 无");
  }

  const obs = db.prepare("SELECT COUNT(*) AS n FROM attention_observations").get().n;
  lines.push(`attention observations: ${obs} 条（只在 Queue 输出变化时写入）`);

  return `${lines.join("\n")}\n`;
}
