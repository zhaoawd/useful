import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { openDb } from "./db.js";
import { canonicalPath, repoDir, dataHome, configPath } from "./paths.js";
import { resolveRepo, currentWorktree, upsertAttempt, getAttempt } from "./repo.js";
import { gitCommonDir, git } from "./git.js";
import { nowIso } from "./ids.js";
import { createCheckpoint } from "./checkpoint.js";
import { phaseOf } from "./config.js";
import { scheduleSummarize } from "./summarize.js";

const BIN = path.resolve(fileURLToPath(new URL("../bin/agentboard", import.meta.url)));

/**
 * 16.2 阶段一实际启用的事件。
 * 只有 Stop 与 SessionEnd，且只触发 facts 采集，不调用 LLM。
 * SessionStart / StopFailure / PostToolUse / Worktree 事件属于阶段二（16.3）。
 */
export const PHASE1_EVENTS = ["Stop", "SessionEnd"];

/**
 * 16.3 阶段二候选事件。
 * SessionStart 让 Session 存活可观测，StopFailure 是异常停止的缺失交接线索，
 * PostToolUse 只更新活动时间，三者都不调用 LLM。
 */
export const PHASE2_EVENTS = ["SessionStart", "StopFailure", "PostToolUse"];

export function eventsFor(phase) {
  return phase >= 2 ? [...PHASE1_EVENTS, ...PHASE2_EVENTS] : [...PHASE1_EVENTS];
}

const PROVIDERS = {
  "claude-code": {
    // 装进 settings.local.json 而不是 settings.json：Hook 命令是本机 agentboard
    // 可执行文件的绝对路径，换一台机器必然失效，共享出去只会让别人的会话每次退出
    // 都报错。settings.local.json 正是「本机私有、不入库」的那一层，Claude Code
    // 会把它和 settings.json 的 Hook 合并生效。
    settingsPath: (repoRoot) => path.join(repoRoot, ".claude", "settings.local.json"),
    // 早期版本装在 settings.json；不清理会两边各留一份，同一事件触发两次采集。
    legacySettingsPaths: (repoRoot) => [path.join(repoRoot, ".claude", "settings.json")],
    build(existing, events) {
      const settings = { ...existing };
      settings.hooks = { ...(settings.hooks ?? {}) };
      // 换阶段时先把自己写的全部摘掉，否则从阶段二降回阶段一会留下阶段二的事件
      for (const [name, matchers] of Object.entries(settings.hooks)) {
        if (!Array.isArray(matchers)) continue;
        const kept = matchers.filter((m) => !JSON.stringify(m).includes("agentboard hook"));
        if (kept.length) settings.hooks[name] = kept;
        else delete settings.hooks[name];
      }
      for (const event of events) {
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

  /**
   * 16.4 第二个 Provider。Codex 没有分事件的 Hook，只有一个全局 `notify` 程序：
   * 它在 turn 结束时被调用，payload 作为 argv[1] 传入，而不是 stdin。
   * 适配器要吸收的正是这类差异——事件名、传参方式、字段名都不进核心数据模型。
   */
  codex: {
    kind: "notify",
    settingsPath: () => path.join(os.homedir(), ".codex", "config.toml"),
    /**
     * 只在 notify 尚未配置时写入。已经有别的 notify 程序时**绝不覆盖**：
     * Codex 只允许一个，覆盖等于静默拆掉用户已有的集成。
     */
    install(settingsPath) {
      const line = `notify = ["${BIN}", "hook", "codex-notify"]`;
      let text = "";
      if (fs.existsSync(settingsPath)) text = fs.readFileSync(settingsPath, "utf8");
      if (text.includes("hook\", \"codex-notify") || text.includes("codex-notify")) {
        return { settingsPath, changed: false, note: "已经装好" };
      }
      // 只看第一个表头之前的区域：`[foo]` 下面的 notify 是别的键，不构成冲突
      const topLevel = text.split(/^\s*\[/m)[0];
      const existing = topLevel.match(/^\s*notify\s*=.*$/m);
      if (existing) {
        return {
          settingsPath,
          changed: false,
          conflict: existing[0].trim(),
          note:
            "Codex 只支持一个 notify 程序，已有配置未被覆盖。\n" +
            "处理：写一个转发脚本，同时调用现有程序和：\n" +
            `  ${BIN} hook codex-notify "$1"`,
        };
      }
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(settingsPath, insertTopLevelKey(text, line));
      return { settingsPath, changed: true };
    },
  },

  /**
   * 12.5 Commit trailer 注入。Git 的 prepare-commit-msg 不是 Provider Hook，
   * 但走同一条安装路径：它同样是"低延迟增量信号"，且必须能被干净地卸载。
   */
  git: {
    kind: "git-hook",
    settingsPath: (repoRoot) => path.join(repoRoot, ".git", "hooks", "prepare-commit-msg"),
    install(hookPath, repoRoot) {
      // linked worktree 的 .git 是文件，钩子在 common dir 里
      const real = resolveGitHookPath(repoRoot);
      const body =
        "#!/bin/sh\n" +
        "# agentboard: 注入 Agent-Task / Agent-Worktree trailer（规格 12.5）\n" +
        `"${BIN}" hook prepare-commit-msg "$1" >/dev/null 2>&1 || true\n`;
      if (fs.existsSync(real)) {
        const text = fs.readFileSync(real, "utf8");
        if (text.includes("agentboard")) return { settingsPath: real, changed: false, note: "已经装好" };
        fs.appendFileSync(real, `\n${body}`);
        return { settingsPath: real, changed: true, note: "已追加到既有 prepare-commit-msg" };
      }
      fs.mkdirSync(path.dirname(real), { recursive: true });
      fs.writeFileSync(real, body, { mode: 0o755 });
      return { settingsPath: real, changed: true };
    },
  },
};

/**
 * TOML 里键属于它前面最近的表头。直接追加到文件末尾，如果文件以 `[features]`
 * 之类结尾，写进去的就是 `features.notify`——Codex 根本读不到，而安装还会报成功。
 * 因此顶层键必须插在第一个表头之前。
 */
export function insertTopLevelKey(text, line) {
  const lines = text.length ? text.split("\n") : [];
  const firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
  if (firstTable < 0) {
    const body = text && !text.endsWith("\n") ? `${text}\n` : text;
    return `${body}${line}\n`;
  }
  // 插在表头之前，并与上文留一个空行，避免粘在上一段注释后面
  const before = lines.slice(0, firstTable);
  while (before.length && before[before.length - 1].trim() === "") before.pop();
  return [...before, ...(before.length ? [""] : []), line, "", ...lines.slice(firstTable)].join("\n");
}

function resolveGitHookPath(repoRoot) {
  const commonDir = canonicalPath(gitCommonDir(repoRoot));
  return path.join(commonDir, "hooks", "prepare-commit-msg");
}

export function installHooks(cwd, provider = "claude-code") {
  const spec = PROVIDERS[provider];
  if (!spec) {
    throw new Error(
      `未知 Provider。可选：${Object.keys(PROVIDERS).join(", ")}\n` +
        "第二个 Provider Adapter 属于阶段二（6.3）。",
    );
  }
  const repoRoot = currentWorktree(cwd);
  if (spec.kind === "notify" || spec.kind === "git-hook") {
    const r = spec.install(spec.settingsPath(repoRoot), repoRoot);
    const installedAt = recordHookInstall(cwd, provider);
    return { provider, ...r, events: ["agent-turn-complete"], installedAt, migrated: [] };
  }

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
  const events = eventsFor(phaseOf(resolveRepo(cwd).repoId));
  const next = spec.build(existing, events);
  fs.writeFileSync(settingsPath, `${JSON.stringify(next, null, 2)}\n`);
  const migrated = removeLegacyHooks(spec, repoRoot);

  // 记录安装时刻：Hook 覆盖率的分母是 Provider 的全部 transcript，
  // 不划窗口就会把安装之前的历史会话算进去，得出一个必然极低且无意义的比值。
  const installedAt = recordHookInstall(cwd, provider);
  return { provider, settingsPath, events, installedAt, migrated };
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
  // 终端上没有人会往 stdin 里喂 JSON，读它只会一直阻塞——而这条路径挂住的是
  // Agent 的退出（或者 git commit）。手工执行与 Git Hook 都走这一支。
  if (process.stdin.isTTY) return {};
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
/** 哪些事件触发 facts 采集。其余只更新活动时间，不生成 Checkpoint（16.3）。 */
const CHECKPOINT_EVENTS = new Set(["stop", "sessionend", "stopfailure", "codex-notify"]);

/**
 * Provider 之间的差异全部吸收在这里：
 * Claude Code 走 stdin JSON，Codex 走 argv JSON 且字段名不同（16.4）。
 */
function readEventPayload(event, argv) {
  // Git 的 prepare-commit-msg 从 argv 拿消息文件，stdin 是 git 自己的；不能去读
  if (event === "prepare-commit-msg") {
    return { provider: "git", cwd: null, session_id: null, last_message: null, skip: false };
  }
  if (event === "codex-notify") {
    const raw = argv?.[0];
    let d = {};
    try {
      d = raw ? JSON.parse(raw) : {};
    } catch {
      d = {};
    }
    return {
      provider: "codex",
      cwd: d.cwd ?? null,
      // thread-id 是会话，turn-id 只是一轮。用 turn-id 当 session 会让同一个会话的
      // 每一轮都算成一个新 Session：recent sessions、Session 关联与 Agent-Session
      // trailer 全部失真。
      session_id: d["thread-id"] ?? d.thread_id ?? d["turn-id"] ?? d.turn_id ?? null,
      last_message: d["last-assistant-message"] ?? null,
      // Codex 的 notify 只有 turn 结束这一种类型，其余类型不该触发采集
      skip: d.type ? d.type !== "agent-turn-complete" : false,
    };
  }
  const d = readHookPayload();
  return {
    provider: "claude-code",
    cwd: d.cwd ?? null,
    session_id: d.session_id ?? d.sessionId ?? null,
    last_message: d.last_assistant_message ?? d.lastAssistantMessage ?? null,
    skip: false,
  };
}

/**
 * 12.5：用 `git interpret-trailers` 注入，不自己拼字符串——
 * 已经存在同名 trailer 时要按 Git 的规则合并，而不是重复追加一行。
 */
function injectTrailers(cwd, msgFile) {
  const { repoId } = resolveRepo(cwd);
  const db = openDb(repoId);
  const worktree = currentWorktree(cwd);
  const attempt = getAttempt(db, repoId, worktree);
  if (!attempt?.task_id) return false;
  const session = db
    .prepare(
      `SELECT provider, session_id FROM sessions WHERE repo_id = ? AND worktree_path = ?
        ORDER BY last_seen_at DESC LIMIT 1`,
    )
    .get(repoId, worktree);
  const trailers = [
    `Agent-Task: ${attempt.task_id}`,
    `Agent-Worktree: ${worktree}`,
    ...(session ? [`Agent-Provider: ${session.provider}`, `Agent-Session: ${session.session_id}`] : []),
  ];
  const args = ["interpret-trailers", "--in-place", "--if-exists", "addIfDifferent"];
  for (const t of trailers) args.push("--trailer", t);
  args.push(msgFile);
  git(args, worktree, { allowFail: true });
  return true;
}

export function handleHookEvent(cwd, event, flags, argv = []) {
  if (!event) {
    throw new Error("用法：agentboard hook <stop|sessionend|sessionstart|stopfailure|posttooluse|codex-notify>");
  }
  const payload = readEventPayload(event, argv);
  const workdir = payload.cwd ? canonicalPath(String(payload.cwd)) : cwd;

  try {
    if (event === "prepare-commit-msg") {
      const msgFile = argv?.[0];
      if (msgFile) injectTrailers(workdir, msgFile);
      return 0;
    }
    if (payload.skip) return 0;
    const { repoId } = resolveRepo(workdir);
    const db = openDb(repoId);
    const worktree = currentWorktree(workdir);
    const provider =
      flags?.provider && flags.provider !== true ? String(flags.provider) : payload.provider;
    const sessionId = payload.session_id ?? null;

    if (sessionId) {
      upsertAttempt(db, repoId, worktree);
      recordSession(db, repoId, worktree, provider, sessionId, event);
    }

    if (!CHECKPOINT_EVENTS.has(event)) {
      // SessionStart / PostToolUse 只是活动信号：既不采 facts 也不调模型。
      process.stdout.write(`agentboard: ${event} 已记录活动\n`);
      return 0;
    }

    const r = createCheckpoint(db, repoId, worktree, {
      provider,
      sessionId,
      lastMessage: payload.last_message,
    });
    // 摘要必须走独立进程：Hook 不能阻塞 Agent 退出（16.5）
    scheduleSummarize(repoId, r, payload.last_message, { cwd: worktree });
    process.stdout.write(
      `agentboard: ${r.checkpoint_id} facts=${r.facts_status} semantic=${r.semantic_status} (${event})\n`,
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
  const endReason = event === "sessionend" ? "session_end" : event === "stopfailure" ? "stop_failure" : null;
  // started_at 只有 SessionStart 能写。阶段一没有这个事件，因此那时的 Session
  // 只能说"最近有过活动"，不能说"正在运行"——这正是 15.1 用 recent 的原因。
  const startedAt = event === "sessionstart" ? now : null;
  if (existing) {
    db.prepare(
      `UPDATE sessions
          SET last_seen_at = ?, worktree_path = ?,
              end_reason = COALESCE(?, end_reason),
              started_at = COALESCE(started_at, ?)
        WHERE provider = ? AND session_id = ?`,
    ).run(now, worktree, endReason, startedAt, provider, sessionId);
    return;
  }
  db.prepare(
    `INSERT INTO sessions
       (provider, session_id, repo_id, worktree_path, first_seen_at, last_seen_at, end_reason, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(provider, sessionId, repoId, worktree, now, now, endReason, startedAt);
}
