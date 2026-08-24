import { spawnSync } from "node:child_process";
import { newId, nowIso, sha256, canonicalJson } from "./ids.js";
import { tx } from "./db.js";
import { loadConfig } from "./config.js";
import { criteriaOf } from "./tasks.js";

/**
 * 10.3 阶段 B：语义摘要。
 *
 * 7.5 的旁路摘要器：独立进程、独立重试、失败显式可见，不污染主会话上下文，
 * 也不阻塞主 Agent 退出。这里只负责「组装输入 → 调用外部命令 → 校验输出 → 落库」，
 * 模型本身由配置里的 command 决定，可以随时替换或降级。
 *
 * 事实与解释严格分层（4.2）：这个模块**只**写 semantic_json 与 claims，
 * 绝不触碰 facts_json、workspace_state_hash 或任何验证结论。
 */

const SEMANTIC_FIELDS = ["summary", "completed", "current", "next", "blockers", "decisions", "claims"];

/**
 * 10.5 去重键。与 workspace_state_hash 用途严格区分：
 * 前者判断“要不要再调一次模型”，后者判断“这个 Checkpoint 覆盖哪个源码状态”。
 *
 * **与规格的一处有意偏离**：10.5 的公式里含 previous_checkpoint_id。但每生成一个
 * Checkpoint，这个指针就前进一格，哈希必然变化，去重永远不会命中——而 10.5 存在的
 * 理由恰恰是“Stop 可能每轮触发，不能每次无条件调用 LLM”。因此这里只取真正决定
 * 摘要内容的三项：源码状态、最后一条消息、当前验证记录。三者都没变时重新调用模型
 * 只会得到同一份摘要。
 */
export function semanticInputHash({
  workspaceStateHash,
  lastAssistantMessage,
  verificationIds,
  taskRevisionId,
}) {
  return sha256(
    canonicalJson({
      workspace_state_hash: workspaceStateHash ?? null,
      last_assistant_message: lastAssistantMessage ?? null,
      verification_ids: verificationIds ?? [],
      // Task 规格进 prompt（目标与全部验收标准），因此它也决定摘要内容。
      // 漏掉它会让「只改了规格」的那一轮去重到旧规格下生成的摘要。
      task_revision_id: taskRevisionId ?? null,
    }),
  );
}

const OUTPUT_CONTRACT = `你是一个交接摘要器。读下面的事实，输出一个 JSON 对象，不要输出任何别的内容。

字段：
  summary    一句话说明这一轮做了什么
  completed  已完成的事项，字符串数组
  current    正在进行的事项，字符串数组
  next       下一步要做的事项，字符串数组
  blockers   阻塞项，字符串数组
  decisions  需要人工决定的问题，元素为 {"key": "短横线短语", "question": "问题", "options": ["可选项"]}
  claims     对验收标准的陈述，元素为 {"criterion": "AC-2", "status": "completed" 或 "retracted", "text": "陈述内容"}

规则：
- 只写事实支持的内容。没有就给空数组，不要编。
- claims 里的 criterion 必须原样使用下面列出的验收标准 key。
- 你的输出会被机器解析，不要加 markdown 代码块，不要加解释。`;

/** 10.2 的输入：有限上下文 + Git 事实，不依赖完整 transcript。 */
export function buildPrompt({ task, facts, previous, lastAssistantMessage, verificationSummary }) {
  const parts = [OUTPUT_CONTRACT, ""];
  if (task) {
    parts.push(`# 任务\n${task.task_id}（revision ${task.revision_number}）：${task.goal}`);
    parts.push(
      `验收标准：\n${task.criteria.map((c) => `  ${c.criterion_key}: ${c.behavior}`).join("\n") || "  （无）"}`,
    );
  } else {
    parts.push("# 任务\n（这个 worktree 还没有关联 Task，claims 必须为空数组）");
  }
  parts.push(
    `# 当前 Git 事实\n分支 ${facts?.branch ?? "(detached)"}  HEAD ${(facts?.head_sha ?? "").slice(0, 7)}\n` +
      `修改文件 ${(facts?.changed_files ?? []).length} 个，未跟踪 ${facts?.untracked_count ?? 0} 个\n` +
      `${(facts?.changed_files ?? []).slice(0, 40).map((f) => `  ${f}`).join("\n")}`,
  );
  if (verificationSummary?.length) {
    parts.push(`# 当前验证结论\n${verificationSummary.map((v) => `  ${v}`).join("\n")}`);
  }
  if (previous?.summary) {
    parts.push(`# 上一次交接\n${previous.summary}\n下一步曾是：${(previous.next ?? []).join("；") || "（空）"}`);
  }
  if (lastAssistantMessage) {
    parts.push(`# Agent 最后一条消息\n${String(lastAssistantMessage).slice(0, 4000)}`);
  }
  return parts.join("\n\n");
}

/**
 * 模型可能裹一层代码块或前后加话。宽容地取出第一个 JSON 对象，
 * 但**不**猜字段：结构不对就算失败，宁可显示 semantic_failed 也不写半份摘要。
 */
export function parseSemantic(text) {
  const raw = String(text ?? "").trim();
  if (!raw) throw new Error("empty_output");
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1].trim() : raw;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no_json_object");
  let parsed;
  try {
    parsed = JSON.parse(body.slice(start, end + 1));
  } catch (e) {
    throw new Error(`invalid_json: ${e.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not_an_object");
  if (typeof parsed.summary !== "string" || !parsed.summary.trim()) throw new Error("missing_summary");

  const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()) : []);
  const out = {
    summary: parsed.summary.trim(),
    completed: arr(parsed.completed),
    current: arr(parsed.current),
    next: arr(parsed.next),
    blockers: arr(parsed.blockers),
    decisions: Array.isArray(parsed.decisions)
      ? parsed.decisions
          .filter((d) => d && typeof d === "object" && typeof d.key === "string" && d.key.trim())
          .map((d) => ({
            key: d.key.trim(),
            question: String(d.question ?? "").trim() || d.key.trim(),
            options: arr(d.options),
          }))
      : [],
    claims: Array.isArray(parsed.claims)
      ? parsed.claims
          .filter((c) => c && typeof c === "object" && typeof c.criterion === "string" && c.criterion.trim())
          .map((c) => ({
            criterion: c.criterion.trim(),
            status: c.status === "retracted" ? "retracted" : "completed",
            text: String(c.text ?? "").trim(),
          }))
      : [],
  };
  for (const k of Object.keys(out)) if (!SEMANTIC_FIELDS.includes(k)) delete out[k];
  return out;
}

/** 调用外部摘要器。任何失败都返回原因，不抛给调用方（10.4 fail-visible）。 */
export function runSummarizer(repoId, prompt) {
  const cfg = loadConfig(repoId).semantic;
  const command = Array.isArray(cfg.command) ? cfg.command : null;
  if (!command || !command.length) return { ok: false, error: "no_summarizer_command" };
  const r = spawnSync(command[0], command.slice(1), {
    input: prompt,
    encoding: "utf8",
    timeout: Number(cfg.timeout_ms) || 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.error) {
    const code = r.error.code === "ETIMEDOUT" ? "model_timeout" : `spawn_failed: ${r.error.code}`;
    return { ok: false, error: code };
  }
  if (r.status !== 0) {
    const tail = String(r.stderr ?? "").split("\n").slice(-3).join(" ").trim();
    return { ok: false, error: `exit_${r.status}${tail ? `: ${tail}` : ""}` };
  }
  try {
    return { ok: true, semantic: parseSemantic(r.stdout) };
  } catch (e) {
    return { ok: false, error: `unparseable_output: ${e.message}` };
  }
}

/**
 * 8.3 的 key 绑定：raw_criterion_key → criterion_revision_id。
 * 解析失败时保留原始 key 并留下未绑定的 Claim，禁止静默丢弃或写 NULL 丢掉原始值。
 */
function resolveCriterionKey(db, checkpoint, rawKey) {
  // 必须用 Checkpoint 当时绑定的 revision，不能读 latestRevision：
  // 摘要是异步的，期间完全可能执行过 task revise。读最新版会把「基于旧规格作出的
  // 陈述」绑到一条它从没见过的验收标准上。
  const revisionId = checkpoint.task_revision_id;
  if (!revisionId) return null;
  const hit = criteriaOf(db, revisionId).find((c) => c.criterion_key === rawKey);
  return hit ? hit.criterion_revision_id : null;
}

/**
 * 撤回必须指向被撤回的那条 Claim（5.8）。找不到就不写 retracted：
 * 一条无所指的撤回既不能关闭任何东西，又会让下一次 deriveClaim 读到 "retracted"。
 */
function latestAssertedClaim(db, { criterionRevisionId, rawKey }) {
  if (criterionRevisionId) {
    return db
      .prepare(
        `SELECT * FROM claims
          WHERE criterion_revision_id = ? AND claim_type = 'asserted'
          ORDER BY created_at DESC LIMIT 1`,
      )
      .get(criterionRevisionId);
  }
  return db
    .prepare(
      `SELECT * FROM claims
        WHERE raw_criterion_key = ? AND criterion_revision_id IS NULL AND claim_type = 'asserted'
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(rawKey);
}

/** 把一份已校验的 semantic 写进 Checkpoint，并追加 Claim 与 Decision Request。 */
export function applySemantic(db, repoId, checkpoint, semantic) {
  return tx(db, () => {
    const now = nowIso();
    const claims = [];
    for (const c of semantic.claims) {
      const criterionRevisionId = resolveCriterionKey(db, checkpoint, c.criterion);
      const claimId = newId("clm");
      if (c.status === "retracted") {
        const target = latestAssertedClaim(db, {
          criterionRevisionId,
          rawKey: c.criterion,
        });
        if (!target) continue;
        db.prepare(
          `INSERT INTO claims
             (claim_id, checkpoint_id, claim_scope, raw_criterion_key, criterion_revision_id,
              claim_type, supersedes_claim_id, claim_text, created_at)
           VALUES (?, ?, 'criterion', ?, ?, 'retracted', ?, ?, ?)`,
        ).run(
          claimId,
          checkpoint.checkpoint_id,
          c.criterion,
          criterionRevisionId,
          target.claim_id,
          c.text || `撤回 ${c.criterion}`,
          now,
        );
      } else {
        db.prepare(
          `INSERT INTO claims
             (claim_id, checkpoint_id, claim_scope, raw_criterion_key, criterion_revision_id,
              claim_type, supersedes_claim_id, claim_text, created_at)
           VALUES (?, ?, 'criterion', ?, ?, 'asserted', NULL, ?, ?)`,
        ).run(
          claimId,
          checkpoint.checkpoint_id,
          c.criterion,
          criterionRevisionId,
          c.text || `${c.criterion} 已完成`,
          now,
        );
      }
      claims.push({
        claim_scope: "criterion",
        raw_criterion_key: c.criterion,
        criterion_revision_id: criterionRevisionId,
        claim_type: c.status === "retracted" ? "retracted" : "asserted",
      });
    }

    for (const d of semantic.decisions) {
      upsertDecisionRequest(db, repoId, checkpoint, d, now);
    }

    const stored = { ...semantic, claims };
    db.prepare(
      `UPDATE checkpoints
          SET semantic_json = ?, semantic_status = 'succeeded', semantic_error = NULL
        WHERE checkpoint_id = ?`,
    ).run(canonicalJson(stored), checkpoint.checkpoint_id);
    return stored;
  });
}

/**
 * Decision Request 的 context_hash 决定“这是不是同一个决策”。
 * 相同 key + 相同 context 只保留一条 current request；context 变化时开新的一条，
 * 并把旧的用 supersedes_request_id 显式作废——否则旧请求永远满足
 * “没有匹配的 Decision Record”，会永久停在 Queue 里（5.11）。
 */
function upsertDecisionRequest(db, repoId, checkpoint, decision, now) {
  const contextHash = sha256(
    canonicalJson({
      decision_key: decision.key,
      question: decision.question,
      options: decision.options,
      task_revision_id: checkpoint.task_revision_id ?? null,
    }),
  );
  const current = db
    .prepare(
      `SELECT * FROM decision_requests
        WHERE repo_id = ? AND worktree_path = ? AND decision_key = ? AND withdrawn_at IS NULL
          AND request_id NOT IN (SELECT supersedes_request_id FROM decision_requests
                                  WHERE supersedes_request_id IS NOT NULL)
        ORDER BY created_at DESC LIMIT 1`,
    )
    .get(repoId, checkpoint.worktree_path, decision.key);
  if (current && current.context_hash === contextHash) return current.request_id;

  const id = newId("dr");
  db.prepare(
    `INSERT INTO decision_requests
       (request_id, repo_id, worktree_path, decision_key, context_hash, question,
        options_json, checkpoint_id, supersedes_request_id, withdrawn_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).run(
    id,
    repoId,
    checkpoint.worktree_path,
    decision.key,
    contextHash,
    decision.question,
    canonicalJson(decision.options ?? []),
    checkpoint.checkpoint_id,
    current ? current.request_id : null,
    now,
  );
  return id;
}

export function markSemanticFailed(db, checkpointId, error) {
  db.prepare(
    `UPDATE checkpoints
        SET semantic_status = 'failed', semantic_error = ?, semantic_json = NULL
      WHERE checkpoint_id = ?`,
  ).run(String(error).slice(0, 500), checkpointId);
}
