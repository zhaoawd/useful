import { spawnSync } from "node:child_process";

export class GitScanError extends Error {
  constructor(command, exitCode, stderr) {
    super(`git 命令失败：${command}`);
    this.name = "GitScanError";
    this.command = command;
    this.exitCode = exitCode;
    this.stderrTail = String(stderr ?? "").split("\n").slice(-5).join("\n").trim();
  }
}

/** 统一的 git 调用。maxBuffer 放大以容纳大 diff。 */
export function git(args, cwd, { allowFail = false, input } = {}) {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "buffer",
    maxBuffer: 512 * 1024 * 1024,
    input,
  });
  if (r.error) throw new GitScanError(`git ${args.join(" ")}`, -1, r.error.message);
  if (r.status !== 0 && !allowFail) {
    throw new GitScanError(`git ${args.join(" ")}`, r.status, r.stderr?.toString("utf8"));
  }
  return {
    code: r.status,
    stdout: r.stdout ?? Buffer.alloc(0),
    stderr: r.stderr?.toString("utf8") ?? "",
  };
}

export function gitText(args, cwd, opts) {
  return git(args, cwd, opts).stdout.toString("utf8");
}

function splitNul(buf) {
  const s = buf.toString("utf8");
  const parts = s.split("\0");
  if (parts.length && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

export function gitCommonDir(cwd) {
  const out = gitText(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd).trim();
  if (!out) throw new GitScanError("git rev-parse --git-common-dir", 1, "空输出");
  return out;
}

export function isInsideRepo(cwd) {
  const r = git(["rev-parse", "--is-inside-work-tree"], cwd, { allowFail: true });
  return r.code === 0 && r.stdout.toString("utf8").trim() === "true";
}

/** git worktree list --porcelain -z（12.1） */
export function worktreeList(cwd) {
  const items = [];
  let cur = null;
  for (const line of splitNul(git(["worktree", "list", "--porcelain", "-z"], cwd).stdout)) {
    if (line.startsWith("worktree ")) {
      if (cur) items.push(cur);
      cur = { path: line.slice(9), head: null, branch: null, detached: false, locked: false, prunable: false };
    } else if (!cur) {
      continue;
    } else if (line.startsWith("HEAD ")) {
      cur.head = line.slice(5);
    } else if (line.startsWith("branch ")) {
      cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
    } else if (line === "detached") {
      cur.detached = true;
    } else if (line === "locked" || line.startsWith("locked ")) {
      cur.locked = true;
    } else if (line === "prunable" || line.startsWith("prunable ")) {
      cur.prunable = true;
    }
  }
  if (cur) items.push(cur);
  return items;
}

/**
 * git status --porcelain=v2 -z --branch（12.2）
 * v2 的 `1`/`2` 行含固定字段，路径在最后；`2`（重命名）多一个 NUL 分隔的原路径。
 */
export function statusV2(cwd) {
  const out = {
    branch: null,
    headSha: null,
    ahead: null,
    behind: null,
    upstream: null,
    trackedChangedCount: 0,
    untrackedCount: 0,
  };
  const fields = splitNul(git(["status", "--porcelain=v2", "-z", "--branch"], cwd).stdout);
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (f.startsWith("# branch.oid ")) {
      const v = f.slice(13).trim();
      out.headSha = v === "(initial)" ? null : v;
    } else if (f.startsWith("# branch.head ")) {
      const v = f.slice(14).trim();
      out.branch = v === "(detached)" ? null : v;
    } else if (f.startsWith("# branch.upstream ")) {
      out.upstream = f.slice(18).trim();
    } else if (f.startsWith("# branch.ab ")) {
      const m = f.slice(12).trim().match(/^\+(-?\d+)\s+-(-?\d+)$/);
      if (m) {
        out.ahead = Number(m[1]);
        out.behind = Number(m[2]);
      }
    } else if (f.startsWith("1 ") || f.startsWith("u ")) {
      out.trackedChangedCount += 1;
    } else if (f.startsWith("2 ")) {
      // 重命名/复制：本条给出新路径，下一个字段是原路径，跳过它
      out.trackedChangedCount += 1;
      i += 1;
    } else if (f.startsWith("? ")) {
      out.untrackedCount += 1;
    }
  }
  return out;
}

/**
 * 变更文件列表。porcelain v2 的字段数是固定的，路径是最后一个字段：
 *   1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>            → 索引 8
 *   2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <Xscore> <path>   → 索引 9，后跟原路径
 *   u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>  → 索引 10
 * 路径本身可能含空格，因此用 slice(n).join(" ") 而不是取最后一段。
 */
const PATH_FIELD_INDEX = { "1": 8, "2": 9, u: 10 };

export function changedFiles(cwd) {
  const files = [];
  const fields = splitNul(git(["status", "--porcelain=v2", "-z"], cwd).stdout);
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    const kind = f.slice(0, 1);
    const idx = PATH_FIELD_INDEX[kind];
    if (idx === undefined || f.slice(1, 2) !== " ") continue;
    files.push(f.split(" ").slice(idx).join(" "));
    if (kind === "2") i += 1; // 跳过重命名的原路径字段
  }
  return files;
}

/**
 * 未跟踪且未被 ignore 的路径（9.2）。
 * 必须用 Git 报告，禁止自行遍历工作区。
 */
export function untrackedPaths(cwd) {
  return splitNul(git(["ls-files", "--others", "--exclude-standard", "-z"], cwd).stdout);
}

/** 索引内容摘要来源：mode sha stage\tpath，逐条覆盖整个 index。 */
export function indexEntries(cwd) {
  return splitNul(git(["ls-files", "-s", "-z"], cwd).stdout);
}

/** 相对 HEAD 的 staged + unstaged tracked diff（9.2）。 */
export function trackedPatch(cwd) {
  const hasHead = git(["rev-parse", "--verify", "HEAD"], cwd, { allowFail: true }).code === 0;
  const args = ["diff", "--no-color", "--no-ext-diff", "--binary"];
  if (hasHead) args.push("HEAD");
  return git(args, cwd).stdout;
}

/**
 * 哪些路径已被 .gitignore 排除。
 * 用于在登记 Recipe 时提前发现“产物会改变源码身份”这一类问题（9.2）。
 */
export function ignoredPaths(cwd, paths) {
  if (!paths.length) return new Set();
  // encoding: "buffer" 下 input 必须也是 Buffer
  const r = git(["check-ignore", "-z", "--stdin"], cwd, {
    allowFail: true,
    input: Buffer.from(paths.join("\0"), "utf8"),
  });
  return new Set(splitNul(r.stdout));
}

export function headSha(cwd) {
  const r = git(["rev-parse", "HEAD"], cwd, { allowFail: true });
  return r.code === 0 ? r.stdout.toString("utf8").trim() : null;
}

export function currentBranch(cwd) {
  const r = git(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd, { allowFail: true });
  return r.code === 0 ? r.stdout.toString("utf8").trim() : null;
}

/**
 * 12.5 Commit trailer 解析。
 * 用 `%(trailers:key=...)` 让 Git 自己解析，不手写正则去切 commit message——
 * trailer 的折行与续行规则不该在这里重新实现一遍。
 */
export function commitTrailers(cwd, key, limit = 30) {
  const r = git(
    ["log", `-${limit}`, "--format=%H%x1f%(trailers:key=" + key + ",valueonly,separator=%x1e)%x1d"],
    cwd,
    { allowFail: true },
  );
  if (r.code !== 0) return [];
  return r.stdout
    .toString("utf8")
    .split("\x1d")
    .map((entry) => entry.replace(/^\n/, ""))
    .filter(Boolean)
    .map((entry) => {
      const [sha, values] = entry.split("\x1f");
      return {
        sha,
        values: (values ?? "").split("\x1e").map((v) => v.trim()).filter(Boolean),
      };
    })
    .filter((c) => c.sha);
}

/** 本轮新增 commit：相对 upstream 或 base。没有比较基准时返回 null。 */
export function commitsAhead(cwd, baseRef) {
  if (!baseRef) return null;
  const r = git(["rev-list", "--count", `${baseRef}..HEAD`], cwd, { allowFail: true });
  if (r.code !== 0) return null;
  return Number(r.stdout.toString("utf8").trim());
}
