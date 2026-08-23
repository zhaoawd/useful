import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "./db.js";
import { canonicalPath } from "./paths.js";
import { resolveRepo, currentWorktree, upsertAttempt } from "./repo.js";
import { nowIso } from "./ids.js";
import { createCheckpoint } from "./checkpoint.js";

const BIN = path.resolve(fileURLToPath(new URL("../bin/agentboard", import.meta.url)));

/**
 * 16.2 阶段一实际启用的事件。
 * 只有 Stop 与 SessionEnd，且只触发 facts 采集，不调用 LLM。
 * SessionStart / StopFailure / PostToolUse / Worktree 事件属于阶段二（16.3）。
 */
export const PHASE1_EVENTS = ["Stop", "SessionEnd"];

const PROVIDERS = {
  "claude-code": {
    settingsPath: (repoRoot) => path.join(repoRoot, ".claude", "settings.json"),
    build(existing) {
      const settings = { ...existing };
      settings.hooks = { ...(settings.hooks ?? {}) };
      for (const event of PHASE1_EVENTS) {
        const entry = {
          hooks: [{ type: "command", command: `${BIN} hook ${event.toLowerCase()}` }],
        };
        const current = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
        const withoutOurs = current.filter(
          (m) => !JSON.stringify(m).includes("agentboard hook"),
        );
        settings.hooks[event] = [...withoutOurs, entry];
      }
      return settings;
    },
  },
};

export function installHooks(cwd, provider = "claude-code") {
  const spec = PROVIDERS[provider];
  if (!spec) {
    throw new Error(
      `阶段一只支持一个 Provider。可选：${Object.keys(PROVIDERS).join(", ")}\n` +
        "第二个 Provider Adapter 属于阶段二（6.3）。",
    );
  }
  const repoRoot = currentWorktree(cwd);
  const settingsPath = spec.settingsPath(repoRoot);
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  let existing = {};
  if (fs.existsSync(settingsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    } catch {
      throw new Error(`${settingsPath} 不是合法 JSON，未做修改。`);
    }
  }
  const next = spec.build(existing);
  fs.writeFileSync(settingsPath, `${JSON.stringify(next, null, 2)}\n`);
  return { provider, settingsPath, events: PHASE1_EVENTS };
}

function readHookPayload() {
  try {
    const raw = fs.readFileSync(0, "utf8");
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/**
 * 16.4：Hook 只做快速采集，不阻塞主 Agent 退出，任何失败都写入可观察记录。
 * 因此这里永远返回 0——Hook 自身的问题不能让 Agent 的正常退出失败。
 */
export function handleHookEvent(cwd, event, flags) {
  if (!event) throw new Error("用法：agentboard hook <stop|sessionend>");
  const payload = readHookPayload();
  const workdir = payload.cwd ? canonicalPath(String(payload.cwd)) : cwd;

  try {
    const { repoId } = resolveRepo(workdir);
    const db = openDb(repoId);
    const worktree = currentWorktree(workdir);
    const provider = flags?.provider && flags.provider !== true ? String(flags.provider) : "claude-code";
    const sessionId = payload.session_id ?? payload.sessionId ?? null;

    if (sessionId) {
      upsertAttempt(db, repoId, worktree);
      recordSession(db, repoId, worktree, provider, sessionId, event);
    }

    const r = createCheckpoint(db, repoId, worktree, { provider, sessionId });
    process.stdout.write(
      `agentboard: ${r.checkpoint_id} facts=${r.facts_status} (${event})\n`,
    );
  } catch (e) {
    process.stderr.write(`agentboard hook ${event} 失败：${e?.message ?? e}\n`);
  }
  return 0;
}

function recordSession(db, repoId, worktree, provider, sessionId, event) {
  const now = nowIso();
  const existing = db
    .prepare("SELECT * FROM sessions WHERE provider = ? AND session_id = ?")
    .get(provider, sessionId);
  const endReason = event === "sessionend" ? "session_end" : null;
  if (existing) {
    db.prepare(
      `UPDATE sessions SET last_seen_at = ?, worktree_path = ?, end_reason = COALESCE(?, end_reason)
        WHERE provider = ? AND session_id = ?`,
    ).run(now, worktree, endReason, provider, sessionId);
    return;
  }
  db.prepare(
    `INSERT INTO sessions
       (provider, session_id, repo_id, worktree_path, first_seen_at, last_seen_at, end_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(provider, sessionId, repoId, worktree, now, now, endReason);
}
