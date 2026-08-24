# agentboard（阶段一）

按 [`AgentBoard_MVP_产品与技术设计规格_v1.2.2.md`](../AgentBoard_MVP_产品与技术设计规格_v1.2.2.md) 第 6.2 节实现的阶段一。

零依赖：Node ESM + 内置 `node:sqlite`，与仓库里 `local-dash` 的约定一致。要求 **Node ≥ 22**。

## 这个工具承诺什么

> AgentBoard 证明：用户已确认的验证方式，已在记录的源码和执行环境上真实运行，并取得预期结果。

它**不**证明验收标准描述的行为已经成立。一个断言为空的测试登记为 Recipe 后，通过时仍会得到 `passing_current`。

```text
passing_current 表示已批准 Recipe 的最近一次检查，
在当前源码身份和当前 criterion revision 上执行并通过。
它不表示系统独立证明了验收标准已经满足。
```

Verification 可以按记录的 Recipe 重新执行，但**不承诺**不同时间或不同环境中的执行结果相同。阶段一只记录 `os` 与 `architecture`。

威胁模型（规格 7.9）：假设 Agent 会犯错、遗漏或产生不准确陈述，但**不**主动伪造审批、篡改数据库或伪造证据哈希。`approved_by` 只提供审计归属，不是安全控制。

## 安装

```bash
ln -s "$PWD/agentboard/bin/agentboard" ~/.local/bin/agentboard
```

数据默认写在 `~/.local/share/agentboard/repos/<repo_id>/`。`AGENTBOARD_HOME` 可覆盖（测试用）。

## 一轮完整流程

```bash
cd your-repo
agentboard init --install-hooks          # 只安装一个 Provider 的 Stop / SessionEnd

agentboard task create TASK-142 \
  --goal "实现登录 Token 自动刷新" \
  --ac "AC-2=同一用户的多个并发 401 请求只触发一次 Refresh 请求"

# 登记“用什么命令检查这条验收标准”。这是 passing_current 的前提。
agentboard recipe create --criterion AC-2 --artifact junit.json -- npm test -- auth-refresh

agentboard checkpoint                    # facts-only，不调用 LLM
agentboard verify --criterion AC-2       # 执行已登记的 Recipe
agentboard status                        # 只显示需要人处理的事项
agentboard status --all                  # 加上 Task、现场、acceptance、证据
agentboard metrics                       # 两周试用的阶段一指标
agentboard report --output ./out         # 静态页面：index.html + data.json + assets/
```

`report` 只是渲染层：页面上的每个结论都由 `computeAttention` 与 `deriveVerification` 在生成时现算，`data.json` 是那一刻的只读快照（规格 15.4），不是新的业务真源。页面不做实时刷新，重新运行即可。

报告目录若写在工作区内且未被 `.gitignore` 排除，会新增未跟踪文件从而改变源码身份——已通过的验证会变成 `stale_source`，Checkpoint 不再覆盖当前状态。`report` 在这种情况下会警告，处理方式是加进 `.gitignore` 或用 `--output` 写到工作区外。

临时命令必须显式声明，且不参与推导：

```bash
agentboard verify --criterion AC-2 --ad-hoc -- npm test
# → run_kind=ad_hoc，最高只到 ad_hoc_evidence，不能形成 passing_current
```

## 五个规则族

`status` 的每一项都带 `severity`、`why`、`clear_when` 和 `suggested_action`；同一 `(rule_family, subject)` 只输出一项，并按规格 14.2 做跨族抑制。

| 规则族 | 阶段一实现的 reason |
|---|---|
| `checkpoint_problem` | `missing_facts` |
| `verification_problem` | 由 9.4 的选择算法唯一确定：`no_recipe` / `no_evidence` / `failing_current` / `invalid_evidence` / `stale_source` / `stale_spec` |
| `attempt_problem` | `identity_budget_exceeded` / `assignment_conflict` / `unassigned` |
| `repository_problem` | `git_scan_failed` |
| `decision_required` | 阶段二 |

`git_scan_failed` 抑制其余全部（`assignment_conflict` 除外）；`identity_budget_exceeded` 抑制同一 attempt 的下游项（`invalid_evidence` 除外，产物哈希校验不依赖工作区身份）。

## 阶段一没有的东西

阶段一**不存在 Claim 与 Decision Request**——两者都由语义摘要提取，而阶段一不调用 LLM，也不提供手工入口。因此以下内容属于阶段二：

```text
LLM 语义摘要（Checkpoint 阶段 B）
Claim（asserted / retracted、key 绑定、binding_unresolved）
Decision Request / Record 与 decision_required
attempt_problem / orphaned（依赖 semantic.next）
第二个 Provider Adapter、SessionStart / StopFailure / PostToolUse
Commit trailer
```

核心承诺仍由阶段一验收：`verify --ad-hoc -- true` 不能形成 `passing_current`（测试场景 3）。

`report` 在规格里也归阶段二（15.3），但它不参与任何状态推导，因此提前实现不影响"阶段一 Queue 是否可信"的验证。页面上的"验收与验证"一块没有 Claim 列，并显式列出阶段一缺席的内容——空栏不能被读成"没有人声称完成"。

## 实现要点

- **9.4 先选记录、再判结果。** 不用 `any()` 扫描全部历史——那会让第一次的失败或损坏永久压过后来的成功。见 `src/derive.js`。
- **`capture_integrity_status` 与 `current_evidence_integrity` 是两回事。** 前者是创建时写入的列，不可变；后者每次判定重新读产物校验哈希，不落库。规则读的是后者。见 `src/evidence.js`。
- **身份分层。** Source Content Identity 用于 Verification 过期判定，Workspace Context Identity（`workspace_state_hash`）用于 Checkpoint 覆盖关系，`criterion_sha256` 单独比较。见 `src/identity.js`。
- **untracked manifest 只接受 Git 报告的非 ignored 路径**，预算检查发生在内容哈希之前，超限时不生成截断哈希。
- **`index_tree_sha` 由 `git ls-files -s` 摘要得出**，而不是 `git write-tree`——后者会向对象库写入新对象，扫描不应有副作用。

## 试用指标

规格 18.2 给阶段一定了六个指标。`agentboard metrics` 直接算出其中**三个**（Hook 覆盖率、facts 覆盖率、可行动率），为 Ghost Attention 提供生命周期数据但不做最终判定，另外两个（Verification 状态正确率、Queue 信任度）完全依赖人工。输出里如实标注，不为凑满六项而编数字。

**Hook 覆盖率的分母不在 AgentBoard 里。** 如果 Hook 没触发，系统压根不知道有过一次会话——分子分母都来自同一个 Hook，比值会恒等于 1，假设 A 无法证伪。因此分母从 Provider 自己的 transcript 取（`~/.claude/projects/*/*.jsonl`，按行内的 `cwd` 匹配本仓库的 worktree，不猜目录名编码）。

口径：**会话中至少触发过一次 Hook 的比例**。transcript 在会话开始时即存在，因此正在进行的会话会压低该值。

Ghost Attention 只给出生命周期表（按 `attention_key` 对相邻快照做 diff，见规格 14.5）。"谓词已为 false 但项仍显示"的判定仍需规则测试或输入快照重放——`input_state_hash` 只标识输入，不能单独证明。

可行动率的分母是**阶段一 reason 目录**，不是"历史里出现过的 reason"。没观测到的 reason 单独列出，既不算通过也不算失败。

## 测试

```bash
node test/run.js
```

覆盖规格第 18 章的阶段一场景 1、3–13，实施评审暴露的 P0/P1 回归，以及跨族抑制表与观测写入条件，共 24 项。

## 两处曾经的规格盲区（v1.2.1 已回写）

实现阶段一时暴露、现已写入规格正文，验收场景 13 覆盖：

**1. Recipe 声明的产物会让每次执行都失效。** 测试命令通常把 `junit.xml` 之类写进工作区。若该路径未被 `.gitignore` 排除，执行本身就改变了 untracked manifest → `identity_equal_before_after = false` → 证据判为 invalid。规格 9.2 已选择这一保守行为，但 v1.2 没写它与 11.3 第 7 步叠加后的效果。

现在：`recipe create` 用 `git check-ignore` 在登记时检查并警告（规格 13.5）；`verify` 在身份漂移时记录 `identity_drift`，说明是哪些文件、如何处理（规格 11.3 / 11.4）。

**2. 自毁式的 run 其失败原因永远不可见。** 这类 run 记录的 before 身份与当前必然不一致，9.4 第 2 步永远选不中它，结果落到 `no_evidence`——用户看到"尚未执行"，然后反复重跑同一条 verify，正是 18.4 说的"项不可行动"。

现在：不改枚举与"先选后判"语义，只在 `no_evidence` 的 `why` 里带 `last_run_rejected`（被拒 run、原因、漂移明细），并在 `suggested_action.procedure` 给出处理方式（规格 9.4 / 14.3）。
