import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "./db.js";
import { canonicalPath, repoDir, dataHome, configPath } from "./paths.js";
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
    // 装进 settings.local.json 而不是 settings.json：Hook 命令是本机 agentboard
    // 可执行文件的绝对路径，换一台机器必然失效，共享出去只会让别人的会话每次退出
    // 都报错。settings.local.json 正是「本机私有、不入库」的那一层，Claude Code
    // 会把它和 settings.json 的 Hook 合并生效。
    settingsPath: (repoRoot) => path.join(repoRoot, ".claude", "settings.local.json"),
    // 早期版本装在 settings.json；不清理会两边各留一份，同一事件触发两次采集。
    legacySettingsPaths: (repoRoot) => [path.join(repoRoot, ".claude", "settings.json")],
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
  const migrated = removeLegacyHooks(spec, repoRoot);

  // 记录安装时刻：Hook 覆盖率的分母是 Provider 的全部 transcript，
  // 不划窗口就会把安装之前的历史会话算进去，得出一个必然极低且无意义的比值。
  const installedAt = recordHookInstall(cwd, provider);
  return { provider, settingsPath, events: PHASE1_EVENTS, installedAt, migrated };
}

/**
 * 把旧位置里属于 agentboard 的 Hook 摘掉。只删自己写的条目：别人在同一个文件里
 * 配的 Hook 必须原样留下。摘完如果整个文件只剩空壳，就连文件一起删——留一个
 * `{}` 在未跟踪状态下会一直算作源码活动，参与身份计算。
 */
function removeLegacyHooks(spec, repoRoot) {
  const migrated = [];
  for (const file of spec.legacySettingsPaths?.(repoRoot) ?? []) {
    if (!fs.existsSync(file)) continue;
    let settings;
    try {
      settings = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      // 不是我们写的格式就不碰：宁可留下重复 Hook，也不能损坏别人的配置。
      continue;
    }
    const hooks = settings.hooks;
    if (!hooks || typeof hooks !== "object") continue;
    let changed = false;
    for (const [event, matchers] of Object.entries(hooks)) {
      if (!Array.isArray(matchers)) continue;
      const kept = matchers.filter((m) => !JSON.stringify(m).includes("agentboard hook"));
      if (kept.length === matchers.length) continue;
      changed = true;
      if (kept.length) hooks[event] = kept;
      else delete hooks[event];
    }
    if (!changed) continue;
    if (!Object.keys(hooks).length) delete settings.hooks;
    if (Object.keys(settings).length) {
      fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
    } else {
      fs.rmSync(file);
    }
    migrated.push(file);
  }
  return migrated;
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
    // Hook 不能让 Agent 的正常退出失败，所以这里吞掉异常并返回 0。
    // 但只写 stderr 会让失败随终端一起消失——数据库可能正是不可用的那一个，
    // 因此诊断落到独立的日志文件（4.3 fail-visible）。
    recordHookFailure(workdir, event, e);
    process.stderr.write(`agentboard hook ${event} 失败：${e?.message ?? e}\n`);
  }
  return 0;
}

function recordHookInstall(cwd, provider) {
  const { repoId } = resolveRepo(cwd);
  const file = configPath(repoId);
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    /* 首次安装 */
  }
  // 只记录首次安装。重装（升级路径、修复配置）不应重置测量窗口，
  // 否则窗口一移，之前积累的试用数据就被排除在指标之外了。
  const existingAt = cfg.hooks_installed_at?.[provider] ?? null;
  const at = existingAt ?? nowIso();
  cfg.hooks_installed_at = { ...(cfg.hooks_installed_at ?? {}), [provider]: at };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`);
  return at;
}

/** metrics 用它作为默认窗口起点。 */
export function hooksInstalledAt(repoId, provider) {
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath(repoId), "utf8"));
    return cfg.hooks_installed_at?.[provider] ?? null;
  } catch {
    return null;
  }
}

export function hookFailureLogPath(workdir) {
  try {
    const { repoId } = resolveRepo(workdir);
    return path.join(repoDir(repoId), "hook-failures.log");
  } catch {
    return path.join(dataHome(), "hook-failures.log");
  }
}

function recordHookFailure(workdir, event, err) {
  try {
    const file = hookFailureLogPath(workdir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(
      file,
      `${JSON.stringify({
        at: nowIso(),
        event,
        cwd: workdir,
        error: String(err?.message ?? err),
      })}\n`,
    );
  } catch {
    /* 日志都写不进去时只能放弃，stderr 仍会输出 */
  }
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
