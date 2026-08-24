import fs from "node:fs";
import { configPath } from "./paths.js";

/**
 * 仓库级配置。
 *
 * 阶段切换放在配置里而不是编译期常量，是因为**试用与阶段二开发同时进行**：
 * 阶段二的新 reason 一旦无条件生效，正在进行的阶段一试用指标就被污染了——
 * 已消除项的存活时长、可行动率的分母都会混进从未验证过的规则。
 *
 * 因此默认仍是阶段一，阶段二能力显式开启；开启后 rule_version 变为 "2"，
 * attention_observations 里可以按 14.5 区分“输入变了”和“规则变了”。
 */

const DEFAULTS = {
  phase: 1,
  /** 阶段二的语义摘要。开启后 checkpoint 会异步调用旁路摘要器（7.5）。 */
  semantic: {
    enabled: false,
    // 旁路摘要器：读 stdin 的 prompt，往 stdout 写 JSON。
    // 用 Claude Code 的 headless 模式，不引入任何依赖，也不需要在这里管密钥。
    command: ["claude", "-p", "--model", "claude-haiku-4-5-20251001"],
    timeout_ms: 120000,
    /** semantic_status = pending 超过它才报 semantic_missing（14.3）。 */
    pending_threshold_ms: 10 * 60 * 1000,
  },
  /** orphaned 是唯一使用时间阈值的 reason，阈值必须显式声明并在 why 中显示。 */
  orphaned: {
    threshold_ms: 7 * 24 * 60 * 60 * 1000,
  },
  identity_budget: {},
};

function deepMerge(base, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return patch ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = v && typeof v === "object" && !Array.isArray(v) ? deepMerge(base[k] ?? {}, v) : v;
  }
  return out;
}

export function loadConfig(repoId) {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(configPath(repoId), "utf8"));
  } catch {
    /* 没有配置文件就用默认值；配置不可读不该让 status 挂掉 */
  }
  return { ...deepMerge(DEFAULTS, raw), _raw: raw };
}

/** 只改动传入的键，其余原样写回——配置文件里可能有本工具还不认识的字段。 */
export function updateConfig(repoId, patch) {
  const cfg = loadConfig(repoId);
  const next = deepMerge(cfg._raw, patch);
  fs.writeFileSync(configPath(repoId), `${JSON.stringify(next, null, 2)}\n`);
  return loadConfig(repoId);
}

export function phaseOf(repoId) {
  const p = Number(loadConfig(repoId).phase);
  return p === 2 ? 2 : 1;
}

/** 规则版本随阶段变化：规则条件与抑制关系不同，观测必须能区分（14.5）。 */
export function ruleVersion(phase) {
  return phase >= 2 ? "2" : "1";
}

/** 语义摘要是否真的要跑：必须同时进入阶段二并显式打开。 */
export function semanticEnabled(repoId) {
  const cfg = loadConfig(repoId);
  return Number(cfg.phase) === 2 && cfg.semantic.enabled === true;
}
