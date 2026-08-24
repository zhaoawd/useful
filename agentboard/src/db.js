import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { dbPath, repoDir } from "./paths.js";

export const SCHEMA_VERSION = 2;

/**
 * 多个 Agent 同时停止是核心场景：Stop Hook 会并发写同一个 SQLite。
 * 没有 busy_timeout 时并发写直接抛 SQLITE_BUSY，事实记录会静默丢失。
 */
export const BUSY_TIMEOUT_MS = Number(process.env.AGENTBOARD_BUSY_TIMEOUT_MS ?? 10000);

/** 第 8.3 节的表定义，逐字对应规格。 */
const SCHEMA = `
CREATE TABLE repositories (
  repo_id TEXT PRIMARY KEY,
  git_common_dir TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_scanned_at TEXT
);

CREATE TABLE tasks (
  task_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE task_spec_revisions (
  revision_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  revision_number INTEGER NOT NULL,
  goal TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  spec_sha256 TEXT NOT NULL,
  supersedes_revision_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(task_id, revision_number)
);

CREATE TABLE acceptance_criterion_revisions (
  criterion_revision_id TEXT PRIMARY KEY,
  task_revision_id TEXT NOT NULL REFERENCES task_spec_revisions(revision_id),
  criterion_key TEXT NOT NULL,
  behavior TEXT NOT NULL,
  criterion_sha256 TEXT NOT NULL,
  UNIQUE(task_revision_id, criterion_key)
);

CREATE TABLE attempts (
  repo_id TEXT NOT NULL REFERENCES repositories(repo_id),
  worktree_path TEXT NOT NULL,
  task_id TEXT,
  assignment_source TEXT,
  assignment_evidence TEXT,
  assigned_at TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  removed_at TEXT,
  archived_at TEXT,
  archived_reason TEXT,
  PRIMARY KEY(repo_id, worktree_path)
);

CREATE TABLE sessions (
  provider TEXT NOT NULL,
  session_id TEXT NOT NULL,
  repo_id TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  end_reason TEXT,
  started_at TEXT,
  PRIMARY KEY(provider, session_id)
);

CREATE TABLE git_observations (
  observation_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  branch_name TEXT,
  head_sha TEXT,
  base_branch TEXT,
  ahead_count INTEGER,
  behind_count INTEGER,
  workspace_context_identity_json TEXT NOT NULL,
  observation_sha256 TEXT NOT NULL
);

CREATE TABLE checkpoints (
  checkpoint_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  task_id TEXT,
  task_revision_id TEXT REFERENCES task_spec_revisions(revision_id),
  provider TEXT,
  session_id TEXT,
  workspace_state_hash TEXT,
  semantic_input_hash TEXT,
  facts_json TEXT NOT NULL,
  facts_status TEXT NOT NULL,
  facts_error TEXT,
  semantic_json TEXT,
  semantic_status TEXT NOT NULL,
  semantic_error TEXT,
  semantic_source_checkpoint_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE claims (
  claim_id TEXT PRIMARY KEY,
  checkpoint_id TEXT NOT NULL REFERENCES checkpoints(checkpoint_id),
  claim_scope TEXT NOT NULL,
  raw_criterion_key TEXT,
  criterion_revision_id TEXT
    REFERENCES acceptance_criterion_revisions(criterion_revision_id),
  claim_type TEXT NOT NULL,
  supersedes_claim_id TEXT REFERENCES claims(claim_id),
  claim_text TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE verification_recipe_revisions (
  recipe_revision_id TEXT PRIMARY KEY,
  criterion_revision_id TEXT NOT NULL
    REFERENCES acceptance_criterion_revisions(criterion_revision_id),
  revision_number INTEGER NOT NULL,
  command_json TEXT NOT NULL,
  cwd TEXT NOT NULL,
  expected_exit_code INTEGER NOT NULL DEFAULT 0,
  artifacts_json TEXT,
  supersedes_recipe_id TEXT
    REFERENCES verification_recipe_revisions(recipe_revision_id),
  approved_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(criterion_revision_id, revision_number)
);

CREATE TABLE verification_runs (
  verification_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  criterion_revision_id TEXT NOT NULL
    REFERENCES acceptance_criterion_revisions(criterion_revision_id),
  recipe_revision_id TEXT
    REFERENCES verification_recipe_revisions(recipe_revision_id),
  run_kind TEXT NOT NULL,
  source_content_identity_json TEXT NOT NULL,
  command_json TEXT NOT NULL,
  cwd TEXT NOT NULL,
  os TEXT NOT NULL,
  architecture TEXT NOT NULL,
  exit_code INTEGER NOT NULL,
  evidence_manifest_path TEXT NOT NULL,
  evidence_manifest_sha256 TEXT NOT NULL,
  capture_integrity_status TEXT NOT NULL,
  identity_equal_before_after INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL
);

CREATE TABLE decision_requests (
  request_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  decision_key TEXT NOT NULL,
  context_hash TEXT NOT NULL,
  question TEXT NOT NULL,
  options_json TEXT,
  checkpoint_id TEXT,
  supersedes_request_id TEXT REFERENCES decision_requests(request_id),
  withdrawn_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE decision_records (
  decision_id TEXT PRIMARY KEY,
  decision_key TEXT NOT NULL,
  context_hash TEXT NOT NULL,
  choice TEXT NOT NULL,
  rationale TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(decision_key, context_hash)
);

CREATE TABLE attention_observations (
  observation_id TEXT PRIMARY KEY,
  observed_at TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  input_state_hash TEXT NOT NULL,
  output_hash TEXT NOT NULL,
  output_json TEXT NOT NULL
);

CREATE INDEX idx_checkpoints_attempt
  ON checkpoints(repo_id, worktree_path, created_at);
CREATE INDEX idx_runs_criterion
  ON verification_runs(criterion_revision_id, finished_at);
CREATE INDEX idx_recipes_criterion
  ON verification_recipe_revisions(criterion_revision_id, revision_number);
CREATE INDEX idx_criteria_revision
  ON acceptance_criterion_revisions(task_revision_id);
CREATE INDEX idx_observations_time
  ON attention_observations(observed_at);
`;

/**
 * 迁移。阶段二必须能就地升级：试用中的仓库里有真实的 Checkpoint 与证据，
 * 「删库重来」会把正在测量的窗口一起删掉。
 *
 * 只允许**追加**：新增表、新增可空列。任何会改写或丢弃既有事实的迁移都不写在这里，
 * 因为那等于让升级动作本身成为一次不可见的数据变更。
 */
const MIGRATIONS = {
  2: [
    "ALTER TABLE attempts ADD COLUMN archived_at TEXT",
    "ALTER TABLE attempts ADD COLUMN archived_reason TEXT",
    "ALTER TABLE sessions ADD COLUMN started_at TEXT",
    "ALTER TABLE checkpoints ADD COLUMN semantic_source_checkpoint_id TEXT",
  ],
};

function migrate(db, from, to) {
  db.exec("BEGIN");
  try {
    for (let v = from + 1; v <= to; v++) {
      for (const sql of MIGRATIONS[v] ?? []) db.exec(sql);
    }
    db.exec(`PRAGMA user_version = ${to}`);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function openDb(repoId, { create = false } = {}) {
  const file = dbPath(repoId);
  if (!create && !fs.existsSync(file)) {
    throw new Error(
      `未找到该仓库的数据库：${file}\n处理：先在仓库中执行 agentboard init`,
    );
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA synchronous = NORMAL");
  const version = db.prepare("PRAGMA user_version").get().user_version;
  if (version === 0) {
    db.exec("BEGIN");
    try {
      db.exec(SCHEMA);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  } else if (version < SCHEMA_VERSION) {
    migrate(db, version, SCHEMA_VERSION);
  } else if (version > SCHEMA_VERSION) {
    throw new Error(
      `数据库 schema 版本为 ${version}，本程序只到 ${SCHEMA_VERSION}。` +
        `处理：升级 agentboard，或删除 ${repoDir(repoId)} 后重新 init（会丢失全部记录）。`,
    );
  }
  return db;
}

function isBusy(e) {
  return /SQLITE_BUSY|database is locked/i.test(String(e?.message ?? e));
}

/**
 * 写事务。busy_timeout 覆盖不到的情况（BEGIN IMMEDIATE 之间的竞争）再退避重试。
 * 事实记录丢失比慢一点严重得多。
 */
export function tx(db, fn, { attempts = 5 } = {}) {
  for (let i = 0; ; i++) {
    try {
      db.exec("BEGIN IMMEDIATE");
    } catch (e) {
      if (isBusy(e) && i < attempts - 1) {
        sleepMs(25 * 2 ** i);
        continue;
      }
      throw e;
    }
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (e) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* 事务可能已被 SQLite 自行回滚 */
      }
      if (isBusy(e) && i < attempts - 1) {
        sleepMs(25 * 2 ** i);
        continue;
      }
      throw e;
    }
  }
}

/** 同步退避。Hook 路径全程同步，不能用 setTimeout。 */
function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
