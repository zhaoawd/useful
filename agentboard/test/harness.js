import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const BIN = path.resolve(fileURLToPath(new URL("../bin/agentboard", import.meta.url)));

const created = [];

export function makeSandbox(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `agentboard-${name}-`));
  created.push(root);
  const home = path.join(root, "home");
  const repo = path.join(root, "repo");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });

  const env = { ...process.env, AGENTBOARD_HOME: home, GIT_CONFIG_GLOBAL: "/dev/null" };

  const git = (args, cwd = repo) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}\n${r.stderr}`);
    return r.stdout;
  };

  git(["init", "-q", "-b", "main", "."]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(repo, "src.txt"), "v1\n");
  git(["add", "-A"]);
  git(["commit", "-qm", "init"]);

  const ab = (args, opts = {}) => {
    const r = spawnSync(process.execPath, [BIN, ...args], {
      cwd: opts.cwd ?? repo,
      encoding: "utf8",
      env: opts.env ?? env,
      input: opts.input ?? "",
    });
    return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };

  /** 断言命令成功；失败时把 stderr 一并抛出，避免测试里只看到一个 code。 */
  const abOk = (args, opts) => {
    const r = ab(args, opts);
    if (r.code !== 0) {
      throw new Error(`agentboard ${args.join(" ")} 期望成功，实际 code=${r.code}\n${r.stderr}${r.stdout}`);
    }
    return r;
  };

  const attention = () => JSON.parse(abOk(["status", "--json"]).stdout).attention;

  const write = (rel, content) => {
    const p = path.join(repo, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  };

  /** 合并写入仓库配置，不覆盖已有键。 */
  const setConfig = (patch) => {
    const file = configFile();
    let cfg = {};
    try {
      cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      /* 还没有配置文件 */
    }
    const merge = (a, b) => {
      const out = { ...a };
      for (const [k, v] of Object.entries(b)) {
        out[k] = v && typeof v === "object" && !Array.isArray(v) ? merge(a[k] ?? {}, v) : v;
      }
      return out;
    };
    fs.writeFileSync(file, `${JSON.stringify(merge(cfg, patch), null, 2)}\n`);
  };

  /**
   * 装一个假的旁路摘要器。测试不能依赖真实模型：输出必须可预期，
   * 而且 CI 里不该有网络调用。fixture 覆盖的是"解析 + 落库 + 规则"，
   * 模型本身的质量不是这里能验证的东西。
   */
  const useSummarizer = (output) => {
    const file = path.join(root, `summarizer-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(file, typeof output === "string" ? output : JSON.stringify(output));
    setConfig({
      phase: 2,
      semantic: { enabled: true, command: ["sh", "-c", `cat >/dev/null; cat ${file}`] },
    });
    return file;
  };

  const failingSummarizer = (code = 3) => {
    setConfig({
      phase: 2,
      semantic: { enabled: true, command: ["sh", "-c", `cat >/dev/null; exit ${code}`] },
    });
  };

  const setBudget = (budget) => setConfig({ identity_budget: budget });

  const evidencePathFor = (verificationId) => {
    const repoIds = fs.readdirSync(path.join(home, "repos"));
    return path.join(home, "repos", repoIds[0], "evidence", verificationId);
  };

  const configFile = () => {
    const repoIds = fs.readdirSync(path.join(home, "repos"));
    return path.join(home, "repos", repoIds[0], "config.json");
  };

  const dbFile = () => {
    const repoIds = fs.readdirSync(path.join(home, "repos"));
    return path.join(home, "repos", repoIds[0], "board.sqlite");
  };

  const query = (sql, ...params) => {
    const db = new DatabaseSync(dbFile());
    try {
      return db.prepare(sql).all(...params);
    } finally {
      db.close();
    }
  };

  const attemptRow = (worktreePath) =>
    query("SELECT * FROM attempts WHERE worktree_path = ?", worktreePath)[0];

  const checkpointsOf = (worktreePath) =>
    query(
      "SELECT * FROM checkpoints WHERE worktree_path = ? ORDER BY created_at",
      worktreePath,
    );

  /** 新建 linked worktree。目录名与分支名分别参与 7.3 的自动关联。 */
  const addWorktree = (dirName, branch) => {
    const wtPath = path.join(root, dirName);
    git(["worktree", "add", "-q", "-b", branch, wtPath]);
    return { path: fs.realpathSync(wtPath), branch };
  };

  /**
   * 并发跑 n 个 agentboard 子命令，返回各自的退出码。
   * 测试框架是同步的，因此用 shell 起后台进程再 wait，而不是在 JS 里同步轮询。
   */
  const concurrent = (args, n) => {
    const errFile = path.join(root, "concurrent.err");
    const script =
      `pids=""; ` +
      `for i in $(seq 1 ${n}); do ` +
      `"${process.execPath}" "${BIN}" ${args.join(" ")} >/dev/null 2>>"${errFile}" & ` +
      `pids="$pids $!"; done; ` +
      `codes=""; for p in $pids; do wait $p; codes="$codes $?"; done; echo $codes`;
    const r = spawnSync("sh", ["-c", script], { cwd: repo, env, encoding: "utf8" });
    const codes = (r.stdout ?? "").trim().split(/\s+/).filter(Boolean).map(Number);
    let stderr = "";
    try {
      stderr = fs.readFileSync(errFile, "utf8");
    } catch {
      /* 没有失败就没有这个文件 */
    }
    return { codes, stderr };
  };

  return {
    root,
    home,
    repo,
    concurrent,
    repoReal: fs.realpathSync(repo),
    env,
    git,
    ab,
    abOk,
    attention,
    write,
    setBudget,
    setConfig,
    useSummarizer,
    failingSummarizer,
    configFile,
    evidencePathFor,
    query,
    attemptRow,
    checkpointsOf,
    addWorktree,
  };
}

export function cleanupAll() {
  for (const dir of created) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 留在临时目录里也无妨 */
    }
  }
}

/** 从 status --json 中取某个规则族的项，供断言使用。 */
export function pick(items, family, subjectFilter = () => true) {
  return items.filter((i) => i.rule_family === family && subjectFilter(i.subject));
}

export function reasonsOf(items, family) {
  return pick(items, family).map((i) => i.reason).sort();
}
