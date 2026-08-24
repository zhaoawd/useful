# AgentBoard MVP 产品与技术设计规格

**面向 Codex、Claude Code 与 Git Worktree 的项目进展恢复、可信验证和人工介入看板**

| 文档项 | 内容 |
|---|---|
| 版本 | v1.2.3（两周试用规格，分阶段实施） |
| 日期 | 2026-08-24 |
| 状态 | 阶段一已实现并在试用中；阶段二已实现，由仓库配置默认关闭 |
| 目标用户 | 长时间使用 AI 编程 Agent 推进 Git 项目的个人开发者或小团队 |
| 核心交付 | 阶段一：`checkpoint`、`verify`、`status` 三个日常主命令，`recipe create` 一个设置命令，一个 Provider Hook，SQLite 数据库。阶段二：语义摘要、Claim、Decision、`report`、第二个 Provider、Commit trailer |
| 相对既往版本的变化 | 见第 0 章 |
| 参考实现 | `agentboard/`（Node ESM + `node:sqlite`，零依赖，要求 Node ≥ 22） |
| 阶段一验收 | 第 18 章场景 1（facts 部分）、3–16 |
| 阶段二验收 | 第 18 章场景 1（semantic 部分）、场景 2，以及阶段门禁、schema 迁移、去重、Decision 生命周期、trailer 关联、Provider 适配 |
| 自动化测试 | 45 项（`node agentboard/test/run.js`） |

# 0. 修订说明

## 0.1 v1.2.2 → v1.2.3

阶段二实现完成后的实现回写。本轮**没有**改变任何产品承诺或判定算法，只把三类事实写回规格：实现中发现的一处公式矛盾、阶段二上线所需的两个新机制、以及 20.8 中已经关闭的缺口。

### 一、10.5 去重公式的矛盾（已修正公式）

原公式含 `previous_checkpoint_id`。该指针在每次生成 Checkpoint 后必然前进一格，因此哈希每轮都变，去重永远不会命中——与 10.5 存在的理由（“Stop 可能每轮触发，不能每次无条件调用 LLM”）直接冲突。公式收敛为真正决定摘要内容的三项。详见 10.5。

### 二、阶段切换必须是显式开关，不是发布动作

原规格默认“阶段一验收通过后进入阶段二”，隐含一次不可回退的切换。但试用与阶段二开发实际是并行的：阶段二的新 reason 一旦无条件进入 Queue，正在测量的「已消除项存活时长」与「可行动率」就混入了从未验证过的规则，而这恰是阶段一要测的东西。因此阶段归属改为仓库配置项，默认 1，`rule_version` 随之变化。详见 6.6。

### 三、schema 需要就地迁移

原实现明确“阶段一不提供迁移”，处理方式是删库重建。进入阶段二时试用仓库里已有真实的 Checkpoint 与证据，删库等于把正在测量的窗口一起删掉。新增只允许追加的迁移机制。详见 8.4。

### 四、20.8 中已关闭的缺口

`Attempt 归档字段与 CLI`、`semantic_missing 的超时阈值`、`多 Provider 与 Commit trailer`、`report 与静态 HTML` 四条已随阶段二实现关闭，在表中标注，不从表里删除——「曾经知道且选择不做」本身是需要保留的记录。

## 0.2 v1.2.1 → v1.2.2

阶段一实现完成后的一轮实施评审，暴露三个会产生或隐藏错误结论的问题。均已修复并补回归测试。

| 编号 | 问题 | 修补 |
|---|---|---|
| A | 声明的产物缺失时仍可得到 `passing_current`。缺失的产物根本不会进 manifest 的 files 列表，逐个校验 files 漏掉它们；而 `capture_integrity_status` 按设计不被规则读取，两头落空 | 9.4 明确 `current_evidence_integrity` 必须校验声明产物齐备，以及进程未启动/被信号终止 |
| B | Verification Attention 的主体只有 criterion revision。同一 Task 关联到两个 worktree 时，两个真实结论共用一条 `attention_key`，其中一个被族内收敛静默丢弃 | 14.2 把主体改为 `(attempt, criterion revision)` |
| C | 并发 Stop Hook 直接遇到 `database is locked`，事实记录丢失 | 8.2 增加 `busy_timeout` 与写事务重试；16.4 要求 Hook 失败留下可持久化诊断 |

同时收紧的判定与口径：

- 9.4：`expected_exit_code` 禁止为负。进程未启动或被信号终止用 `-1` 占位，允许它作为期望值会让这两种失败被判为通过；
- 11.1：Recipe 的 `artifacts` 禁止绝对路径与 `..`，否则可逃出 evidence 目录覆盖仓库数据库；
- 13.5：产物的 ignore 检查与 11.3 的漂移归因都必须相对 Recipe 的 `cwd` 解析，而不是 worktree 根；
- 14.5：`input_state_hash` 必须覆盖 Checkpoint 覆盖关系、criterion revision、当前 Recipe、Verification run 与所选 run 的当前证据完整性。只放 attempt 层字段时，`verify` 前后哈希不变，无法区分"输入变化"与"相同输入产生不同输出"；
- 18.2：可行动率的分母是**阶段一 reason 目录**，未观测到的 reason 单列，不计入通过；Hook 覆盖率的分母需按 `cwd` 前缀归属并包含试用期内已删除的 worktree；
- 场景 5 按实际算法修正（见 18.1）。

三个修复对应的黑盒验收场景 14、15、16 与 P1 约束覆盖对照表一并写入 18.1。按 0.6 收敛原则，没有验收场景的运行规则不得进入阶段一，因此这些场景属于本次修订而非后续版本。

## 0.3 v1.2 → v1.2.1

v1.2.1 不改变阶段划分、规则族或产品承诺。它记录阶段一实现过程中暴露的两处规格盲区，以及两项实现层面的取舍。

两处盲区都不是实现缺陷，而是 v1.2 正文没有写到的组合效应：

| 编号 | 盲区 | 影响 | 修补 |
|---|---|---|---|
| A | Recipe 声明的产物写在工作区内且未被 `.gitignore` 排除时，执行本身就改变了 untracked manifest，`identity_equal_before_after` 恒为 false | 测试命令写产物是常态，等于 `passing_current` 默认拿不到，且用户看不出原因 | 9.2 增加说明；13.5 在登记时检查并警告；11.3 / 11.4 记录 `identity_drift` |
| B | 一次“把自己搞失效”的 run，其记录的 before 身份必然与当前不一致，9.4 第 2 步永远选不中它，结果落到 `no_evidence` | 用户看到“尚未执行”，然后反复重跑同一条 verify，正是 18.4 的“项不可行动” | 9.4 增加说明；14.3 的 `no_evidence` 补 `last_run_rejected` 字段；新增场景 13 |

两项实现取舍（按实际实现记录，与代码保持一致）：

| 编号 | 位置 | 取舍 |
|---|---|---|
| C | 9.2 `index_tree_sha` | 由 `git ls-files -s` 的完整索引条目摘要得出，而不是 `git write-tree`。后者会向对象库写入新对象，扫描类操作不应有副作用 |
| D | 7.4 `canonical_worktree_path` | 不做大小写归一化。`realpath` 已按磁盘真实名称解析，不同写法的输入本就收敛到同一字符串；再转小写只会让显示路径与磁盘实际名称不一致 |

## 0.4 v1.1 → v1.2

v1.2 修复 v1.1 中的实施阻断问题。核心是两条：**阶段一不存在 Claim 与 Decision，因此依赖它们的能力全部移入阶段二**；**Verification 的派生必须先选出当前有效记录，再判断结果**。

| 编号 | 问题 | 修复 | 影响章节 |
|---|---|---|---|
| 1 | 阶段一无法产生 Claim，却要求验收 Claim 行为 | Claim、Decision Request、`binding_unresolved`、场景 2 全部移入阶段二；Verification Attention 改为 criterion 驱动 | 6.2、6.3、14.3、18.1 |
| 2 | 派生伪代码用 `any()` 扫描全部历史，历史失败会永久压住后来的成功 | 改为“先选当前有效记录，再判断结果”的顺序算法 | 9.4、21.5 |
| 3 | “当前 Recipe Revision”未定义 | 定义为同一 criterion revision 下 `revision_number` 最大者，并约束 supersedes 链 | 8.3、9.4 |
| 4 | `integrity_status` 同时被当作持久字段和动态结论 | 拆为 `capture_integrity_status`（不可变）与 `current_evidence_integrity`（每次校验派生，不落库） | 8.3、9.4 |
| 5 | 身份不可用时没有对应的 Verification 状态 | 增加 `evaluation_availability` 维度，并定义跨族抑制 | 9.6、14.2 |
| 6 | `stale_spec` 的历史查询范围未定义 | 定义 `logical_criterion_id = task_id + criterion_key`，区分当前与历史 revision | 9.4 |
| 7 | Verification Attention 激活与清除条件不一致 | 统一为 criterion 驱动，Claim 在阶段二只影响 severity 与文案 | 14.3 |
| 8 | `binding_unresolved` 只看最新 Checkpoint，等于缺席自动撤回 | 改为检查所有未被 supersede/retract 的 unresolved Claim（阶段二） | 14.3 |
| 9 | Decision Request 缺少失效事实 | 整体移入阶段二，并补 `supersedes_request_id` / `withdrawn_at` | 8.3、14.3 |
| 10 | `orphaned` 依赖阶段二才有的 `next` | 移入阶段二 | 14.3 |
| 11 | 五个规则族只解决族内重复 | 增加跨族抑制表 | 14.2 |
| 12 | 阶段一无法达到当前两周指标 | 指标按阶段拆分 | 18.2 |
| 13 | Hook 范围前后不一致 | 区分“阶段一实际启用事件”与“阶段二候选事件” | 13.1、16 |
| 14 | 保留“可复算”“workspace fingerprint”“generation 状态”等废弃术语 | 全文清理 | 1、5.7、7.5 |
| 15 | 主命令数量表述不一致 | 统一为“三个日常主命令 + 一个设置命令” | 头表、1、3.3 |
| 16 | Attention 观测的测量表述不准确 | 改为按 `attention_key` 对相邻快照做 diff | 14.5、18.2.B |
| 17 | Schema 与 Evidence 若干名称未统一 | 统一命名 | 8.3、11.4、15.4 |
| 18 | 每个 reason 的可行动字段不完整 | 14.3 为每个 reason 补 severity、why 字段、suggested_action、所属阶段 | 14.3 |

阶段一因此不再包含 Claim。**核心承诺仍由阶段一验收**：场景 3 中 `verify --ad-hoc -- true` 不能形成 `passing_current`，已经足以证伪“自报即通过”。Claim 相关的场景 2 在阶段二补齐。

## 0.5 v1.0 → v1.1

v1.1 不改变产品判断和核心闭环，只修补 v1.0 中会影响 `verified` 可信度与 Attention 可用性的定义缺口，并把原一周实施拆成两个阶段。

| 编号 | 变化 | 影响章节 |
|---|---|---|
| 1 | 增加显式威胁模型，界定 MVP 防御与不防御的行为 | 7.9 |
| 2 | Verification 产品承诺降级为可证明的表述，引入 Verification Recipe | 7.6、11 |
| 3 | Claim 增加 asserted/retracted 与 criterion key 绑定失败的显式表示 | 8.3、10.3 |
| 4 | Attention 收敛为五个规则族，同一 subject 每族只输出一项 | 14 |
| 5 | 源码身份分层，增加身份计算预算与失败可见 | 9 |
| 6 | Checkpoint 拆分 facts / semantic 状态，并绑定 task_revision | 8.3、10 |
| 7 | 两个 fingerprint 改名为 `workspace_state_hash` / `semantic_input_hash` | 9.3、10.5 |
| 8 | 实施拆为阶段一（核心闭环）与阶段二（自动化与展示） | 6、19 |
| 9 | 增加验收场景 9，修订场景 1 / 2 / 3 / 7 | 18.1 |
| 10 | 增加已知缺口清单，明确不进入阶段一的内容 | 20.8 |

## 0.6 收敛原则

v1.1 起适用，v1.2 继续沿用：

> **每项进入阶段一的 Schema 或运行规则，必须对应一个明确的行为验收场景。优先复用第 18 章现有场景；无法复用时必须先增加验收场景。没有场景的内容进入已知缺口清单。**

本次修订顺序为：先固定文字与定义，再固定行为验收，最后固定最小 Schema 与规则族。目的是避免 Schema 先于产品承诺固化。

[[PAGEBREAK]]

# 目录

0. 修订说明（v1.2.2 → v1.2.3 起，逐版倒序）  
1. 执行摘要  
2. 背景与问题定义  
3. 产品目标与非目标  
4. 核心设计原则  
5. 核心概念与事实边界  
6. MVP 范围与阶段划分  
7. 关键设计决策（含 7.9 威胁模型）  
8. 数据模型  
9. 源码身份、验证判定与身份预算  
10. Checkpoint 设计  
11. Verification 设计与 Recipe  
12. Attempt、Worktree、Session 与 Commit 关联  
13. CLI 规格  
14. Attention Queue 规则（五个规则族与跨族抑制）  
15. `status` 与静态报告  
16. Hook 与 Git 扫描接入  
17. 端到端工作流  
18. 行为验收与两周试用标准  
19. 实施计划  
20. 风险、约束、已知缺口与后续决策  
21. 附录：数据结构示例  
22. 参考资料

# 1. 执行摘要

长时间由 Codex、Claude Code 等 Agent 推进项目后，开发者面临的主要问题并不是“看不到 Git 分支图”，而是无法在重新进入项目时快速回答以下问题：

- Agent 已经做了什么，当前做到哪里；
- 哪些“完成”只是 Agent 自报，哪些已有可按记录重新执行的证据；
- 哪些证据因代码或验收标准变化而失效；
- 哪些工作停了但没有留下下一步；
- 当前最值得人工介入、验证、决策或继续推进的事项是什么。

AgentBoard 的 MVP 不做完整项目管理平台，也不做漂亮的 Git DAG。它只建立一个最小闭环：

```text
Git 事实
  + 结构化 Checkpoint
  + 可重新执行的 Verification
  + 派生 Attention Queue
  = 可恢复、可判断、可行动的项目状态
```

阶段一的三个日常主命令为：

```bash
agentboard checkpoint
agentboard verify --criterion AC-2
agentboard status
```

外加一个设置命令，在首次为某条验收标准定义检查方式时执行：

```bash
agentboard recipe create --criterion AC-2 -- <验证命令>
```

`verify` 执行的是用户预先登记的 Verification Recipe，而不是调用时临时传入的命令。

阶段二的语义摘要、Claim、Decision 与 `report` 已经实现，但由仓库配置默认关闭：阶段二规则的**生效**要等阶段一的 Attention Queue 在真实使用中被证明可信。见 6.6 与第 19 章。

核心原则是：

> **Persist causes, derive conclusions：只保存意图与事实，不保存可由事实计算出来的状态结论。**

因此，以下状态一律不作为数据库真源落库：

- acceptance 当前状态；
- `verified_current` / `verified_stale`；
- attempt 当前活跃状态；
- Attention 项的 `open` / `closed`；
- “任务完成百分比”。

它们由当前任务规格、Git 状态、Checkpoint、Claim、Verification、Decision 等事实每次重新计算。

# 2. 背景与问题定义

## 2.1 使用场景

典型场景如下：

1. 一个项目同时存在主工作区和多个 worktree；
2. Codex、Claude Code 或人工在不同 worktree 中并行推进；
3. Agent 会连续运行数小时，期间修改大量文件、执行命令并产生若干提交；
4. 开发者切换到其他任务或隔天回来；
5. Git 可以显示提交和文件变化，但无法直接解释每个变化的业务语义、可信程度和下一步；
6. 开发者不得不重新打开长对话、翻提交、运行测试，才能恢复上下文。

## 2.2 根因

问题来自三类信息之间没有建立可靠联系：

| 信息类型 | 能回答的问题 | 原始来源的缺陷 |
|---|---|---|
| Git 事实 | 改了什么、提交在哪里、分支前进多少 | 不知道为什么改、下一步是什么 |
| Agent 语义 | 声称做了什么、当前意图、阻塞点 | 可能不准确，且会话结束后难恢复 |
| 验证证据 | 测试是否真实运行、针对哪份代码 | 通常只留在终端输出或对话文本里 |

一个普通 Git 看板只能强化第一类信息，无法解决第二、第三类信息缺失。因此本产品的重心必须放在：

1. 强制形成结构化交接；
2. 将 Agent Claim 与确定性 Verification 分开；
3. 自动生成只包含“需要人处理的事项”的 Attention Queue。

## 2.3 产品判断

AgentBoard 不是 Jira、GitKraken 或 Agent 日志查看器的替代品。它是一个本地优先的“项目恢复与可信执行控制层”。

用户打开它时，不应该先看到所有任务，而应该先看到：

```text
谁停了但没留下下一步？
哪些完成只是自报？
哪些验证已过期？
哪些决策正在阻塞后续？
哪些 worktree 已经成为无人维护的现场？
```

# 3. 产品目标与非目标

## 3.1 MVP 目标

MVP 必须让用户在重新进入项目后，能够在较短时间内完成三件事：

1. **恢复上下文**：知道每个活跃 worktree 最近完成了什么、当前状态和下一步；
2. **判断可信度**：区分 Agent Claim、当前有效验证、过期验证和无效证据；
3. **安排后续工作**：从 Attention Queue 直接得出需要执行的命令或人工决策。

## 3.2 非目标

两周试用版本明确不做：

- React Flow 分支 DAG；
- 实时 WebSocket 日志；
- 常驻 Fastify 服务；
- Tauri 或 Electron 桌面壳；
- 远程多人协作与权限；
- 自动任务调度和 Agent 编排；
- 自动合并或自动删除 worktree；
- 复杂依赖网络与甘特图；
- 用提交数、代码行数、Token 或工作时长计算进度；
- 让 LLM 判断 Git 是否合并、测试是否真实通过等确定性事实。

## 3.3 成功定义

成功不是“把命令实现出来”，而是两周后用户仍愿意先看 Attention Queue，并且无需反复打开 Agent 对话就能恢复和安排工作。

两个阶段的成功判据不同，见 18.2。

# 4. 核心设计原则

## 4.1 存原因，不存结论

数据库保存：

- Task Spec Revision；
- Acceptance Criterion Revision；
- Git Observation；
- Checkpoint；
- Claim；
- Verification Record；
- Decision Request / Decision Record；
- Session 观测；
- Worktree 与 Commit 关联事实。

数据库不保存：

- acceptance 的当前状态；
- Attention 的 open/closed；
- verified/stale 的最终枚举；
- attempt 的“进行中/已完成”真值；
- 任务百分比。

所有结论均通过规则函数重新计算：

```text
Derived State = f(Current Intent, Current Git Facts, Evidence, Claims, Decisions)
```

## 4.2 程序负责事实，LLM 负责解释

程序负责：

- HEAD、分支、ahead/behind；
- worktree 是否存在、脏状态、文件集合；
- 命令、退出码、产物、哈希；
- Commit trailer；
- 当前源码身份是否与证据一致。

LLM 负责：

- 将修改总结成业务语义；
- 提取 completed/current/next/blockers/decisions；
- 将多个事实组合为人可读说明。

LLM 不能把 acceptance 直接改成 `passing_current`，也不能登记 Verification Recipe。

## 4.3 Fail-visible

任何关键流程失败都必须显式显示：

- Checkpoint 摘要生成失败；
- Verification 证据不完整；
- 当前 worktree 无法关联 Task；
- Git 扫描失败；
- 证据文件丢失或哈希不一致。

系统不得用空白、默认值或静默降级制造“看起来一切正常”的错觉。

## 4.4 Attention first

默认视图不是完整任务列表，而是当前需要人的事项。每个 Attention 必须包含：

- 为什么出现；
- 依据的事实；
- 怎样消除；
- 推荐动作或命令。

## 4.5 本地优先、可检查、可恢复

- 项目运行数据保存在本地 SQLite；
- Verification 产物和 manifest 保存在本地可读目录；
- Commit trailer 为已提交历史提供持久身份锚点；
- 静态 HTML 不依赖常驻服务；
- 任何派生表都允许删除和重建。

## 4.6 第一版优先简单可用

先验证产品行为，再决定是否引入任务 YAML、分支图、服务端或完整事件溯源。

# 5. 核心概念与事实边界

## 5.1 Repository

一个 Git common directory 对应一个 Repository。所有 linked worktree 共用同一个 `repo_id`。

建议：

```text
repo_id = sha256(realpath(git_common_dir))
```

## 5.2 Task

Task 表示用户意图，例如“实现 Token 自动刷新”。Task 本身是稳定逻辑实体，但其目标和验收条件可以通过不可变 Revision 演进。

## 5.3 Task Spec Revision

Task 规格的不可变版本，包含：

- goal；
- context；
- scope；
- acceptance criteria；
- dependencies；
- base branch；
- constraints。

更新规格时新增 Revision，不覆盖旧版本。

## 5.4 Acceptance Criterion Revision

验收标准必须描述可观察行为，而不是笼统功能。

不推荐：

```text
支持 Token 刷新
```

推荐：

```text
当 Access Token 过期且 Refresh Token 有效时，原请求只重试一次并返回成功结果。
```

每个 criterion revision 有稳定哈希，Verification 必须绑定具体 revision。

## 5.5 Attempt

MVP 中，Attempt 表示一个 worktree 路径上的连续执行现场。

唯一键采用：

```text
(repo_id, canonical_worktree_path)
```

不提供 `attach` 命令。系统从当前路径、分支、Commit trailer 和 Task 创建行为自动建立关联。

MVP 约束：同一路径在两周试用期内不应复用于另一个完全不同的 Task。路径复用、移动和跨机器迁移属于明确记录的 v1 限制，见第 20 章。

## 5.6 Agent Session

Codex 或 Claude Code 的一次会话观测，包含 provider、session id、cwd、起止事件和最后活动时间。Session 不是 Attempt 的身份；多个 Session 可以先后或并行作用于同一个 Attempt。

## 5.7 Checkpoint

Checkpoint 是某个 `workspace_state_hash` 上的一次交接记录，分为：

- 确定性 facts（程序采集，阶段一）；
- LLM 生成的 semantic summary（阶段二）；
- 两者各自独立的状态：`facts_status` 与 `semantic_status`。

阶段一的 Checkpoint 是 facts-only：`semantic_status = not_requested`。

## 5.8 Claim（阶段二）

Claim 是 Agent 或用户关于验收项的陈述，例如“AC-2 已完成”。Claim 只表示陈述存在，不代表真实通过。

Claim 由 Checkpoint 的语义摘要提取，因此**阶段一不存在 Claim**：阶段一的 Checkpoint 是 facts-only，也不提供 `--claim` 之类的手工入口。所有依赖 Claim 的规则、场景和测试都属于阶段二。

Claim 是追加事实，有两种类型：

```text
asserted    陈述某验收项已完成
retracted   撤回此前的陈述
```

撤回通过新增一条 `claim_type = retracted` 且带 `supersedes_claim_id` 的记录表达，不修改或删除原 Claim。系统**不**采用“最新 Checkpoint 没有提到该 Claim，因此自动撤回”的推导：LLM 遗漏字段时会错误关闭 Attention。

## 5.9 Verification Recipe Revision

Recipe 是用户登记的、criterion 与验证命令之间的不可变映射。它固定“用什么命令检查这条验收标准”，是 `passing_current` 的前提。

Recipe 只固定 criterion → command 的映射，**不能证明该命令充分覆盖 criterion**。见 7.6 与 7.9。

## 5.10 Verification Record

Verification 是通过受控命令执行形成的证据封装，绑定：

- 验收标准版本；
- 使用的 Recipe Revision；
- 源码身份；
- 命令、cwd、os 与 architecture；
- 退出码；
- 日志和产物哈希。

## 5.11 Decision Request / Decision Record（阶段二）

Decision Request 表示 Agent 需要人工选择。Decision Record 表示用户已经对相同决策上下文作出明确决定。

与 Claim 同理，Decision Request 由语义摘要提取，**阶段一不存在**。

Decision Request 还需要显式的失效事实：`supersedes_request_id` 与 `withdrawn_at`。没有它们，新 context 出现后旧请求仍然满足“没有匹配的 Decision Record”，会永久停留在 Queue 中。这两个字段与 `decision_required` 规则一并进入阶段二。

## 5.12 Attention

Attention 不是持久状态实体，而是当前事实上的规则计算结果。系统可以保存规则运行观测用于诊断，但不能保存可手工关闭的 `open/closed` 真值。

## 5.13 事实来源映射

| 事实 | 权威来源 |
|---|---|
| 当前 HEAD、分支、dirty、文件变化 | Git CLI |
| Task 目标与验收标准 | SQLite 中最新 Task Spec Revision |
| Agent 已完成/下一步/阻塞陈述 | Checkpoint semantic / Claim |
| 某 criterion 用什么命令检查 | 用户登记的 Verification Recipe Revision |
| 测试或检查是否真实运行 | Verification Record |
| 证据是否仍对应当前代码 | 当前 Source Content Identity 与 Verification 记录的 Source Content Identity 比较 |
| 已提交 Commit 的 Task/Session 关联 | Commit trailer |
| 当前需要人工关注什么 | Attention 规则实时推导 |

# 6. MVP 范围与阶段划分

## 6.1 为什么分阶段

v1.0 把 Hook、LLM 摘要、双 Provider、Trailer 和静态 HTML 放在同一周内完成。这会让核心闭环的验证被推迟，并且使试用结果无法归因。

产品实际依赖四条假设：

```text
假设 A：Agent 停止时能自动留下可用的事实记录
假设 B：Verification 与 Attention 规则值得信任
假设 C：语义摘要能替代回看长对话
假设 D：静态报告比 CLI 更有价值
```

A 是 C 的前提：如果停止时根本没有触发交接，就无法判断摘要内容有没有用。B 是整个产品承诺的基础。

| 假设 | 验证阶段 |
|---|---|
| A：停止时自动留下事实记录 | 阶段一 |
| B：Verification 与 Attention 可信 | 阶段一 |
| C：语义摘要替代回看对话 | 阶段二 |
| D：静态报告的价值 | 后续阶段 |

阶段一保留一个 Provider Hook 但不接 LLM。理由是：纯手动 `agentboard checkpoint` 无法验证假设 A——真实使用中没人会记得手动执行，两周后得到的“用户不用这个产品”无法区分是产品无效还是没有触发。facts-only Checkpoint 已经能回答“改了什么、在哪个分支、有没有新提交”。

## 6.2 阶段一范围

阶段一**没有 Claim，也没有 Decision Request**。两者都由语义摘要提取，而阶段一不调用 LLM，也不提供 `--claim` 之类的手工入口。因此所有依赖它们的规则、场景和测试都不在阶段一。

```text
1 个 Provider 的 Stop / SessionEnd Hook（只触发与落 facts，不调用 LLM）
facts-only Checkpoint
task create / revise / assign
recipe create
verify（执行已登记的 Recipe）
status
Attention：verification_problem、attempt_problem、checkpoint_problem/missing_facts、
          repository_problem，以及跨族抑制
Attention 变更观测
源码身份分层、身份计算预算与 evaluation_availability
真实 Git 仓库集成测试
```

必做能力：

1. 初始化仓库级数据库；
2. 创建和修订 Task 规格与行为验收标准；
3. 扫描所有 worktree 和 Git 状态；
4. 登记 Verification Recipe，并确定“当前 Recipe Revision”；
5. 从 Hook 或命令生成 facts-only Checkpoint；
6. 通过 `agentboard verify` 执行已登记 Recipe 并生成 evidence envelope；
7. 按 9.4 的选择算法派生 acceptance 视图；
8. 派生 Attention Queue，并按 14.2 执行跨族抑制；
9. 输出终端 `status`；
10. 对身份计算超限、Git 扫描失败、动态证据校验失败和未关联 Task 显式报错。

## 6.3 阶段二范围

```text
LLM 语义摘要（Checkpoint 阶段 B）
Claim：asserted / retracted、criterion key 绑定与 binding_unresolved
Decision Request / Record，含 supersedes_request_id 与 withdrawn_at
verification_problem / no_recipe 的 Claim 驱动 severity 提升
attempt_problem / orphaned（依赖语义层的 next）
report 与静态 HTML
第二个 Provider Adapter
Commit trailer 注入与解析
```

阶段二的**实现**不必等待阶段一试用结束，但阶段二规则的**生效**必须等待。两者由 6.7 的阶段开关分开。

## 6.4 阶段一仍然验收核心承诺

Claim 移入阶段二后，场景 2（“Agent 自报不会变成通过”）也随之移入阶段二。核心承诺并未因此失去阶段一验收：

```text
场景 3 中 agentboard verify --criterion AC-2 --ad-hoc -- true
只产生 ad_hoc_evidence，不能形成 passing_current
```

这已经足以证伪“任意成功命令即通过”。阶段二补上 Claim 侧的文案与场景。

## 6.5 明确不进入阶段一

见 20.8 已知缺口清单。

## 6.6 阶段开关

阶段归属是仓库配置项，不是版本发布：

```json
{ "phase": 1, "semantic": { "enabled": false } }
```

默认 `phase = 1`。此时阶段二的全部 reason 不参与计算，`semantic_status` 固定 `not_requested`，Commit trailer 不参与关联推导，Queue 与试用基线完全一致。

```bash
agentboard phase --set 2 --semantic on
```

切换后 `rule_version` 变为 `2`。这不是装饰：14.5 要求能区分“输入变了”和“规则变了”，跨越阶段切换的 `attention_observations` 若共用一个 `rule_version`，生命周期与可行动率就无法解释。`metrics` 在窗口内检测到多个 `rule_version` 时必须给出警告。

`phase` 同时进入 `input_state_hash`：同一份事实在两个阶段下输出不同，不计入输入就会表现为“相同输入产生了不同输出”。

阶段开关可以双向切换。降回阶段一时 Hook 事件集合也随之收缩，已经写入的 Claim、Decision 与语义摘要不删除——它们是已经发生的事实，只是不再参与规则计算。

## 6.7 辅助命令

```bash
agentboard init
agentboard task create
agentboard task revise
agentboard task assign
agentboard recipe create
agentboard doctor
agentboard phase            # 阶段开关（6.6）
agentboard decide           # 阶段二
agentboard summarize        # 阶段二：旁路摘要器的执行入口
agentboard attempt archive  # 阶段二：orphaned 的显式归档
```

它们不是日常观察闭环的核心，但用于创建意图、登记验证方式、纠正关联、记录决策和排查环境。

# 7. 关键设计决策

## 7.1 Acceptance 状态不落库

### 决策

不建立 `acceptance.status` 字段，不保存 `claimed_done`、`verified_current` 或 `verified_stale` 作为业务真源。

### 依据

代码、工作区、验收标准和证据都可能变化。只要保存一个状态字段，就必须在所有变化路径上同步更新；任何遗漏都会形成第二真源。

### 推导模型

Acceptance 视图拆成三个正交维度：

```text
claim dimension
verification dimension
delivery dimension
```

示例：

```yaml
claim: present
verification: stale_source
delivery: unmerged
```

人可读结果为：

```text
Agent 声称已完成，但验证证据已因源码变化而过期，且尚未合并。
```

### Verification 维度

```text
none
passing_current
failing_current
stale_source
stale_spec
invalid_evidence
```

## 7.2 Task 规格 v1 全部进入 SQLite

### 决策

不创建 `.agentboard/tasks/*.yaml`。

### 依据

- 第一版尚未确认哪些字段值得永久进入 Git；
- 多 worktree 修改同一任务文件会形成与 `progress.md` 相同的冲突；
- YAML 一旦公开，兼容和迁移成本会提前固化；
- 先使用两周，再决定是否导出稳定的只读规格。

### 约束

Task Spec 使用不可变 Revision，禁止覆盖旧规格。

## 7.3 去掉 `attach`

### 决策

不要求用户执行 `agentboard attach TASK-142`。

### 依据

关联维护属于系统可自动发现的工作，人工 `attach` 易忘、易错，并会增加额外工作流。

### 自动关联顺序

`assignment_source` 由高到低：

```text
explicit                 用户通过 agentboard task assign 显式指定
commit_trailer           当前 HEAD 的 Agent-Task trailer（阶段二）
task_creation_context    task create 时所在的 worktree
exact_branch_task_id     分支名中精确匹配的 Task ID
exact_directory_task_id  worktree 目录名中精确匹配的 Task ID
```

约束：

- 分支名与目录名只有在 Task ID **精确匹配**时才能自动关联，不做模糊匹配；
- 多项匹配或无匹配时保持 `UNASSIGNED`，进入 `attempt_problem / unassigned`；
- 已有关联与更高优先级来源冲突时，不静默覆盖，输出 `attempt_problem / assignment_conflict`；
- 系统不能静默猜错。

### 显式纠正路径

v1.0 把“当前 worktree 已有 Task 关联”作为最高优先级，且删除了 `attach`，导致第一次关联错误后无法纠正。v1.1 增加：

```bash
agentboard task assign TASK-142
agentboard task assign TASK-142 --worktree <path> --reason correction
```

该命令用于首次显式分配和纠正自动关联，**不要求用户在每次开始工作时执行**，因此不会恢复 `attach` 的日常负担。

纠正当前 Attempt 的关联不修改历史 Checkpoint：Checkpoint 已经绑定具体的 `task_id` 与 `task_revision_id`。

## 7.4 Worktree 路径作为 Attempt 唯一键

### 决策

v1 使用 `(repo_id, canonical_worktree_path)` 唯一标识 Attempt。

### 依据

- 路径是所有 Agent 和 Git 都能直接观察的共同锚点；
- 不需要额外启动器或映射命令；
- Session 重启、模型切换或数据库重建后仍可重新发现现场；
- 对两周本地试用足够简单。

### 规范化

```text
canonical_worktree_path = realpath(path) + 去除尾部斜杠
```

**不做大小写归一化。**`realpath` 已按磁盘上的真实名称解析路径，因此在 macOS / Windows 这类大小写不敏感的文件系统上，不同写法的输入本来就会收敛到同一个字符串。再额外转小写只会让显示出来的路径与用户磁盘上的实际名称不一致，而不会提升匹配可靠性。

### 已知限制

路径移动或复用可能改变身份语义。v1 将其作为受控使用约束和 Attention 风险，不提前引入独立 Attempt ID。

## 7.5 Checkpoint facts 由程序采集，semantic 由旁路摘要器生成

### 决策

```text
Checkpoint facts 由程序采集，不经过任何模型。
阶段二的 semantic summary 由独立旁路摘要器生成。
```

Stop/SessionEnd Hook 只负责触发独立 `agentboard checkpoint`。阶段一到 facts 采集为止；阶段二再由独立廉价模型读取有限上下文和 Git 事实生成语义交接。

### 依据

- 不依赖主 Agent 主动写文件；
- 主 Agent 被中断、超预算时仍可尝试恢复；
- 不污染主会话上下文；
- 摘要模型可以独立重试、替换和降级；
- 失败可以显式显示。

## 7.6 Verified 必须绑定已批准的 Recipe 与确定性证据

### 问题

v1.0 允许：

```bash
agentboard verify --criterion AC-2 -- true
```

该命令退出码为 0，证据完整，源码没有变化，按 v1.0 规则 AC-2 会成为 `passing_current`。但它只证明 `true` 执行成功。

v1.0 的判定把三个不同结论合并成了一个：

```text
1. 证据文件完整                    程序可判定
2. 命令在指定源码上执行成功        程序可判定
3. 命令能够覆盖对应验收标准        程序无法判定，需要预先建立可信关联
```

### 决策

只有满足以下全部条件的结果，才有资格形成 `passing_current`：

```text
存在用户登记的 Verification Recipe Revision
执行的命令来自当前 Recipe Revision，而不是调用时临时传入
在当前源码身份与当前 criterion revision 上执行
退出码符合 Recipe 声明的 expected_exit_code
evidence envelope 在本次判定时重新校验仍然完整且哈希一致
```

最后一条是**动态校验**，不是读取创建时写下的字段。见 8.3 的 `capture_integrity_status` 与 9.4 的 `current_evidence_integrity`。

### 当前 Recipe Revision

```text
current_recipe(criterion_revision) =
  该 criterion_revision_id 下 revision_number 最大的 Recipe Revision
```

创建新 Revision 时：

```text
supersedes_recipe_id 必须指向此前的 current_recipe
且必须属于同一 criterion_revision_id
```

因此 supersedes 链是线性的，不允许两个 Revision 同时 supersede 同一个 Revision。

新 Recipe 创建后，旧 Recipe 的成功记录**不再参与当前判定**：结果回到 `none`，Attention 使用 `no_evidence`。不引入 `stale_recipe` 枚举——用户要做的动作与从未验证过时完全相同。

Agent 对话中的“测试 18/18 通过”只能产生 Claim。通过 `verify -- <command>` 临时传入的命令只产生 `run_kind = ad_hoc` 的证据记录，可供人查看，但不参与 acceptance 推导。

Recipe 把“命令覆盖验收标准”这个判断变成一次显式的、可归属到人的登记事实。它**不**证明命令充分：一个断言为空的测试登记为 Recipe 后，通过时仍会得到 `passing_current`。

### 产品承诺

> AgentBoard 证明：用户已确认的验证方式，已在记录的源码和执行环境上真实运行，并取得预期结果。

它不证明验收标准描述的行为已经成立。

### `passing_current` 的精确定义

内部枚举保持不变，不引入更长的名称：

```text
none
passing_current
failing_current
stale_source
stale_spec
invalid_evidence
```

`passing_current` 的定义必须同时出现在 `--help`、JSON 输出文档和报告说明位置：

```text
passing_current 表示已批准 Recipe 的最近一次检查，
在当前源码身份和当前 criterion revision 上执行并通过。
它不表示系统独立证明了验收标准已经满足。
```

用户可见文案不使用 `verified` 一词，改为描述事实：

```text
AC-2  已批准的检查在当前源码上通过（verify_0182）
```

### 可按记录重新执行，不保证结果相同

相同源码和相同命令仍可能因依赖目录、环境变量、运行时版本、操作系统、CPU 架构、外部服务或时间而产生不同结果。

因此本文档不使用“可复算”，统一使用：

> Verification 可以按记录的 Recipe 重新执行。系统不承诺不同时间或不同环境中的执行结果相同。

阶段一只在 Evidence Envelope 中记录 `os` 与 `architecture`。运行时版本、依赖锁定状态和环境配置指纹进入 20.8 已知缺口清单。

## 7.7 Attention 只由谓词计算

### 决策

不提供通用“关闭 Attention”按钮。用户通过真正解决问题的动作使谓词变为 false。

### 示例

```text
checkpoint_problem / missing_facts
  clear_when: 生成覆盖当前 workspace_state_hash 的 Checkpoint
```

## 7.8 验收以真实行为为主

### 决策

MVP 以两周真实使用行为验收，不以代码覆盖率或单元测试数量代替产品有效性。

Attention 中真实阻塞可以长期存在；产品失效的信号是“问题已解决但项不消失”“项不可行动”“用户开始默认忽略”。

## 7.9 威胁模型

### 决策

MVP 显式声明防御边界：

> **MVP 假设 Agent 会犯错、遗漏或产生不准确陈述，但不主动伪造审批、篡改数据库或重新计算伪造的证据哈希。**

### 依据

Agent 与用户通常共享同一个本地账户、CLI 和 SQLite 写权限。`approved_by` 只提供审计归属，不能单独保证审批来自人类；Agent 仍然可以调用登记命令或直接写数据库。

要抵抗主动篡改，必须引入 Agent 无权访问的审批边界，例如独立进程、系统密钥链、受保护 UI 或外部签名服务。这不适合当前 MVP。

### 后果

在这个威胁模型下：

- Recipe 的创建行为本身即表示用户批准，**不需要**独立的 proposal / approval / withdrawal 事实表；
- 证据哈希用于发现意外损坏和源码漂移，不用于对抗主动伪造；
- `approved_by` 记录归属，用于事后追查，不作为安全控制；
- Claim 与 Checkpoint 的语义内容按“可能不准确”处理，但不按“可能恶意构造”处理。

任何依赖“Agent 不会主动伪造”的设计，实现中必须引用本节，便于后续收紧防御时快速定位。

# 8. 数据模型

## 8.1 存储位置

建议数据库路径：

```text
~/.local/share/agentboard/repos/<repo_id>/board.sqlite
```

macOS 可映射到：

```text
~/Library/Application Support/agentboard/repos/<repo_id>/board.sqlite
```

每个 Repository 只有一个数据库，所有 worktree 共享。

## 8.2 SQLite 设置

```sql
PRAGMA busy_timeout = 10000;
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
```

`busy_timeout` 是必需的，不是调优项：多个 Agent 同时停止是核心场景，Stop Hook 会并发写同一个数据库。没有它并发写直接抛 `SQLITE_BUSY`，而 Hook 按 16.4 不能让 Agent 退出失败，异常被吞掉后事实记录就静默丢失了。

写入还必须走带退避重试的 `BEGIN IMMEDIATE` 事务，覆盖 `busy_timeout` 管不到的事务起始竞争。

## 8.3 主要表

### repositories

```sql
CREATE TABLE repositories (
  repo_id TEXT PRIMARY KEY,
  git_common_dir TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_scanned_at TEXT
);
```

### tasks

```sql
CREATE TABLE tasks (
  task_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  archived_at TEXT
);
```

### task_spec_revisions

```sql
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
```

### acceptance_criterion_revisions

```sql
CREATE TABLE acceptance_criterion_revisions (
  criterion_revision_id TEXT PRIMARY KEY,
  task_revision_id TEXT NOT NULL REFERENCES task_spec_revisions(revision_id),
  criterion_key TEXT NOT NULL,
  behavior TEXT NOT NULL,
  criterion_sha256 TEXT NOT NULL,
  UNIQUE(task_revision_id, criterion_key)
);
```

验收标准在 `task_spec_revisions.spec_json` 和本表中同时出现。规定：

```text
acceptance_criterion_revisions 为权威表示
spec_json 中的 acceptance 数组只是同一次修订的只读快照
两者必须在同一个事务中写入
```

所有派生规则只读本表，不解析 `spec_json`。

`UNIQUE(task_revision_id, criterion_key)` 保证同一 Task Revision 内不存在两个 `AC-2`，这是 Claim 绑定推导的前提。

### attempts

```sql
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
  PRIMARY KEY(repo_id, worktree_path)
);
```

`assignment_source` 取值见 7.3。只保存确定性的来源枚举，**不保存 `assignment_confidence`**：来源枚举本身是有序的，再存一个数值会产生第二个可能与之不一致的判断来源。

`assignment_evidence` 保存判定依据的原始字符串（分支名、目录名或 trailer 行），用于在 `assignment_conflict` 中向用户解释。

### sessions

```sql
CREATE TABLE sessions (
  provider TEXT NOT NULL,
  session_id TEXT NOT NULL,
  repo_id TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  end_reason TEXT,
  PRIMARY KEY(provider, session_id)
);
```

### git_observations

```sql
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
```

### checkpoints

```sql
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
  created_at TEXT NOT NULL
);
```

相对 v1.0 的变化：

**绑定 Task Revision。** v1.0 的 checkpoints 只有 `repo_id` 和 `worktree_path`，Task 关联要通过 `attempts` 当前值反查。一旦同一路径更换 Task 或自动关联被纠正，历史 Checkpoint 的语义对象就无法确定。Checkpoint 写入时固化当时的 `task_id` 与 `task_revision_id`，此后不再改写。

**拆分 facts 与 semantic 状态。** v1.0 用单一 `generation_status` 表示整个 Checkpoint 的成败，导致阶段一不接 LLM 时会恒定报告生成失败。

```text
facts_status:     succeeded | failed
semantic_status:  not_requested | pending | succeeded | failed
```

阶段一固定写入 `semantic_status = not_requested`，不产生任何语义失败项。

**`workspace_state_hash` 可为 NULL。** 身份计算超限时（见 9.5），Git facts 仍然可以采集成功，但该 Checkpoint 不能宣称覆盖完整工作区身份。此时 `facts_status = succeeded` 且 `workspace_state_hash IS NULL`，不允许退化为只使用 HEAD SHA。

### claims（阶段二）

Claim 由语义摘要提取，阶段一不产生任何行。表结构在阶段一一并建好，但不写入。

```sql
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
```

取值：

```text
claim_scope:  task | criterion
claim_type:   asserted | retracted
```

v1.0 的 `criterion_revision_id` 可空且无外键，而 LLM 输出的是 criterion **key**（`criterion: AC-2`）。key 解析失败时 Claim 会带着 `NULL` 落库，规则永远匹配不到它——这是一条静默丢失路径，违反 4.3 的 fail-visible 原则。

解析流程固定为：

```text
checkpoint.task_revision_id + raw_criterion_key
  → acceptance_criterion_revisions.criterion_revision_id
```

结果处理：

- 唯一匹配：写入外键；
- 无匹配：保留原始 Claim 与 `raw_criterion_key`，`criterion_revision_id` 留空；
- 禁止丢弃原始 Claim，禁止静默转换为 `NULL` 而不留下 `raw_criterion_key`。

绑定状态是**派生结论，不落库**：

```text
claim_scope == task                                    → 不需要 criterion 绑定
claim_scope == criterion AND revision_id IS NOT NULL   → 已解析
claim_scope == criterion AND revision_id IS NULL       → 绑定失败
```

因为 `UNIQUE(task_revision_id, criterion_key)` 保证同一 Revision 内不会有多个同名 criterion，失败原因可以随时由 `task_revision_id + raw_criterion_key` 重新计算，不需要 `binding_status` 或 `binding_error` 字段。

绑定失败进入 `checkpoint_problem / binding_unresolved`（阶段二）。

该规则必须检查**所有尚未被 supersede 或 retract 的 unresolved Claim**，而不只是最新 Checkpoint 中的。只看最新 Checkpoint 等于允许“下一次 Checkpoint 没提到就自动消失”，与 5.8 的显式撤回原则冲突。

### verification_recipe_revisions

阶段一只需要一张表。按 7.9 的威胁模型，Recipe 的创建本身即表示用户批准，不需要 proposal / approval / withdrawal 三套事实。

```sql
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
```

阶段一约束：

- `agentboard recipe create` 是用户操作；
- Agent 不能通过 `verify -- <command>` 临时改变 Recipe；
- 新 Revision 通过 `supersedes_recipe_id` 替换旧 Revision；
- Verification Record 保存所使用的具体 `recipe_revision_id`；
- **不设 `retires_recipe_id`**。Task Spec 或 Criterion Revision 变化后，旧 Recipe 本来就不再适用于当前 Criterion；“退役但不替换”没有对应的验收场景，进入已知缺口清单。

当前 Recipe 的定义与 supersedes 链约束：

```text
current_recipe(criterion_revision_id) =
  该 criterion_revision_id 下 revision_number 最大的一行

约束：
  supersedes_recipe_id 必须指向此前的 current_recipe
  supersedes_recipe_id 必须与本行属于同一 criterion_revision_id
  因此链是线性的，不允许两行 supersede 同一行
```

只有 `recipe_revision_id == current_recipe` 的 Verification 参与当前判定，见 9.4。

Recipe 不包含 `source_scope`。阶段一保持保守策略：任意源码变化都使证据过期。局部失效范围进入已知缺口清单。

### verification_runs

```sql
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
```

`capture_integrity_status` 是**创建时的不可变采集结果**：产物是否按 Recipe 声明收集齐、manifest 是否成功生成、执行前后身份是否相同。写入后不再更新。

它**不是**当前完整性结论。场景 6 要求产物被删除或篡改后 `status` 重新校验并显示 `invalid_evidence`；如果规则直接读取本字段，就会出现三选一的困境：不更新则场景 6 不成立，原地更新则字段变成可变的当前结论，直接读取则形成第二真源。

因此当前完整性是**每次判定时重新计算的派生值**，不落库：

```text
current_evidence_integrity(run) =
  1. manifest 存在且 sha256 与 verification_runs 记录一致
  2. 采集时的 missing_artifacts 为 0，
     且 Recipe 声明过的每个产物都出现在 manifest 的 files 中
  3. 进程既未 spawn 失败，也未被信号终止
  4. stdout、stderr 与每个 artifact 的 sha256 与 manifest 一致
  → valid | invalid
```

第 2 步不能省略。缺失的产物根本不会进入 `files` 列表，只逐个校验 `files` 会全部通过；而 `capture_integrity_status` 按设计不被规则读取。两处都不查，就会放行一个没有产物的 run 成为 `passing_current`，直接破坏产品承诺。

第 3 步同理：进程未启动或被信号终止时退出码只能用占位值表示，必须独立判失败，不能依赖它与 `expected_exit_code` 的比较。

`passing_current` 读取 `current_evidence_integrity`，不读 `capture_integrity_status`。后者只在 `status --all` 中作为历史信息显示。

```text
run_kind: recipe | ad_hoc
```

`run_kind = ad_hoc` 时 `recipe_revision_id` 为空，该记录可以在 `status --all` 中查看，但不参与 acceptance 推导，最高只能表示为 `ad_hoc_evidence`。

`identity_equal_before_after` 取代 v1.0 的 `workspace_unchanged_during_run`。程序只能比较执行前后两次采集的身份是否相同；如果文件在运行期间改变后又恢复，前后哈希仍会相同。字段名按可观察事实命名，不承诺“整个执行期间没有变化”。

### attention_observations

诊断表，可删除、可重建，不是业务真源。用于 18.2.B 的 Ghost Attention 测量。

```sql
CREATE TABLE attention_observations (
  observation_id TEXT PRIMARY KEY,
  observed_at TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  input_state_hash TEXT NOT NULL,
  output_hash TEXT NOT NULL,
  output_json TEXT NOT NULL
);
```

写入条件：

```text
当前 output_hash != 最近一次记录的 output_hash
```

只在输出变化时写入，因此该表天然是一份变更日志：每条记录对应一次“某项出现”或“某项消失”。正常使用一天通常只有十几条，两周试用期间不需要保留期限策略；长期保留与压缩进入已知缺口清单。

必须同时记录 `input_state_hash` 和 `rule_version`，否则无法区分三种情况：输入事实变化、规则版本变化、相同输入产生了不同输出。

### decision_requests / decision_records（阶段二）

Decision Request 同样由语义摘要提取，阶段一不产生任何行。

```sql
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
```

v1.1 声称“context hash 变化可以使旧请求不再成立”，但没有任何字段能表达这件事：新 context 出现后，旧请求仍然满足“没有匹配的 Decision Record”，会永久停留在 Queue 中。

`supersedes_request_id` 与 `withdrawn_at` 补上这两个失效事实：

```text
current_decision_requests =
  同一 decision_key 下
  withdrawn_at IS NULL
  且未被其他 request 通过 supersedes_request_id 指向的行
```

只有 current 集合参与 `decision_required / pending` 计算。仍然不采用“后续 Checkpoint 没提到就自动关闭”。

## 8.4 schema 版本与迁移

`PRAGMA user_version` 记录 schema 版本。阶段二为 v2，相对 v1 追加四个可空列：

```text
attempts.archived_at / attempts.archived_reason   orphaned 的显式归档（14.3）
sessions.started_at                               SessionStart（16.3）
checkpoints.semantic_source_checkpoint_id         去重时指向唯一那一份摘要（10.5）
```

迁移**只允许追加**：新增表、新增可空列。任何会改写或丢弃既有事实的迁移都不写进迁移脚本——那等于让升级动作本身成为一次不可见的数据变更，而 4.1 的“存原因，不存结论”正是为了让事实可回溯。

删库重建不是可接受的升级路径：试用中的仓库里有真实的 Checkpoint 与证据，删掉它们等于把正在测量的窗口一起删掉。

版本高于程序所知时直接报错，不做降级猜测。

## 8.5 明确不建立的字段或表

禁止将以下内容作为真源：

```text
acceptance.status
attention_items.status
attempt.status
task.progress_percent
verification.current_boolean
```

如后续出现缓存表，必须满足可删除、可重建、带输入指纹和计算器版本。

`attention_observations` 满足该条件：它保存的是“某次规则计算的输入指纹与输出”，属于观测事实，不是可手工关闭的 `open/closed` 真值。

# 9. 源码身份、验证判定与身份预算

## 9.1 为什么不能只绑定 Commit SHA

Agent 经常在脏工作区运行测试。如果只记录 HEAD SHA，测试后继续修改未提交代码，系统仍可能错误地把旧证据视为当前有效。

## 9.2 两种身份

v1.0 的 Workspace Identity 同时混入了源码内容、路径、分支和规格哈希，而 Workspace Fingerprint 又只取其中一部分，`source_identity` 这个在 9.4 使用的术语则没有定义。v1.1 分成两层。

### Source Content Identity

只描述**源码内容**：

```yaml
head_sha: 92bc801
index_tree_sha: ...
tracked_patch_sha256: ...
untracked_manifest_sha256: ...
```

用途：判断 Verification 证据是否仍对应当前代码。

### Workspace Context Identity

在源码内容之外加上**现场位置**：

```yaml
repo_id: repo_abc
canonical_worktree_path: /project-wt/TASK-142
branch: agent/TASK-142-refresh
source_content_identity: <上一层>
```

用途：判断 Checkpoint 是否覆盖当前现场。

### criterion_sha256 单独比较

验收标准哈希**不进入**任何一层源码身份，单独与 Verification 记录的值比较。规格变化和源码变化是两个独立的过期原因，混在同一个哈希里就无法区分 `stale_spec` 与 `stale_source`。

`task_spec_sha256` 不参与过期判定，仅作为 Checkpoint facts 的上下文记录。

### index_tree_sha

由 `git ls-files -s` 的完整索引条目（mode、object sha、stage、path）摘要得出。

不使用 `git write-tree`：后者会向对象库写入新的 tree 对象。身份计算在 `status`、`checkpoint`、`verify` 每次调用时都会发生，扫描类操作不应对用户仓库产生副作用。

### tracked_patch_sha256

由相对于 HEAD 的 staged + unstaged tracked diff 规范化后计算。

### untracked_manifest_sha256

对未跟踪文件的相对路径、类型、大小和内容哈希形成排序 manifest 后计算。

类型必须参与，且不能按“是不是普通文件”把其余条目丢掉：

```text
file        大小 + 文件内容哈希
symlink     链接目标的哈希（Git 跟踪的正是链接目标，不是被指向文件的字节）
其他类型    记录路径与类型，内容标为 unhashable
```

只处理普通文件会留下一个安静的错误结论：新增或改向一个未跟踪的符号链接不改变 Source Content Identity，已通过的 Verification 仍然是 `passing_current`。无法读出内容的类型（fifo、socket、设备）同样要留在 manifest 里——它们的出现与消失是工作区的真实变化，标为 `unhashable` 是如实记录，跳过则是假装没看见。

规格约束：

```text
untracked_manifest 仅包含 Git 判断为 untracked 且未被 ignore 的文件。
禁止通过递归遍历工作区自行发现 untracked 文件。
```

实现必须使用：

```bash
git ls-files --others --exclude-standard -z
```

或复用 `git status --porcelain=v2 -z` 的 `?` 条目。自行遍历文件系统会把 `node_modules`、构建缓存等 ignored 目录纳入身份，使指纹每次构建都变化，`checkpoint_problem / missing_facts` 恒为真。

未被 `.gitignore` 排除的构建产物仍会使源码身份变化。阶段一接受这一保守行为，由 9.5 的预算机制和 `doctor` 提示体积异常的 untracked 文件。

### 与 Recipe 产物的组合效应（v1.2.1 补充）

本节的保守策略与 11.3 第 7 步叠加后有一个必须写明的后果：

```text
Recipe 声明的产物写在工作区内
且该路径未被 .gitignore 排除
  → 执行本身新增了未跟踪文件
  → untracked_manifest_sha256 变化
  → identity_equal_before_after = false
  → 证据被判为 invalid
```

测试命令把 `junit.xml`、`coverage/` 之类写进工作区是常态，因此这不是边界情况：**不加处理时 `passing_current` 默认拿不到**，而用户只会看到一个 `identity_equal_before_after: false`，无从下手。

规格要求：

- `recipe create` 在登记时检查每个 `--artifact` 路径是否已被 `.gitignore` 排除，未排除时必须警告并说明后果（见 13.5）；
- `verify` 在身份前后不一致时，必须记录并显示**具体是哪些未跟踪文件发生了变化**，以及当它们恰好是 Recipe 声明的产物时的处理方式（见 11.3、11.4）。

正确做法是把产物路径加入 `.gitignore`。“允许产物写在工作区内且不影响身份”需要 `source_scope` 一类的局部失效范围，属于已知缺口（20.8）。

## 9.3 workspace_state_hash

v1.0 的 `workspace_fingerprint` 改名为 `workspace_state_hash`，避免与 10.5 的去重哈希混淆。

```text
workspace_state_hash = sha256(Workspace Context Identity)
                     = sha256(
                         repo_id
                         + canonical_worktree_path
                         + branch
                         + head_sha
                         + index_tree_sha
                         + tracked_patch_sha256
                         + untracked_manifest_sha256
                       )
```

用途：Checkpoint 覆盖关系与源码状态比较。

## 9.4 当前验证判定

### 必须先选记录，再判结果

v1.1 的判定对全部历史记录做 `any()` 扫描，会产生一个直接的错误：

```text
第一次验证失败
第二次验证成功
→ 历史 failing 记录仍然存在
→ 结果仍然是 failing_current
```

损坏的旧证据同样会永久压过后来重新生成的完整证据。这与“重新执行有效 Verification 可以清除 `invalid_evidence`”、场景 3 和场景 8 全部冲突。

正确顺序是**先选出当前有效候选记录，再对它判断结果**。

### 逻辑 Criterion 身份

`stale_spec` 需要跨 revision 查询，因此必须先定义一个跨 revision 稳定的身份：

```text
logical_criterion_id = task_id + criterion_key
```

它是派生值，不新增列：`criterion_revision → task_revision → task_id`，再加 `criterion_key`。

区分四个集合：

```text
current criterion revision      当前 Task Spec Revision 下的该 criterion
historical criterion revisions  同一 logical_criterion_id 的其他 revision
current recipe runs             recipe_revision_id == current_recipe
historical recipe runs          其余 recipe 类型的 run
```

### 判定算法

```text
0. 若 evaluation_availability != available（见 9.6），不计算本维度
1. 确定当前 Criterion Revision 与 current_recipe(criterion_revision)
   没有 Recipe → no_recipe
2. 取 current_recipe 在当前 criterion revision、当前 Source Content Identity 上
   最新完成（finished_at 最大）的一次 run
   存在 → 只对这一次 run 判断：
       current_evidence_integrity != valid → invalid_evidence
       exit_code != expected_exit_code     → failing_current
       否则                                 → passing_current
3. 没有当前源码的 run 时，才检查同一 criterion revision 上
   旧源码的 passing 且当前完整性 valid 的 run
       存在 → stale_source
4. 没有当前 criterion revision 的 run 时，才检查同一 logical_criterion_id 的
   历史 revision 上 passing 且当前完整性 valid 的 run
       存在 → stale_spec
5. 否则 → none
```

第 2 步是关键：`invalid_evidence` 与 `failing_current` **只针对被选中的那一次 run**。历史失败和历史损坏继续保留在 `status --all` 中，但不再支配当前状态。

第 3、4 步的顺序即 `stale_source` 先于 `stale_spec`。v1.1 的优先级列表把 `stale_spec` 排在前面，与本算法冲突，以本算法为准；14.2 的对应列已改为“由本算法唯一确定”。

### 自毁式 run 的可见性（v1.2.1 补充）

第 2 步按“当前 Source Content Identity”选记录，因此有一类 run 永远选不中：

```text
某次 run 在执行期间改变了工作区（例如写出未被 ignore 的产物）
  → 它记录的 before 身份与执行后的当前身份必然不同
  → 第 2 步选不中它
  → 它也不是 passing，第 3、4 步同样跳过
  → 结果落到 none，Attention 显示 no_evidence
```

用户看到的是“尚未执行”，但实际上执行过，只是产生了不可用的证据。按 `no_evidence` 的建议动作重跑，会得到完全相同的结果——这正是 18.4 所说的“项不可行动”。

规格要求：**不改变枚举，也不改变“先选记录、再判结果”的顺序**。当结果为 `none` 且该 criterion 的当前 Recipe 存在已完成的 run 时，必须把最近一次被拒绝的 run 及其原因一并带出，供 14.3 展示：

```text
last_run_rejected:
  verification_id
  finished_at
  reason:
    identity_changed_during_run    执行期间工作区变化
    evidence_invalid               当前完整性校验失败
    source_changed_since_run       执行后源码又变了
  identity_drift                   来自 envelope，见 11.4
```

这是展示要求，不是新的判定维度：`verification` 的取值仍然是 none。

对应验收场景 13。

### 不参与判定的记录

```text
run_kind == ad_hoc
recipe_revision_id != current_recipe
```

新 Recipe Revision 创建后，旧 Recipe 的成功记录立即退出候选集，结果回到 `none`，Attention 为 `no_evidence`。不引入 `stale_recipe`：用户的动作与从未验证过时相同。

## 9.5 身份计算预算与失败可见

源码身份在 `status`、`checkpoint` 和 `verify` 每次调用时都要计算，而 untracked manifest 需要对每个未跟踪文件做内容哈希。一个未被 ignore 的大体积产物或大量日志文件会让每次命令都卡住。

计算流程：

```text
1. 使用 Git 获取非 ignored 的 untracked 路径
2. 读取文件数量和 stat 大小
3. 在内容哈希之前检查预算
4. 超限时停止计算，不生成完整身份
5. 显示实际数量、大小、预算和处理动作
```

预算至少包含：

```text
max_untracked_files
max_untracked_total_bytes
```

默认数值通过真实仓库测试确定，不在规格中固定。

**禁止生成截断的哈希并继续比较**，否则不同工作区可能得到相同的“不完整身份”，产生比慢更严重的错误结论。

超限时的结果表示：

```yaml
workspace_identity_status: unavailable
reason: untracked_budget_exceeded
observed_files: 4217
observed_bytes: 341782912
limit_bytes: 134217728
```

终端输出：

```text
当前工作区包含 326 MiB 未跟踪文件，超过 128 MiB 身份计算预算。
无法判断 Checkpoint 或 Verification 是否对应当前源码。
处理：将生成产物加入 .gitignore，或调整 identity budget。
```

身份不可用期间：

- Verification 不能成为 `passing_current`，且**不能被判为 `stale_source`**——两者都需要与当前身份比较；
- Checkpoint 可以保存 Git facts（`facts_status = succeeded`），但 `workspace_state_hash` 为空，不能宣称覆盖完整工作区身份；
- 不输出 `checkpoint_problem / missing_facts`；
- 通过 `attempt_problem / identity_budget_exceeded` 显示；
- **禁止静默降级为只使用 HEAD SHA**。

具体机制见 9.6。对应验收场景 9。

## 9.6 evaluation_availability

v1.1 规定了身份不可用时“不能成为 `passing_current`”，但 Verification 维度只有六个取值，没有一个表示“当前无法判定”。结果是同一个底层问题会同时产生三项：

```text
attempt_problem / identity_budget_exceeded
checkpoint_problem / missing_facts
verification_problem / stale_source
```

后两项都是错的：`missing_facts` 把“算不出身份”说成“没有交接”，`stale_source` 把“无法比较”说成“已经过期”。

因此增加一个独立的**计算可用性维度**，与 claim / verification / delivery 三个维度并列：

```text
evaluation_availability:
  available
  source_identity_unavailable
  git_state_unavailable
```

判定：

```text
Git 扫描失败                      → git_state_unavailable
身份计算超预算或读取失败           → source_identity_unavailable
否则                              → available
```

它是派生值，不落库。所有依赖当前状态比较的派生结论都必须先检查它：

```text
source_identity_unavailable
  → 抑制 checkpoint_problem / missing_facts
  → 不计算 passing_current / failing_current / stale_source / stale_spec
  → 只输出 attempt_problem / identity_budget_exceeded

git_state_unavailable
  → 抑制所有依赖当前 Git 状态的派生结论
  → 只输出 repository_problem / git_scan_failed
```

这不增加 Attention 规则族，只增加规则的前置条件。跨族抑制表见 14.2。

# 10. Checkpoint 设计

## 10.1 触发时机

MVP 支持：

- Codex/Claude Code 的 Stop Hook；
- SessionEnd Hook；
- Claude Code StopFailure 等失败事件作为缺失交接线索；
- 用户手动执行 `agentboard checkpoint`；
- `status` 扫描发现代码变化但没有覆盖当前 `workspace_state_hash` 的 Checkpoint 时提示补录。

阶段一只接入一个 Provider 的 Stop / SessionEnd Hook，Hook 只触发 facts 采集，不调用 LLM。

## 10.2 输入

优先使用：

```text
last_assistant_message
+ 上一个 Checkpoint
+ 当前 Task Spec Revision
+ 当前 Git facts
+ 本轮新增 commits
+ 当前真实 Verification Records
```

完整 transcript 只作为可选补充，不作为稳定接口依赖。

## 10.3 两阶段生成

两个阶段的状态**分开记录**，见 8.3 的 `facts_status` 与 `semantic_status`。v1.0 用单一 `generation_status` 表示整体成败，会让阶段一（不接 LLM）恒定报告生成失败。

### 阶段 A：确定性事实采集（阶段一）

无论 LLM 是否可用，都必须先写入：

- HEAD 和分支；
- `workspace_state_hash`（身份不可用时为空，见 9.5）；
- 当时的 `task_id` 与 `task_revision_id`；
- 修改文件和 diff stat；
- 新增 Commit；
- 当前 verification id；
- Hook provider/session；
- 发生时间。

阶段 A 成功即 `facts_status = succeeded`，该 Checkpoint 即可覆盖当前 `workspace_state_hash`。

阶段一固定写入：

```yaml
semantic_status: not_requested
```

因此不产生任何语义失败项。

`semantic_status` 的完整取值：

```text
not_requested   阶段一，或阶段二未开启 semantic；facts 采集失败时同样如此
pending         已排队，等待旁路摘要器
succeeded       摘要已生成并通过结构校验
failed          调用失败或输出不合格，semantic_json 为空
deduplicated    输入未变，指向 semantic_source_checkpoint_id（10.5）
```

### 阶段 B：语义摘要（阶段二）

LLM 输出固定结构：

```yaml
summary: 已实现 Token 刷新基础逻辑和并发锁
completed:
  - 新增 RefreshTokenService
current:
  - 处理刷新失败后的状态清理
next:
  - 补充 refresh token 失效测试
blockers:
  - 需要确认 refresh token 是否允许重放
decisions:
  - key: refresh-token-replay
    question: 是否允许重复使用 refresh token
claims:
  - criterion: AC-2
    status: completed
    text: 并发请求只触发一次刷新
```

`criterion` 是一个 **key**，必须按 8.3 的流程解析为 `criterion_revision_id`。解析失败时保留原始 Claim 与 `raw_criterion_key`，并产生 `checkpoint_problem / binding_unresolved`，禁止静默丢弃。

解析的目标是 **Checkpoint 自己绑定的 `task_revision_id`**，不是当时的最新 revision。摘要是旁路异步执行的，期间完全可能发生一次 `task revise`；读最新版会把“基于旧规格作出的陈述”绑到一条它从未见过的验收标准上。prompt 的组装、验证结论摘要与 Claim 绑定必须用同一个 revision——混着来会让 prompt 里的验收标准和结论对不上。

`status: completed` 写入 `claim_type = asserted`；撤回写入 `claim_type = retracted` 并带 `supersedes_claim_id`。系统不因“新 Checkpoint 未提及某 Claim”而自动撤回。

## 10.4 Fail-visible

facts 与 semantic 的失败分别显示。

LLM 失败时仍保存 facts：

```yaml
facts_status: succeeded
semantic_status: failed
semantic_error: model_timeout
semantic_json: null
```

`status` 必须显示：

```text
检测到 7 个文件变化和 2 个新提交，但本轮语义交接生成失败；下一步未知。
```

此时 `checkpoint_problem` 的 reason 为 `semantic_failed`，而不是 `missing_facts`：事实记录已经存在，缺的只是解释。

身份计算超限时：

```yaml
facts_status: succeeded
workspace_state_hash: null
```

该 Checkpoint 不覆盖任何 `workspace_state_hash`，问题通过 `attempt_problem / identity_budget_exceeded` 显示，而不是伪装成缺少交接。

## 10.5 semantic_input_hash（去重，阶段二）

Stop 可能每轮触发，不能每次无条件调用 LLM。

v1.0 的 `checkpoint_fingerprint` 改名为 `semantic_input_hash`。旧名字容易被理解为“该 Checkpoint 所覆盖的工作区状态”，与 `workspace_state_hash` 混淆，实现时串用会导致覆盖关系行为异常。

```text
semantic_input_hash = sha256(
  workspace_state_hash
  + last_assistant_message
  + verification_ids
  + task_revision_id
)
```

`task_revision_id` 必须在内：Task 目标与全部验收标准都进 prompt，因此规格变化就是摘要输入的变化。漏掉它会让“只改了规格”的那一轮去重到基于旧规格生成的摘要。

只有在该哈希变化、上次 semantic 失败或用户强制执行（`checkpoint --force`）时才调用 LLM。

v1.2.2 及更早版本的公式里还有一项 `previous_checkpoint_id`。它必须去掉：该指针在每次生成 Checkpoint 后前进一格，哈希每轮必然变化，去重永远不会命中——而本节存在的理由恰恰是“Stop 可能每轮触发，不能每次无条件调用 LLM”。保留它等于写下一个自我否定的机制。

命中去重时**不复制**上一份摘要内容：

```yaml
semantic_status: deduplicated
semantic_source_checkpoint_id: cp_118
semantic_json: null
```

复制会让两个 Checkpoint 看起来各自生成过一次摘要，读的人无法判断哪一份是真的调用了模型。所有需要读语义的规则（如 `orphaned` 的 `semantic.next`）必须沿 `semantic_source_checkpoint_id` 追到源头，否则去重会把“有下一步”误读成“没有下一步”。

两个哈希的用途必须严格区分：

```text
workspace_state_hash  用于 Checkpoint 覆盖关系与源码状态比较
semantic_input_hash   用于判断相同摘要输入是否需要再次调用 LLM
```

## 10.6 Checkpoint 覆盖关系

覆盖条件只依赖事实层：

```text
facts_status == succeeded
AND workspace_state_hash 与当前相同
```

语义是否生成不影响覆盖关系。之后代码变化，旧 Checkpoint 不消失，但当前 Attempt 会重新出现 `checkpoint_problem / missing_facts`。

`workspace_state_hash` 为空的 Checkpoint 不覆盖任何状态。

# 11. Verification 设计与 Recipe

## 11.0 产品承诺

> AgentBoard 证明：用户已确认的验证方式，已在记录的源码和执行环境上真实运行，并取得预期结果。
>
> Verification 可以按记录的 Recipe 重新执行。系统不承诺不同时间或不同环境中的执行结果相同。

它不证明验收标准描述的行为已经成立。理由与推导见 7.6。

## 11.1 登记 Recipe

在验证之前，criterion 与命令的映射必须先由用户登记：

```bash
agentboard recipe create --criterion AC-2 \
  --cwd . \
  --expect-exit 0 \
  --artifact junit.xml \
  -- npm test -- auth-refresh
```

登记结果是一条不可变的 `verification_recipe_revisions` 记录：

```yaml
recipe_revision_id: VR-AC2-2
criterion_revision_id: acr_018
revision_number: 2
command: [npm, test, --, auth-refresh]
cwd: .
expected_exit_code: 0
artifacts:
  - junit.xml
supersedes_recipe_id: VR-AC2-1
approved_by: kolar
```

`approved_by` 只记录归属，不是安全控制，见 7.9。

`artifacts` 中的路径相对 Recipe 的 `cwd`，且必须落在其内：**禁止绝对路径，禁止包含 `..`**。否则 `../../../board.sqlite` 一类的路径会在收集产物时逃出 evidence 目录，覆盖仓库数据库。

`expected_exit_code` **禁止为负**。进程未启动或被信号终止时退出码只能用 `-1` 占位，允许负值作为期望值会让这两种失败被判为通过。

## 11.2 唯一自动验证入口

```bash
agentboard verify --criterion AC-2
```

执行该 criterion 当前的 Recipe Revision。普通 shell 命令、Agent 对话文本或 Commit message 不自动形成验证结果。

临时命令仍然允许，但只产生 `ad_hoc` 证据：

```bash
agentboard verify --criterion AC-2 --ad-hoc -- npm test -- auth-refresh
```

```text
run_kind: ad_hoc
最高结果: ad_hoc_evidence
不参与 acceptance 推导，不能形成 passing_current
```

未登记 Recipe 时，`verify --criterion AC-2` 直接失败并提示登记命令，不退化为临时执行。

## 11.3 执行流程

```text
1. 读取当前 Task、criterion revision 和 current_recipe(criterion_revision)
2. 采集执行前 Source Content Identity（超预算则中止，见 9.5）
3. 按 Recipe 启动命令并捕获 stdout/stderr
4. 收集 Recipe 声明的产物
5. 生成 artifact manifest 和 sha256
6. 采集执行后 Source Content Identity
7. 前后身份不同则 identity_equal_before_after = false
   并写入 capture_integrity_status = invalid
   同时记录 identity_drift：哪些未跟踪文件新增或消失，
   以及它们是否就是本 Recipe 声明的产物
8. 记录 os 与 architecture
9. 原子写入 Verification Record
10. 按 9.4 重新计算 Acceptance 与 Attention
```

第 7 步写入的是**创建时的采集结果**。后续每次判定都会重新校验产物哈希得到 `current_evidence_integrity`，不读取该字段，见 8.3。

第 7 步只能确认“执行前后身份相同”。文件在运行期间改变后又恢复的情况无法通过哈希发现，因此字段名为 `identity_equal_before_after`，不承诺整个执行期间没有变化。

### identity_drift（v1.2.1 补充）

只报一个 `identity_equal_before_after: false` 无法行动。按 4.3 fail-visible，必须说清变的是什么、怎么处理：

```yaml
identity_drift:
  added_untracked: [junit.json]
  removed_untracked: []
  caused_by_declared_artifacts: true
  hint: >-
    Recipe 声明的产物写在工作区内且未被 .gitignore 排除，因此执行本身改变了源码身份。
    处理：把 junit.json 加入 .gitignore 后重新 verify。
```

`caused_by_declared_artifacts` 为真的条件是：新增的未跟踪文件非空，且全部属于本 Recipe 的 `artifacts` 声明。背景见 9.2 的组合效应说明。

## 11.4 Evidence Envelope

```yaml
verification_id: verify_0182
run_kind: recipe
recipe_revision_id: VR-AC2-2
source_content_identity:
  head_sha: 92bc801
  index_tree_sha: ...
  tracked_patch_sha256: ...
  untracked_manifest_sha256: ...
context:
  repo_id: repo_abc
  worktree_path: /project-wt/TASK-142
  branch: agent/TASK-142-refresh
criterion:
  criterion_revision_id: acr_018
  criterion_sha256: ...
execution:
  command: [npm, test, --, auth-refresh]
  cwd: /project-wt/TASK-142
  expected_exit_code: 0
  exit_code: 0
  os: darwin
  architecture: arm64
  started_at: 2026-08-20T10:00:00+09:00
  finished_at: 2026-08-20T10:00:18+09:00
evidence:
  stdout_sha256: ...
  stderr_sha256: ...
  artifact_manifest_sha256: ...
  files:
    - path: junit.xml
      sha256: ...
integrity:
  identity_equal_before_after: true
  capture_integrity_status: valid
  missing_artifacts: 0
  identity_drift: null
```

`identity_drift` 只在 `identity_equal_before_after` 为 false 时非空，结构见 11.3。它随 envelope 写入 manifest，因此后续 `status` 计算 Attention 时可以直接取回展示，不必重新推断当时发生了什么。

Envelope 中只有创建时的采集结果。当前完整性由 `status` 每次重新校验，不写入 envelope，也不写入数据库。

阶段一只记录 `os` 与 `architecture`。运行时版本、依赖锁定状态和环境配置指纹进入 20.8 已知缺口清单；密钥值在任何情况下都不记录。

## 11.5 产物目录

```text
~/.local/share/agentboard/repos/<repo_id>/evidence/<verification_id>/
├── manifest.json
├── stdout.log
├── stderr.log
└── artifacts/
```

## 11.6 Claim 与 Verification 的关系

| 情况 | 派生结果 |
|---|---|
下表按 9.4 的选择算法排列，每一行只在其上方各行都不成立时才适用。

| 情况 | 派生结果 | 阶段 |
|---|---|---|
| 身份或 Git 状态不可用 | 不计算本维度，见 9.6 | 一 |
| 当前 criterion revision 没有 Recipe | `no_recipe` | 一 |
| 当前 Recipe 在当前源码上最新一次 run，当前完整性校验失败 | `invalid_evidence` | 一 |
| 当前 Recipe 在当前源码上最新一次 run，退出码不符合预期 | `failing_current` | 一 |
| 当前 Recipe 在当前源码上最新一次 run，完整且退出码符合预期 | `passing_current` | 一 |
| 无当前源码 run，但同一 criterion revision 上有旧源码的有效 passing | `stale_source` | 一 |
| 无当前 revision 的 run，但同一 logical criterion 的历史 revision 有有效 passing | `stale_spec` | 一 |
| 以上都没有 | `none` → Attention `no_evidence` | 一 |
| 只有 `run_kind = ad_hoc` 的证据 | `ad_hoc_evidence`，不参与推导 | 一 |
| 有 Claim 但没有 Recipe | `no_recipe`，severity 提升至 P0，文案改为“已声称完成，且尚未定义验证方式” | 二 |
| 有 Claim 且结果为 `none` | `no_evidence`，severity 提升至 P0，文案改为“已声称完成，但未验证” | 二 |

历史失败与历史损坏记录不再支配当前状态，它们保留在 `status --all` 中。

# 12. Attempt、Worktree、Session 与 Commit 关联

## 12.1 Worktree 发现

使用 Git 稳定机器格式扫描：

```bash
git worktree list --porcelain -z
```

获取：

- worktree path；
- HEAD；
- branch 或 detached；
- locked；
- prunable。

## 12.2 Git 状态

```bash
git status --porcelain=v2 -z --branch
```

获取当前分支、HEAD、ahead/behind、staged/unstaged/untracked 等信息。

## 12.3 无 `attach` 的 Task 关联

Task 创建时默认关联当前 worktree：

```bash
agentboard task create TASK-142 --goal "实现 Token 自动刷新"
```

在已有现场中，系统按第 7.3 节顺序自动识别。仍无法识别时：

```text
Task: UNASSIGNED
Attention: attempt_problem / unassigned
```

自动识别错误或多来源冲突时，用显式命令纠正：

```bash
agentboard task assign TASK-142 --worktree /project-wt/TASK-142 --reason correction
```

纠正只改变 `attempts` 的当前关联，不重写已经绑定 `task_id / task_revision_id` 的历史 Checkpoint。

## 12.4 Session 关联

Hook 输入中的 `cwd` 规范化后直接定位 Attempt；同一 Attempt 可以关联多个 Session。

## 12.5 Commit trailer（阶段二）

Trailer 的注入与解析属于阶段二。它不影响核心状态推导是否有效，因此不进入阶段一。

建议统一写入：

```text
Agent-Task: TASK-142
Agent-Worktree: /project-wt/TASK-142
Agent-Provider: codex
Agent-Session: thr_123
```

可通过 `prepare-commit-msg` 或 `commit-msg` Hook 调用 `git interpret-trailers` 自动注入。

Trailer 的作用：

- 数据库丢失后恢复已提交 Commit 的 Task/Session 关联；
- worktree 清理后保留提交来源；
- 在 `git log` 中机器解析。

Trailer 不能恢复未提交工作、Checkpoint、阻塞和失败验证，因此不能替代 SQLite。

# 13. CLI 规格

## 13.1 `agentboard init`

```bash
agentboard init
```

职责：

- 识别 git common dir；
- 创建 repository 记录和目录；
- 初始化 SQLite；
- 安装**用户选择的一个** Provider Hook（阶段一）；
- 执行首次扫描。

阶段一只安装一个 Provider 的 `Stop` 与 `SessionEnd`。第二个 Provider Adapter 与 Git commit hook（trailer 注入）属于阶段二，`init` 在阶段一不提供这两个选项。

## 13.2 `agentboard task create`

```bash
agentboard task create TASK-142 \
  --goal "实现登录 Token 自动刷新" \
  --base main
```

交互录入行为验收标准。默认将 Task 与当前 worktree 关联，不需要 attach。

## 13.3 `agentboard task revise`

创建新的 Task Spec Revision，不覆盖历史。

```bash
agentboard task revise TASK-142
```

## 13.4 `agentboard checkpoint`

```bash
agentboard checkpoint
agentboard checkpoint --provider codex --session thr_123
agentboard checkpoint --force     # 忽略 10.5 的去重，强制重新摘要
agentboard checkpoint --message <最后一条消息>   # 摘要输入，由 Hook 适配器传入
agentboard checkpoint --sync      # 同步执行摘要；仅供测试与排查，日常路径不得使用
```

`--sync` 之外的所有路径都不等待模型：Checkpoint 只把 `semantic_status` 置为 `pending` 并留下输入，摘要由独立进程执行（16.5）。

阶段一输出示例：

```text
Checkpoint cp_102 recorded
Task: TASK-142 (rev 2)
Workspace: 92bc801 + dirty(3 files)
Facts: succeeded
Semantic: not requested (phase 1)
```

阶段二语义失败示例：

```text
Checkpoint cp_103 recorded with Git facts
Facts: succeeded
Semantic: FAILED (model_timeout)
Attention rule output: checkpoint_problem / semantic_failed
```

身份超预算示例：

```text
Checkpoint cp_104 recorded with Git facts
Facts: succeeded
Workspace identity: unavailable (untracked_budget_exceeded)
Attention rule output: attempt_problem / identity_budget_exceeded
```

这里“Attention rule output”指规则计算结果，不表示保存 open 状态。

## 13.5 `agentboard recipe create`

```bash
agentboard recipe create --criterion AC-2 \
  --cwd . \
  --expect-exit 0 \
  --artifact junit.xml \
  -- npm test -- auth-refresh
```

登记 criterion 与验证命令的映射，创建不可变 Recipe Revision。这是 `passing_current` 的前提，是用户操作。

登记时必须用 `git check-ignore` 检查每个 `--artifact` 路径是否已被 `.gitignore` 排除。

产物路径相对 Recipe 的 `--cwd`，而 `check-ignore` 相对 worktree 根，**两者必须先统一**；11.3 的漂移归因同理（untracked 路径也相对 worktree 根）。不统一就会在 `--cwd sub --artifact junit.json` 且 `sub/junit.json` 已正确 ignore 时误报。

未排除时警告：

```text
警告：产物 junit.json 位于工作区内且未被 .gitignore 排除。
执行验证会新增未跟踪文件，从而改变源码身份，证据将被判为 invalid_evidence。
处理：把它们加入 .gitignore 后再执行 verify。
```

这是警告而非拒绝：产物路径是否应当 ignore 由用户决定，系统只负责让后果在登记时就可见，而不是等到第一次 `verify` 之后。理由见 9.2 的组合效应说明。

## 13.6 `agentboard verify`

```bash
agentboard verify --criterion AC-2
agentboard verify --criterion AC-2 --ad-hoc -- <临时命令>
```

返回：

```text
Verification verify_0182
Recipe: VR-AC2-2
Exit code: 0 (expected 0)
Evidence integrity: valid
Identity equal before/after: true
Source content identity: current
Criterion revision: current
Derived result: passing_current
已批准的检查在当前源码上通过。
```

未登记 Recipe 时：

```text
AC-2 尚未登记验证方式，无法执行 verify。
处理：agentboard recipe create --criterion AC-2 -- <验证命令>
```

不退化为临时执行。

## 13.7 `agentboard task assign`

```bash
agentboard task assign TASK-142
agentboard task assign TASK-142 --worktree <path> --reason correction
```

用于首次显式分配和纠正自动关联，写入 `assignment_source = explicit`。不要求每次开始工作时执行。

## 13.8 `agentboard status`

```bash
agentboard status
agentboard status --all
agentboard status --worktrees
agentboard status --json
```

默认仅显示 Attention 和必要上下文。

## 13.9 `agentboard report`

```bash
agentboard report
agentboard report --output ./agentboard-report
```

输出：

```text
agentboard-report/
├── index.html
├── data.json
└── assets/
```

报告目录若位于工作区内且未被 `.gitignore` 排除，会新增未跟踪文件从而改变源码身份：已通过的验证变为 `stale_source`，最近的 Checkpoint 不再覆盖当前状态。与 13.5 的产物检查同理，`report` 必须在这种情况下警告并给出处理方式（加入 `.gitignore`，或 `--output` 到工作区外）。

## 13.10 `agentboard decide`

```bash
agentboard decide refresh-token-replay \
  --choice "single-use" \
  --reason "服务端安全策略要求"
```

```bash
agentboard decide refresh-token-replay --withdraw
```

Decision Record 与相同 `decision_key + context_hash` 匹配后，对应 Attention 自动消失。没有待决策请求时 `decide` 必须失败：凭空写一条 `context_hash` 不可能匹配任何请求，只会让用户以为已经决定过。

`--withdraw` 写入 `withdrawn_at`。它与 `supersedes_request_id` 是请求失效的**仅有**两条路径（5.11）。

## 13.11 `agentboard phase`

```bash
agentboard phase                          # 显示当前阶段、rule_version 与摘要器配置
agentboard phase --set 2 --semantic on
```

见 6.6。

## 13.12 `agentboard summarize`

```bash
agentboard summarize                      # 处理当前 worktree 排队中的摘要
agentboard summarize --checkpoint cp_118
agentboard summarize --retry              # 对同一份输入重试上次失败的那个
```

旁路摘要器的执行入口。`--retry` 针对的是**失败的那个 Checkpoint**，不是新建一个：`semantic_failed` 的清除条件是“对相同 `semantic_input_hash` 成功重试”（14.3），换一份输入不构成清除。

## 13.13 `agentboard attempt archive`

```bash
agentboard attempt archive --worktree <路径> --reason <理由>
agentboard attempt unarchive --worktree <路径>
```

`attempt_problem / orphaned` 的“显式归档”清除条件。归档只是人工确认，不删除任何 Checkpoint、证据或历史事实；归档只影响阶段二规则的计算范围，不影响阶段一的 `missing_facts`——否则归档会变成一个隐藏事实的开关。

# 14. Attention Queue 规则（五个规则族与跨族抑制）

## 14.1 为什么合并为规则族

v1.0 的十条规则条件互相包含，同一个事实会同时产生多项。例如：

```text
存在 completed Claim + Verification 已过期
  → claim_without_verification
  → verification_stale_source
```

```text
证据损坏
  → claim_without_verification
  → invalid_evidence
```

```text
语义摘要生成失败
  → missing_checkpoint
  → checkpoint_generation_failed
```

这与 14.4 “同一事实不产生重复项”直接冲突，也会破坏 18.2.E 的 Queue 信任度。

v1.1 收敛为五个规则族。**每个 `(rule_family, subject_key)` 只输出一项**；多个 reason 同时成立时按固定优先级输出最需要先处理的一项，该项消失后下一项才显示。

规则族数量在阶段一固定为五个。新问题优先作为既有族的 reason，不新增族。

## 14.2 规则族、抑制与选择顺序

| 规则族 | subject | reason | 阶段 |
|---|---|---|---|
| `checkpoint_problem` | attempt | `missing_facts`、`binding_unresolved`、`semantic_failed`、`semantic_missing` | 一 / 二 |
| `verification_problem` | (attempt, criterion revision) | 由 9.4 的选择算法唯一确定 | 一 |
| `decision_required` | decision_key + context_hash | `pending` | 二 |
| `attempt_problem` | attempt | `identity_budget_exceeded`、`assignment_conflict`、`unassigned`、`orphaned` | 一 / 二 |
| `repository_problem` | repository | `git_scan_failed` | 一 |

稳定键：

```text
attention_key = rule_family + subject_type + subject_id
```

`verification_problem` 的 `subject_id` 必须同时含 attempt 与 criterion revision：

```text
verification_problem:criterion:<canonical_worktree_path>:<criterion_revision_id>
```

Verification 是针对**每个 worktree 的当前源码**计算的。同一个 Task 关联到两个 worktree 时，同一条 criterion 完全可能一边是 `stale_source`、另一边是 `failing_current`。只用 criterion revision 做 key，两个真实结论会共用一条，其中一个被族内收敛静默丢弃。

同理，`verify` 执行后判断"该项是否已消除"时，必须按当前 worktree 与 criterion revision 精确匹配，不能只按 criterion key——否则会把别的 worktree 的结论当成本次执行的结果输出。

`reason` 与 `context_hash` 是内容字段，不进入键。因此 `stale_source` 变为 `invalid_evidence` 时，更新的是同一条 Verification Attention，而不是产生两个独立事项。

### 族内选择顺序

`verification_problem` 的 reason 不使用优先级列表，而是由 9.4 的选择算法唯一确定：先选出当前有效记录，再判断结果，因此不可能同时成立两个 reason。v1.1 曾给出 `stale_spec > stale_source` 的优先级，与该算法冲突，已废止。

其余规则族按下列顺序，取第一个成立的 reason：

```text
checkpoint_problem:  missing_facts > binding_unresolved > semantic_failed > semantic_missing
attempt_problem:     identity_budget_exceeded > assignment_conflict > unassigned > orphaned
decision_required:   pending
repository_problem:  git_scan_failed
```

### 跨族抑制

只保证族内唯一是不够的：同一个底层问题会在多个族里各生成一项。因此规定跨族前置条件。

| 成立的项 | 抑制 | 理由 |
|---|---|---|
| `repository_problem / git_scan_failed` | `checkpoint_problem` 全部；`verification_problem` 全部；`attempt_problem` 中除 `assignment_conflict` 外全部 | `evaluation_availability = git_state_unavailable`，当前 Git 状态未知，基于它的比较都不成立 |
| `attempt_problem / identity_budget_exceeded` | `checkpoint_problem / missing_facts`；`verification_problem` 中 `invalid_evidence` 以外的全部 reason | `evaluation_availability = source_identity_unavailable`，无法与当前源码比较 |

抑制不是隐藏问题，而是只显示**因**：被抑制项的底层原因就是抑制它的那一项，解决后它们会自行重新出现或消失。

`invalid_evidence` 不被 `identity_budget_exceeded` 抑制，因为产物哈希校验不依赖工作区身份。`assignment_conflict` 不被任何项抑制，因为它只比较关联来源，不依赖 Git 状态或源码身份。

### 规则族数量约束

阶段一固定为五个族。新问题优先作为既有族的 reason，或作为 `evaluation_availability` 的前置条件，不新增族。

## 14.3 各 reason 完整定义

18.2.C 要求每个 reason 具备 `why`、`clear_when` 和 `suggested_action`。本节为每个 reason 给出 severity、前置条件、触发条件、`why` 字段、`clear_when`、`suggested_action` 与所属阶段。没有对应命令的动作必须写明处理方式。

### checkpoint_problem

```yaml
missing_facts:
  阶段: 一
  severity: P0
  前置: evaluation_availability == available
  条件: 当前 workspace_state_hash 没有 facts_status = succeeded 的 Checkpoint 覆盖，
        且近期存在代码或 Agent 活动
  why: [current_workspace_state_hash, latest_checkpoint_state_hash,
        latest_checkpoint_at, changed_file_count, new_commit_count]
  clear_when: 生成覆盖当前 workspace_state_hash 的 Checkpoint
  suggested_action: agentboard checkpoint

binding_unresolved:
  阶段: 二
  severity: P1
  条件: 存在 claim_scope = criterion、criterion_revision_id 为空，
        且未被 supersede 或 retract 的 Claim
  why: [claim_id, raw_criterion_key, task_revision_id, available_criterion_keys]
  clear_when: 该 Claim 被显式 retract 或 supersede；或补充对应验收标准后重新生成 Checkpoint
  suggested_action: agentboard task revise <task_id>
  注: 必须检查所有未 supersede/retract 的 unresolved Claim，不能只看最新 Checkpoint。
      只看最新 Checkpoint 等于允许“下一次没提到就自动消失”，与 5.8 的显式撤回原则冲突。

semantic_failed:
  阶段: 二
  severity: P1
  条件: 最新 Checkpoint semantic_status = failed
  why: [checkpoint_id, semantic_error, semantic_input_hash, facts_status]
  clear_when: 对相同 semantic_input_hash 成功重试摘要
  suggested_action: agentboard checkpoint --force

semantic_missing:
  阶段: 二
  severity: P2
  条件: 最新 Checkpoint semantic_status = pending 超过配置阈值
  why: [checkpoint_id, pending_since, threshold]
  clear_when: 摘要完成，或显式放弃该轮摘要
  suggested_action: agentboard checkpoint --force
```

### verification_problem

subject 为 criterion revision。**激活条件在阶段一是 criterion 驱动**：只要当前 Task Spec Revision 中存在该 criterion 且 Task 未归档，就参与计算。

v1.1 曾写成“存在 Claim 或 Recipe 时评估”，同时又要求 `no_evidence` 必须有 Claim，导致只有 Recipe 时进入计算却没有任何 reason；而阶段一根本没有 Claim。统一为 criterion 驱动后语义只有一种，阶段一可实现。

Claim 在阶段二只影响两件事：severity 提升到 P0，以及文案改为“已声称完成，但……”。它不改变激活条件，也不单独构成清除条件——撤回 Claim 只把 severity 降回原值，`no_evidence` 本身仍然成立。

```yaml
no_recipe:
  阶段: 一（Claim 加权属阶段二）
  severity: P2；存在 asserted Claim 时提升为 P0
  前置: evaluation_availability == available
  条件: 当前 criterion revision 没有任何 Recipe Revision
  why: [criterion_key, criterion_revision_id, behavior]
  clear_when: 为该 criterion 登记 Recipe
  suggested_action: agentboard recipe create --criterion <key> -- <验证命令>

no_evidence:
  阶段: 一（Claim 加权属阶段二）
  severity: P1；存在 asserted Claim 时提升为 P0
  前置: evaluation_availability == available
  条件: 9.4 算法返回 none，含新建 Recipe Revision 后尚未执行的情况
  why: [criterion_key, current_recipe_revision_id, recipe_command, last_run_at,
        last_run_rejected]
  clear_when: 用当前 Recipe 在当前源码上验证通过
  suggested_action: agentboard verify --criterion <key>
                    若 last_run_rejected.identity_drift.caused_by_declared_artifacts 为真，
                    额外给出 procedure：把该产物加入 .gitignore 后重新 verify
  注: last_run_rejected 见 9.4“自毁式 run 的可见性”。当前 Recipe 已有完成的 run
      却仍判为 none 时必须带上它，否则用户看到“尚未执行”，会反复重跑同一条
      verify 而结果不变（18.4 的“项不可行动”）。

failing_current:
  阶段: 一
  severity: P0
  前置: evaluation_availability == available
  条件: 9.4 第 2 步选中的 run 退出码不符合 expected_exit_code
  why: [verification_id, exit_code, expected_exit_code, finished_at,
        stdout_tail_path, recipe_revision_id]
  clear_when: 修复后用当前 Recipe 在当前源码上重新验证通过
  suggested_action: agentboard verify --criterion <key>

invalid_evidence:
  阶段: 一
  severity: P0
  前置: 无。产物哈希校验不依赖工作区身份，不被 identity_budget_exceeded 抑制
  条件: 9.4 第 2 步选中的 run，current_evidence_integrity != valid；
        或该 run 的 identity_equal_before_after = false
  why: [verification_id, missing_or_mismatched_files, expected_sha256,
        actual_sha256, identity_equal_before_after]
  clear_when: 重新执行一次有效 Verification
  suggested_action: agentboard verify --criterion <key>

stale_source:
  阶段: 一
  severity: P1
  前置: evaluation_availability == available
  条件: 9.4 第 3 步命中
  why: [verification_id, evidence_source_content_identity,
        current_source_content_identity, changed_file_sample]
  clear_when: 在当前源码身份上重新验证成功
  suggested_action: agentboard verify --criterion <key>

stale_spec:
  阶段: 一
  severity: P1
  前置: evaluation_availability == available
  条件: 9.4 第 4 步命中
  why: [verification_id, evidence_criterion_revision_id,
        current_criterion_revision_id, logical_criterion_id]
  clear_when: 针对当前 criterion revision 验证成功
  suggested_action: agentboard verify --criterion <key>
```

### decision_required（阶段二）

```yaml
pending:
  阶段: 二
  severity: P0
  条件: 存在 current decision request（withdrawn_at 为空且未被 supersede），
        且没有匹配 decision_key + context_hash 的 Decision Record
  why: [decision_key, context_hash, question, options, requested_at, checkpoint_id]
  clear_when: 记录明确决策；或该请求被显式 withdraw / supersede
  suggested_action: agentboard decide <key> --choice <option> --reason <理由>
  注: 不采用“后续 Checkpoint 没有再提到该决策，因此自动关闭”。
      失效必须由 supersedes_request_id 或 withdrawn_at 这两个显式事实表达。
```

### attempt_problem

```yaml
identity_budget_exceeded:
  阶段: 一
  severity: P0
  条件: 非 ignored 的 untracked 文件数量或总字节超过身份计算预算（9.5）
  why: [observed_files, observed_bytes, limit_files, limit_bytes,
        largest_untracked_paths]
  clear_when: 将产物加入 .gitignore 或调整预算后，身份计算成功
  suggested_action: 无单一命令。处理方式：编辑 .gitignore 排除产物目录，
                    或 agentboard doctor --identity-budget 查看明细后调整配置

assignment_conflict:
  阶段: 一
  severity: P1
  前置: 无。只比较关联来源，不依赖 Git 状态或源码身份
  条件: 更高优先级的 assignment_source 指向与当前关联不同的 Task
  why: [current_task_id, current_assignment_source, current_assignment_evidence,
        candidate_task_id, candidate_assignment_source, candidate_assignment_evidence]
  clear_when: 显式确认关联
  suggested_action: agentboard task assign <task_id> --worktree <path> --reason correction

unassigned:
  阶段: 一
  severity: P1
  条件: worktree 存在代码活动但无法识别 Task；或多项来源同时匹配不同 Task
  why: [worktree_path, branch, changed_file_count, matched_candidates]
  clear_when: 创建 Task 或显式 assign
  suggested_action: agentboard task assign <task_id> --worktree <path>

orphaned:
  阶段: 二
  severity: P2
  条件: worktree 超过阈值无 Agent 活动、存在未提交修改，
        且最新 Checkpoint 的 semantic.next 为空
  why: [last_session_at, threshold, uncommitted_file_count, latest_checkpoint_id]
  clear_when: 继续工作、提交或清理修改、或显式归档
  suggested_action: 无单一命令。处理方式：继续该 worktree 的工作，
                    或提交/清理后 git worktree remove，并确认归档
  注: 依赖 semantic.next。阶段一所有 Checkpoint 都是 facts-only，
      会把“没有语义层”误判为“没有下一步”，因此整体属于阶段二。
      “显式归档”所需的 CLI 与 attempts 归档字段一并在阶段二定义。
```

`orphaned` 是唯一使用时间阈值的 reason。它不违反 14.6 的“仅因为存在时间较长就判定异常”，因为触发条件同时要求存在未提交修改且没有下一步——时间只是其中一个合取项。阈值必须在配置中显式声明，并在 `why` 中显示实际值。

### repository_problem

```yaml
git_scan_failed:
  阶段: 一
  severity: P0
  条件: 关键 Git 命令失败或输出无法解析
  why: [command, exit_code, stderr_tail, repo_id]
  clear_when: 下次扫描成功
  suggested_action: agentboard doctor
```

## 14.4 输出结构

每项输出：

```yaml
rule_family: checkpoint_problem
reason: missing_facts
severity: P0
phase: 1
attention_key: checkpoint_problem:attempt:repo_abc:/project-wt/TASK-142
subject:
  repo_id: repo_abc
  worktree_path: /project-wt/TASK-142
evaluation_availability: available
message: 当前代码变化没有结构化交接
why:
  current_workspace_state_hash: abc
  latest_checkpoint_state_hash: def
  latest_checkpoint_at: 2026-08-22T18:03:00+09:00
  changed_file_count: 7
  new_commit_count: 2
clear_when:
  - 生成覆盖当前 workspace_state_hash 的 Checkpoint
suggested_action:
  command: agentboard checkpoint
```

`suggested_action` 没有单一命令时，必须给出 `procedure` 字段说明处理方式，不允许留空：

```yaml
reason: identity_budget_exceeded
suggested_action:
  procedure: 编辑 .gitignore 排除产物目录，或调整 identity budget 配置
  inspect_command: agentboard doctor --identity-budget
```

## 14.5 规则观测

每次计算后，若 `output_hash` 与最近一次记录不同，写入一条 `attention_observations`（见 8.3）。只在变化时写入。

一条记录保存的是**整份 Queue 的快照**，不是单个事项。因此不能说“一条记录对应某一项的出现或消失”，也不能用相邻两条记录的时间差直接当作某一项的持续时长——相邻变化可能来自完全不同的 Attention。

指标计算必须按 `attention_key` 对相邻快照做 diff：

```text
对相邻两份 output_json：
  出现 = 后一份有、前一份没有的 attention_key
  更新 = 两份都有但 reason 或 why 不同的 attention_key
  消失 = 前一份有、后一份没有的 attention_key
每个 key 的持续时长 = 其消失时刻 - 其出现时刻
```

`input_state_hash` 必须覆盖本轮判定实际消费掉的全部输入：

```text
attempt 层    worktree、task 关联与来源、evaluation_availability、workspace_state_hash
Checkpoint    覆盖当前 workspace_state_hash 的 Checkpoint
criterion 层  criterion revision 与 sha、当前 Recipe revision
Verification  该 criterion 的全部 run（id、kind、recipe、退出码、源码身份摘要）
证据          所选 run 的 current_evidence_integrity
```

只放 attempt 层字段是不够的：`verify` 之后 attempt 层完全没变，哈希却必须变，否则"输入变化"与"相同输入产生不同输出"分不开——而区分这两者正是本字段存在的唯一理由。证据完整性也必须进入哈希：产物被删除时 attempt 与 run 行都没变，只有它会变。

即便如此，`input_state_hash` 只标识输入，**不能单独证明某项是 Ghost Attention**。Ghost 判定仍需规则测试，或保存可复现的输入快照后重放。

## 14.6 不允许的 Attention

禁止生成：

- 没有依据的“可能有风险”；
- 没有 clear condition 的提醒；
- 用户无法采取动作的提示；
- 仅因为存在时间较长就判定异常；
- 同一事实的重复项；
- 同一 `(rule_family, subject_key)` 的多项。

# 15. `status` 与静态报告

## 15.1 终端默认输出

```text
AgentBoard — project-x
main: 82cd991
worktrees: 4 | recent sessions: 2 | attention: 4

NEEDS ATTENTION

P0  TASK-142  /project-wt/TASK-142
    checkpoint_problem / missing_facts
    Agent 已停止，但当前代码没有交接
    HEAD: 92bc801, dirty: 7 files
    Clear: agentboard checkpoint

P0  TASK-151  /project-wt/TASK-151
    verification_problem / no_evidence
    AC-3 被声称完成，但已批准的检查尚未在当前源码上执行
    Clear: agentboard verify --criterion AC-3

P1  TASK-137  /project-wt/TASK-137
    verification_problem / stale_source
    已批准的检查通过时的源码与当前不一致
    evidence source: 92bc801
    current source:  a12de90

P1  TASK-148  /project-wt/TASK-148
    decision_required / pending
    等待人工决策：是否删除旧 SessionManager 接口
```

每个 `(rule_family, subject)` 只出现一行，且已按 14.2 执行跨族抑制。用户可见文案不使用 `verified`，改为“已批准的检查……”。

标题行使用 `recent sessions` 而不是 `active sessions`：阶段一只接 `Stop` 与 `SessionEnd`，没有心跳事件，系统只能知道“最近有过会话活动”，无法确认某个 Session 此刻仍在运行。

## 15.2 `--all` 输出

除 Attention 外，显示：

- Task goal；
- 当前 worktree/branch/HEAD；
- 最近 Checkpoint；
- completed/current/next；
- acceptance 派生视图；
- Verification 证据（含 `ad_hoc` 记录，明确标注不参与推导）；
- Commit 列表；
- 当前 dirty 文件摘要。

## 15.3 静态 HTML 页面

`report` 与静态 HTML 不影响核心状态推导是否有效。正因如此它可以先于阶段二其余能力实现：它不参与任何判定，页面上每个结论都在生成时由规则现算。

只需要四块：

1. **需要关注**：默认首页；
2. **活跃 Attempt**：按 worktree 展示最近交接；
3. **验收与验证**：Claim、current、stale、invalid；
4. **Git 现场**：worktree、branch、ahead/behind、dirty、last commit。

不做实时刷新。重新运行 `agentboard report` 即可生成最新报告。

阶段一没有 Claim 与语义层，因此第 3 块没有 Claim 列。页面必须**显式列出当前阶段缺席的内容**：空栏会被读成“没有人声称完成”，而实际含义是“这一层还没有采集”。同理，阶段二仍然没有 Session 心跳，页面不能显示“正在运行”。

## 15.4 数据快照

`data.json` 是报告时刻的只读快照，用于调试和灾难恢复，不是新的业务真源。

全文统一使用 `data.json` 这一个名称，20.2 中原先出现的 `snapshot.json` 指的是同一文件。

# 16. Hook 与 Git 扫描接入

## 16.1 接入原则

```text
Provider Hook = 低延迟增量信号
Git CLI Scan  = 跨工具的最终校准
```

Hook 可能被禁用、版本变化或遗漏某些外部操作，因此不能单独承担事实发现。

## 16.2 阶段一实际启用的事件

阶段一选择用户实际使用最多的一个 Provider，**只启用两个事件**：

```text
Stop
SessionEnd
```

两者都只触发 facts 采集，不调用 LLM。理由见 6.1：阶段一要验证的假设 A 是“Agent 停止时能自动留下事实记录”，一个 Provider 的两个事件足以证伪或证实它。

阶段一因此**观测不到 Session 的开始与存活**：没有 `SessionStart`，也没有心跳。`status` 只能显示“最近有过会话活动”，见 15.1。

## 16.3 阶段二候选事件

下列事件属于阶段二，阶段一不安装、不解析：

| 事件 | 用途 | 阶段 |
|---|---|---|
| `SessionStart` | Session 存活与 `active sessions` 显示 | 二 |
| `StopFailure`（Claude Code） | 异常停止的缺失交接线索 | 二 |
| `PostToolUse` | 更新活动时间和命令线索，不调用 LLM | 二 |
| `WorktreeCreate` / `WorktreeRemove`（Claude Code） | worktree 快速信号 | 二 |
| `prepare-commit-msg` / `commit-msg`（Git） | Commit trailer 注入 | 二 |

## 16.4 Provider 接入说明

Stop 提供会话、cwd、turn 和最后消息等上下文时，传给 `agentboard checkpoint`。具体字段和事件名称通过 provider adapter 隔离，不进入核心数据模型。

Claude 自身管理的 worktree 事件不能代表所有手工或其他工具创建的 worktree，因此即使在阶段二启用后仍需 Git 扫描。

两个已实现的适配器差异很大，正好界定适配层的职责：

| | Claude Code | Codex |
|---|---|---|
| 配置位置 | 仓库内 `.claude/settings.local.json` | 全局 `~/.codex/config.toml` |
| 事件粒度 | 分事件（Stop / SessionEnd / SessionStart / …） | 只有一个 `notify` 程序，turn 结束时调用 |
| payload 传递 | stdin JSON | argv JSON |
| 会话标识 | `session_id` | `turn-id` |
| 最后消息 | `last_assistant_message` | `last-assistant-message` |

Hook 命令写的是本机可执行文件的绝对路径，因此必须装在**本机私有、不入库**的那一层（Claude Code 的 `settings.local.json`）。装进共享配置会让其他机器上的会话每次退出都报错。

Codex 只允许**一个** `notify` 程序。已经配置过其他程序时**不得覆盖**——覆盖等于静默拆掉用户已有的集成。此时应打印转发脚本的写法，由用户决定。

`notify` 是**顶层键**，写入位置不能是“追加到文件末尾”：TOML 的键属于它前面最近的表头，配置文件若以 `[features]` 之类结尾，追加进去的就成了 `features.notify`，Codex 读不到，而安装还会报成功。顶层键必须插在第一个表头之前；同理，判断“是否已有 notify”也只能在第一个表头之前的区域里找。

会话标识用 `thread-id`，不是 `turn-id`。后者只标识一轮，用它当 Session 会让同一会话的每一轮都算成一个新 Session，`recent sessions`、Session 关联与 `Agent-Session` trailer 全部失真。

安装动作必须可重复且幂等：重装前先摘掉自己写的全部条目，否则阶段间切换会残留上一阶段的事件；只删自己写的条目，别人配置的 Hook 原样保留。

## 16.5 Hook 处理要求

- Hook 脚本只做快速采集和排队；
- 不阻塞主 Agent 的正常退出；
- LLM 摘要调用独立执行；
- 任何失败写入**可持久化**的诊断记录。只写 stderr 不够：Hook 的失败会随终端一起消失，而失败原因恰恰可能是数据库不可用，此时诊断也写不进数据库。因此失败记录落到独立的日志文件，并由 `doctor` 汇报；
- 不把 transcript 格式当成稳定 API；
- 适配器按 provider 版本测试。

## 16.6 Git 扫描触发

MVP 不需要常驻 daemon。以下时机扫描：

- `checkpoint`；
- `verify` 前后；
- `status`；
- `report`；
- Hook 收到关键事件时。

# 17. 端到端工作流

## 17.1 新任务开始

```text
1. 在目标 worktree 执行 agentboard task create
2. 写入 Task Spec Revision 和行为验收标准
3. 系统自动关联当前 canonical worktree path
4. 为每条验收标准执行 agentboard recipe create 登记验证方式
5. 后续 Agent Session 通过 cwd 自动关联
```

第 4 步可以延后，但在 `verify` 之前必须完成。未登记时该 criterion 显示 `verification_problem / no_recipe`。

## 17.2 Agent 完成一轮

```text
1. Stop Hook 触发 checkpoint
2. Git facts 立即落库，facts_status = succeeded
3. （阶段二）独立摘要器生成 semantic summary
4. （阶段二）提取 Claim、Decision Request、next
5. status 重新推导 Attention
```

阶段一到第 2 步为止，`semantic_status = not_requested`，不产生语义失败项。

## 17.3 验收标准尚未验证（阶段一）

阶段一没有 Claim，Verification Attention 由 criterion 驱动：

```text
task create 写入 AC-1 / AC-2 / AC-3
        ↓
AC-2 尚未登记 Recipe
        ↓
Attention: verification_problem / no_recipe (P2)
        ↓
agentboard recipe create --criterion AC-2 -- <命令>
        ↓
Attention: verification_problem / no_evidence (P1)
```

## 17.4 Agent 声称完成（阶段二）

```text
Checkpoint semantic: AC-2 completed
        ↓
criterion key 解析为 criterion_revision_id
        ↓
Claim (asserted) 存在
        ↓
无当前 recipe 类型 Verification
        ↓
Attention: verification_problem / no_evidence，severity 提升为 P0
           文案改为“已声称完成，但未验证”
```

若 key 解析失败：

```text
Attention: checkpoint_problem / binding_unresolved
```

撤回 Claim 只把 severity 降回 P1，不会让 `no_evidence` 消失。

## 17.5 执行验证

```text
agentboard verify --criterion AC-2
        ↓
执行 current_recipe(acr_018) = VR-AC2-2
        ↓
证据封装完整，退出码符合预期，源码身份未变化
        ↓
9.4 第 2 步选中本次 run
        ↓
AC-2 verification = passing_current
        ↓
verification_problem 消失
```

即使此前存在失败或损坏的历史 run，本次成功也会立即使该项消失：9.4 只对选中的最新一次 run 判断结果。

## 17.6 代码继续变化

```text
Source Content Identity 变化
        ↓
旧 Verification 不再匹配
        ↓
AC-2 verification = stale_source
        ↓
Attention: verification_problem / stale_source（同一 attention_key，reason 更新）
```

## 17.7 Agent 异常停止

```text
StopFailure / 无 Stop + Git 状态变化
        ↓
没有覆盖当前 workspace_state_hash 且 facts_status = succeeded 的 Checkpoint
        ↓
Attention: checkpoint_problem / missing_facts
```

## 17.8 未跟踪产物堆积

```text
构建产物未加入 .gitignore
        ↓
非 ignored untracked 超过身份计算预算
        ↓
停止内容哈希，不生成截断身份
        ↓
evaluation_availability = source_identity_unavailable
        ↓
Attention: attempt_problem / identity_budget_exceeded
        ↓
抑制 checkpoint_problem / missing_facts
抑制 verification_problem 中除 invalid_evidence 外的全部 reason
```

Queue 中只出现一项，即真正的原因。

## 17.9 Recipe 更新

```text
agentboard recipe create --criterion AC-2 -- <新命令>
        ↓
current_recipe(acr_018) 变为 VR-AC2-3
        ↓
VR-AC2-2 的成功记录退出候选集
        ↓
AC-2 verification = none
        ↓
Attention: verification_problem / no_evidence
```

不引入 `stale_recipe`：用户需要做的动作与从未验证过时相同。

## 17.10 人工决策

```text
Checkpoint 提取 Decision Request
        ↓
Attention: decision_required / pending
        ↓
agentboard decide ...
        ↓
匹配 decision_key + context hash 的 Decision Record 存在
        ↓
Attention 自动消失
```

# 18. 行为验收与两周试用标准

## 18.1 核心端到端验收

### 场景 1：缺失交接可发现、可消除；facts 与 semantic 分层

```text
Given Agent 修改了代码且没有覆盖当前 workspace_state_hash 的 Checkpoint
When  执行 agentboard status
Then  出现 checkpoint_problem / missing_facts
When  Stop Hook 或 agentboard checkpoint 成功写入 facts
Then  下一次 status 中该项消失

Given 阶段一（semantic_status = not_requested）
Then  不出现任何 semantic 相关 reason

Given 阶段二且 semantic_status = failed
Then  出现 checkpoint_problem / semantic_failed
And   不同时出现 missing_facts
```

### 场景 2：Agent 自报不会变成通过；key 绑定失败可见（阶段二）

本场景依赖 Claim，而 Claim 由语义摘要提取，阶段一不存在。因此整场移入阶段二。阶段一对核心承诺的验收由场景 3 第三段完成。

```text
Given Checkpoint 声称 AC-2 完成
And   AC-2 已登记 Recipe 但没有 Verification Record
Then  显示 verification_problem / no_evidence，severity 为 P0
And   文案为“已声称完成，但已批准的检查尚未在当前源码上执行”
When  后续 Checkpoint 产生 claim_type = retracted 的撤回
Then  severity 降回 P1，文案恢复为未验证
And   该项不消失（Recipe 仍在，仍然没有证据）

Given Checkpoint 声称 AC-9 完成，而当前 Task Revision 不存在 AC-9
Then  保留原始 Claim 与 raw_criterion_key
And   显示 checkpoint_problem / binding_unresolved
And   该 Claim 不被静默丢弃，也不写入 NULL 而失去原始 key
When  生成一个不再提到 AC-9 的新 Checkpoint
Then  该项仍然存在（缺席不等于撤回）
When  产生显式 retract 或 supersede 记录
Then  该项消失
```

### 场景 3：只有已批准的 Recipe 才能形成 passing_current

```text
Given AC-2 尚未登记 Recipe
Then  显示 verification_problem / no_recipe
When  执行 agentboard verify --criterion AC-2
Then  命令失败并提示 recipe create
And   不退化为临时执行

Given AC-2 已登记 Recipe
When  agentboard verify --criterion AC-2 在当前源码上退出码符合预期且证据完整
Then  AC-2 为 passing_current
And   verification_problem 消失

Given 执行 agentboard verify --criterion AC-2 --ad-hoc -- true
Then  结果为 ad_hoc_evidence
And   AC-2 不会成为 passing_current
And   verification_problem 不消失
```

第三段是阶段一对核心承诺的验收：任意退出码为 0 的命令都不能使验收标准变成通过。

### 场景 4：源码变化使验证过期

```text
Given AC-2 当前验证有效
When  HEAD 或工作区内容改变（Source Content Identity 变化）
Then  passing_current 不再成立
And   出现 verification_problem / stale_source
And   attention_key 与此前的 verification_problem 相同，不新增第二项
```

### 场景 5：规格变化使旧证据失效

```text
Given AC-2 revision 1 已验证
When  创建 AC-2 revision 2
Then  revision 1 证据不能验证 revision 2
And   出现 verification_problem / no_recipe
      （新 revision 尚未登记 Recipe；9.4 第 1 步先于 stale_spec 命中）
When  为 revision 2 登记 Recipe
Then  出现 verification_problem / stale_spec
When  用新 Recipe 在当前源码上验证通过
Then  AC-2 为 passing_current
```

v1.2 的场景 5 要求修订后立即出现 `stale_spec`，与 9.4 的算法顺序矛盾：新 criterion revision 没有 Recipe，第 1 步就返回 `no_recipe`。按算法修正后更可行动——用户先要被告知"新规格还没有检查方式"，而不是"旧证据过期了"。

### 场景 6：证据完整性受损可见

```text
Given Verification manifest 对应产物被删除或篡改
When  status 重新校验
Then  出现 verification_problem / invalid_evidence
And   同一 criterion 不同时出现 stale_source 或 no_evidence
```

### 场景 7：未关联现场可见；关联冲突可纠正

```text
Given 一个 worktree 有代码活动但无法识别 Task
When  status
Then  显示 attempt_problem / unassigned，而不是静默归到错误任务

Given 该 worktree 已被自动关联到错误的 Task
And   更高优先级来源指向另一个 Task
Then  显示 attempt_problem / assignment_conflict，并在 why 中给出双方证据
When  执行 agentboard task assign TASK-142 --reason correction
Then  该项消失
And   历史 Checkpoint 的 task_id / task_revision_id 不被改写
```

### 场景 8：Attention 不产生幽灵项

```text
Given 底层问题已经通过真实动作解决
When  重新扫描
Then  对应 Attention 必须消失或更新

Given 同一事实同时满足同一规则族的多个 reason
Then  只输出优先级最高的一项
```

### 场景 9：源码身份计算超限时失败可见

```text
Given worktree 中非 ignored 的 untracked 文件超过身份计算预算
When  执行 status、checkpoint 或 verify
Then  命令在限定时间内停止内容哈希
And   显示实际数量、大小和预算
And   不生成截断的源码身份
And   Checkpoint 仍可保存 Git facts，但 workspace_state_hash 为空
And   Verification 不得成为 passing_current
And   不显示 checkpoint_problem / missing_facts
And   不显示 verification_problem / stale_source
And   只显示 attempt_problem / identity_budget_exceeded
When  产物被加入 .gitignore
Then  身份计算恢复，被抑制的项按真实情况重新出现或不出现
```

### 场景 10：历史失败不支配当前状态

```text
Given AC-2 第一次 verify 退出码非 0
Then  显示 verification_problem / failing_current
When  修复后第二次 verify 在同一源码身份上通过
Then  AC-2 为 passing_current
And   verification_problem 消失
And   第一次的失败记录仍可在 status --all 中看到

Given AC-2 某次 verify 的产物被删除
Then  显示 verification_problem / invalid_evidence
When  重新执行一次完整有效的 verify
Then  AC-2 为 passing_current
And   invalid_evidence 消失
```

本场景直接验收 9.4“先选记录、再判结果”的算法。用 `any()` 扫描全部历史的实现会在此失败。

### 场景 11：Recipe 更新使旧证据退出当前判定

```text
Given AC-2 在 Recipe VR-AC2-2 上 passing_current
When  执行 recipe create 产生 VR-AC2-3
Then  current_recipe 变为 VR-AC2-3
And   AC-2 不再是 passing_current
And   显示 verification_problem / no_evidence
And   不出现名为 stale_recipe 的状态
When  用 VR-AC2-3 验证通过
Then  AC-2 恢复为 passing_current
```

### 场景 12：Git 扫描失败时只显示原因

```text
Given 关键 Git 命令失败
Then  显示 repository_problem / git_scan_failed
And   不显示 checkpoint_problem 任何 reason
And   不显示 verification_problem 任何 reason
And   不显示 attempt_problem 中除 assignment_conflict 外的 reason
When  下次扫描成功
Then  被抑制的项按真实情况重新出现或不出现
```

### 场景 13：产物未被 .gitignore 排除时，失败原因可见且可处理

```text
Given Recipe 声明 --artifact junit.json，且该路径未被 .gitignore 排除
When  执行 agentboard recipe create
Then  登记成功
And   警告该产物未被 ignore，并说明会导致 invalid_evidence

When  执行 agentboard verify --criterion AC-2
Then  identity_equal_before_after 为 false
And   输出中列出新增的未跟踪文件 junit.json
And   给出“加入 .gitignore 后重新 verify”的处理方式

When  执行 agentboard status
Then  该 criterion 显示 verification_problem / no_evidence
And   why.last_run_rejected.reason 为 identity_changed_during_run
And   why.last_run_rejected.identity_drift.caused_by_declared_artifacts 为 true
And   suggested_action 含指向 .gitignore 的 procedure
And   不出现“尚未执行”这类无法据以行动的表述

When  把 junit.json 加入 .gitignore 后重新 verify
Then  AC-2 为 passing_current
And   verification_problem 消失
```

本场景同时验收 9.2 的组合效应说明、9.4 的自毁式 run 可见性、11.3 的 `identity_drift` 与 13.5 的登记时检查。

### 场景 14：执行未真正完成时不得判为通过

```text
Given Recipe 声明了产物，但命令执行后并未生成该产物
When  执行 agentboard verify
Then  结果不得为 passing_current
And   显示 verification_problem / invalid_evidence
And   why 指出是哪个声明产物没有被采集到

Given Recipe 的命令不存在，进程根本没有启动
When  执行 agentboard verify
Then  结果不得为 passing_current

Given 命令被信号终止
When  执行 agentboard verify
Then  结果不得为 passing_current

Given 尝试把期望退出码登记为负数
When  执行 agentboard recipe create --expect-exit -1
Then  命令被拒绝并说明理由
```

不变量：**`passing_current` 要求这次执行真的发生过、真的跑完了、且 Recipe 声明的证据齐备。**退出码相等不足以证明这三件事——进程未启动或被信号终止时退出码只是占位值，缺失的产物也不会出现在 manifest 里。

### 场景 15：同一 Task 的多个 Attempt 互不覆盖

```text
Given 同一个 Task 与 criterion revision 关联到两个 worktree
And   两个 worktree 各自处于不同的验证状态
When  执行 agentboard status
Then  Queue 中同时保留两项，各自指向自己的 worktree
And   两项的 attention_key 不同

When  在其中一个 worktree 执行 agentboard verify
Then  输出只引用该 worktree 对应的结论
And   不引用另一个 worktree 的状态
```

不变量：**Verification 是针对每个 worktree 的当前源码计算的，因此结论的主体是 (attempt, criterion revision)，不是 criterion revision。**任何以 criterion 为唯一主体的收敛都会静默丢弃一个真实结论。

### 场景 16：并发 Checkpoint 不静默丢记录

```text
Given 多个进程同时触发 checkpoint（多个 Agent 同时停止）
When  全部执行完毕
Then  所有命令都成功
And   写入的 Checkpoint 数量与触发次数一致
And   不出现 database is locked

Given Hook 执行过程中确实发生了失败
Then  Agent 的正常退出不受影响
And   agentboard doctor 能从 hook-failures.log 报告该失败
```

不变量：**无静默丢失、记录数一致、失败可见。**并发数由测试配置决定（当前回归测试用 24 个并发进程作为参考规模），规格不把某个具体并发数定义为产品保证。

### P1 级约束的覆盖对照

以下约束不单独成场景，作为上述场景的子断言或由回归测试覆盖，避免第 18 章退化成测试用例目录：

| 约束 | 出处 | 覆盖位置 |
|---|---|---|
| `expected_exit_code` 禁止为负 | 11.1 | 场景 14 |
| `artifacts` 禁止绝对路径与 `..` | 11.1 | 回归测试 |
| 产物的 ignore 检查与漂移归因相对 Recipe 的 `cwd` | 11.3、13.5 | 场景 13 的变体，回归测试 |
| `input_state_hash` 覆盖判定消费的全部输入 | 14.5 | 回归测试 |
| `metrics --since` 同时约束 Checkpoint 计数 | 18.2 | 回归测试 |
| Hook 分母按 `cwd` 前缀归属并含已删除 worktree | 18.2 | 回归测试 |

对应关系是固定的：

```text
产品不变量 → 第 18 章验收场景 → 自动化回归测试
```

## 18.2 两周试用核心指标

指标必须按阶段拆分。阶段一不生成 semantic，无法回答“下一步是什么”和“哪些决策阻塞后续”；用完整指标衡量阶段一，会因尚未实现的阶段二能力得出“失败”的结论。

### 阶段一指标

| 指标 | 定义 | 目标 |
|---|---|---|
| Hook 触发率 | Agent 会话结束次数中，成功触发 checkpoint 的比例 | 尽可能接近 1；显著低于 1 说明假设 A 不成立 |
| facts 覆盖率 | 存在代码活动的 worktree 中，当前 `workspace_state_hash` 被 facts 覆盖的比例 | 高，且 `missing_facts` 能在一次 `checkpoint` 后消除 |
| Verification 状态正确率 | 人工抽查 `passing_current` / `stale_source` / `failing_current` 判定是否与实际相符 | 无错判 |
| Ghost Attention | 见 B | 0 |
| 可行动率 | 见 C | 100% |
| Queue 信任度 | 见 E | 不出现习惯性跳过 |

### 跨阶段的前提：rule_version 必须一致

指标只在**同一套规则**下可比。窗口内出现多个 `rule_version` 时，生命周期与可行动率跨越了一次规则变更，必须给出警告而不是照常出数——阶段切换会改变 Queue 的输出，把切换前后的观测混在一起算，得到的存活时长与可行动率都不表示任何东西。

### 阶段二指标

| 指标 | 定义 |
|---|---|
| 上下文恢复时间 | 见 A |
| next / blocker / decision 完整率 | 语义摘要中三个字段非空且可执行的比例 |
| 手工回看对话频率 | 见 D |

“完整率”里只有**非空率**能由程序算出。“可执行”无法自动判断：一句无意义的 `next` 同样非空。因此程序输出必须明确标注它报的是非空率，不能把两者混为一谈——这与 18.2 开头“不为凑满指标而编数字”是同一条原则。

摘要的成败分布（`succeeded` / `failed` / `deduplicated` / `pending`）同样可测，且是判断旁路摘要器是否可用的第一手数据。

### A. 上下文恢复时间（阶段二）

用户打开 `status` 或报告后，能否快速回答：

- 最近谁停止了；
- 做了什么；
- 下一步是什么；
- 哪些结果不可信；
- 哪些决策阻塞后续。

阶段一的 facts-only Checkpoint 只能回答分支、文件、提交和验证记录，因此本指标不用于阶段一。

### B. Ghost Attention

定义：底层谓词已经为 false，但 Queue 仍显示旧项。

目标：

```text
ghost attention = 0
```

单次判定由端到端测试完成，不依赖历史记录：

```text
当前谓词为 false 且当前 Queue 仍然输出该项 → Ghost Attention
```

但两周试用期间要统计发生次数、持续时长和规则分布，需要 8.3 的 `attention_observations`。该表只在输出变化时写入，是一份 Queue 快照变更日志。

统计方式见 14.5：必须按 `attention_key` 对相邻快照做 diff，分别计算每个 key 的出现、更新和消失时刻。**不能**用相邻两条记录的时间差直接当作某一项的持续时长——相邻变化可能来自完全不同的 Attention。

`input_state_hash` 与 `rule_version` 必须一并记录，否则无法区分：输入事实变化、规则版本变化、相同输入产生了不同输出。但 `input_state_hash` 只标识输入，不能单独证明某项是 Ghost Attention；Ghost 判定仍需规则测试，或保存可复现的输入快照后重放。

### C. 可行动率

每个 Attention 是否同时具备 why、clear_when 和 suggested_action。

目标：五个规则族的每个 reason 100%。规则族合并不减少这一要求：每个 reason 仍需单独定义三项。

### D. 手工回看对话频率（阶段二）

若用户仍频繁打开 Codex/Claude 长对话才能确认进度，Checkpoint 未解决问题。

阶段一必然需要回看对话来获取语义，因此本指标不用于阶段一。

### E. Queue 信任度

若用户开始默认忽略某类项，说明误报、重复或不可行动问题已经使产品失效。

## 18.3 允许长期存在的项

真实外部阻塞可以长期存在，例如等待服务端决策。它不是幽灵项，但必须：

- 原因仍成立；
- context hash 未变化；
- clear condition 明确；
- 有负责人或下一动作。

## 18.4 产品失效条件

两周后出现以下任一现象，应优先修规则而不是扩展新功能：

- 已解决项长期不消失；
- 相同事实反复产生重复 Attention；
- 大量项没有明确消除条件；
- 用户习惯性跳过 Queue；
- 用户仍主要依赖记忆和对话历史安排工作；
- `passing_current` 仍可由 Agent 自报或临时命令获得；
- 用户把 `passing_current` 理解为“验收标准已满足”，说明 7.6 的文案没有生效；
- 报告展示很多内容，但没有帮助决定下一步。

# 19. 实施计划

## 19.1 修订顺序

v1.1 的文档修订按三轮进行，避免 Schema 先于产品承诺固化：

```text
第一轮：文字与定义
  威胁模型、Verification 产品承诺、passing_current 精确定义、
  “可重新执行不保证结果相同”、阶段边界、两个哈希改名

第二轮：行为验收
  场景 1 分层、场景 2 绑定失败、场景 3 已批准 Recipe、
  场景 7 关联冲突与纠正、新增场景 9

第三轮：最小 Schema 与规则族
```

## 19.2 阶段一实现顺序（5 天，已完成）

### 第 1 天：仓库发现与数据层

- repo_id；
- SQLite schema（含 recipe、attention_observations）；
- worktree/status 扫描；
- Task Spec Revision 与 acceptance_criterion_revisions 同事务写入。

### 第 2 天：源码身份与预算

- Source Content Identity / Workspace Context Identity；
- `workspace_state_hash`；
- untracked manifest（仅 Git 报告的非 ignored 文件）；
- 身份计算预算与 `workspace_identity_status: unavailable`。

### 第 3 天：Checkpoint facts 与 Hook

- 一个 Provider 的 Stop / SessionEnd Hook；
- facts 采集与 `facts_status`；
- `task_id / task_revision_id` 固化；
- `semantic_status = not_requested`。

### 第 4 天：Recipe 与 Verification

- `recipe create`；
- 命令执行包装、stdout/stderr、artifact manifest；
- os / architecture；
- `identity_equal_before_after`、`identity_drift` 与完整性校验；
- `recipe create` 的 `git check-ignore` 产物检查；
- `run_kind = recipe | ad_hoc`。

### 第 5 天：派生规则与终端输出

- `evaluation_availability`；
- 9.4 的选择算法（先选记录、再判结果）；
- `current_evidence_integrity` 动态校验；
- 五个规则族、族内顺序与跨族抑制；
- 每个 reason 的 severity / why / clear_when / suggested_action；
- `attention_key` 与 `attention_observations` 变更写入；
- `status`。

### 端到端测试

- 临时 Git 仓库；
- 多 worktree；
- 第 18 章阶段一场景：1（facts 部分）、3–16；
- 场景 9 需要构造超预算的 untracked 目录；
- 场景 10 需要构造“先失败后成功”和“先损坏后重建”两条序列；
- 阶段一试用基线。

阶段二场景：1（semantic 部分）、2。

## 19.3 阶段二实现顺序（已完成，默认关闭）

```text
LLM 语义摘要与 semantic_input_hash 去重
Claim（asserted / retracted、key 绑定、binding_unresolved）
Decision Request / Record（含 supersedes_request_id、withdrawn_at）
attempt_problem / orphaned 与归档 CLI
report / data.json / 静态 HTML
第二个 Provider Adapter，以及 SessionStart / StopFailure / PostToolUse
Commit trailer 注入与解析
```

实现完成不等于生效。阶段二规则由 6.6 的开关控制，默认关闭，等阶段一试用给出结论后再打开。“实现了且有测试”与“在真实使用中被证明可信”是两件事，18.2 的指标只能回答后者。

## 19.4 测试策略

- 规则单元测试，覆盖族内顺序与跨族抑制；
- **派生算法回归测试**：先失败后成功、先损坏后重建、Recipe 换版三条序列，断言历史记录不支配当前状态；
- 使用真实 Git CLI 的集成测试；
- Evidence 哈希篡改测试（验证读取的是 `current_evidence_integrity` 而非 `capture_integrity_status`）；
- 身份预算超限测试，含“不生成截断哈希”与“抑制下游项”两条断言；
- 产物未 ignore 的回归测试：登记警告、verify 漂移说明、no_evidence 的 last_run_rejected；
- 并发 Checkpoint 测试：全部成功、记录数一致、无 database is locked；
- P1 约束回归：产物路径校验、`input_state_hash` 覆盖面、metrics 窗口与分母口径；
- Hook fixture 测试；
- Claim key 绑定失败测试（阶段二）；
- 阶段切换测试：阶段一下不得出现任何阶段二的项，`rule_version` 随阶段变化；
- schema 迁移测试：把库退回 v1 后打开，既有 Checkpoint 一条不少；
- 摘要器 fixture 测试：用可预期输出的外部命令，不依赖真实模型，也不在测试里发网络请求；
- 最重要的是第 18 章的端到端行为测试。

# 20. 风险、约束、已知缺口与后续决策

## 20.1 Worktree 路径身份限制

v1 选择路径作为 Attempt 唯一键，换取简单和零 attach。代价是：

- `git worktree move` 会被视为新路径；
- 路径被另一个 Task 复用时可能混淆历史；
- 跨机器绝对路径不同。

两周试用约束：不复用同一路径推进不同 Task；路径移动时明确记录或重新初始化。若实际频繁触发，再引入内部 Attempt ID 或 worktree generation，不提前设计。

## 20.2 SQLite 丢失

Commit trailer 只能恢复已提交关联，不能恢复任务目标、未提交交接和失败验证。

缓解：

- 稳定数据目录；
- WAL；
- 定期备份；
- `report` 生成 `data.json` 快照（阶段二）；
- `doctor` 执行完整性检查。

## 20.3 LLM 摘要错误

Checkpoint 的 `facts_status` 与 `semantic_status` 必须分开存储和显示。摘要不得覆盖 Git 事实，也不得直接产生 `passing_current`。

阶段一不接 LLM，本风险在阶段二才实际发生；阶段一的作用是先确认 facts 层与 Attention 规则可信。

## 20.4 Hook 版本变化

Hook 事件和字段可能随工具版本演进。通过 provider adapter、fixture 和 `doctor` 隔离；核心模型只依赖统一输入，不依赖某个供应商事件名。

## 20.5 旁路命令绕过 Verification

Agent 可以直接执行测试，但那只能作为命令线索或 Claim，不能形成 `passing_current`。`verify --ad-hoc` 产生的证据同样不参与推导。

引导手段：项目提示、`verification_problem / no_recipe` 与 `no_evidence` 两个 reason 直接给出 `recipe create` 与 `verify` 命令。

按 7.9 的威胁模型，这里防的是遗忘和图省事，不是刻意绕过。

## 20.6 后续是否进入 Git

两周后根据真实使用决定：

- 哪些 Task Spec 字段稳定到值得导出；
- 是否需要只读 `.agentboard/specs/`；
- 是否需要 Commit 之外的 append-only 事件文件。

## 20.7 后续候选能力

只有 MVP 证明有效后，再评估独立 Attempt ID、分支/依赖 DAG、Agent 启动器、实时服务、多用户协作、PR/CI 集成、增量验证失效分析，以及自动推荐工作顺序。

## 20.8 已知缺口清单

按 v1.1 的收敛原则，以下内容没有对应的阶段一验收场景，明确不进入阶段一 Schema 或运行规则。列在这里是为了记录“已知道且已选择不做”，不是遗漏。

新增“状态”列：**已关闭**表示该缺口已随某个阶段实现补上，条目保留而不删除——“曾经知道且选择不做”本身是需要保留的记录。

| 缺口 | 状态 | 现状与理由 | 触发重新评估的信号 |
|---|---|---|---|
| Recipe 退役而不替换 | 开放 | 只有 `supersedes_recipe_id`，没有 `retires_recipe_id`。Criterion Revision 变化后旧 Recipe 本来就不再适用 | 出现“某检查方式作废但 criterion 不变”的真实场景 |
| `source_scope`（局部失效范围） | 开放 | 阶段一保守策略：任意源码变化都使证据过期 | README 或无关模块变化导致大量 `stale_source`，用户开始忽略该项 |
| 运行时版本、依赖锁、环境配置指纹 | 开放 | 只记录 `os` 与 `architecture`。筛选哪些环境变量、如何识别密钥是一个子系统 | 出现同源码同命令结果不一致且无法解释的情况 |
| 主动伪造的防御边界 | 开放 | 见 7.9。需要 Agent 无权访问的独立进程或密钥链 | 使用场景从个人本地扩展到需要互相担保的多人环境 |
| 独立 Attempt ID | 开放 | v1 使用 `(repo_id, canonical_worktree_path)`，见 7.4 与 20.1 | `git worktree move` 或路径复用频繁触发身份混乱 |
| `attention_observations` 保留期与压缩 | 开放 | 只在输出变化时写入，两周试用不需要保留期限 | 表增长速度超出预期 |
| Task Spec 导出为 Git 文件 | 开放 | 见 7.2 与 20.6 | 两周后确认哪些字段稳定 |
| `semantic_missing` 的超时阈值 | **已关闭**（阶段二） | 阈值在仓库配置里显式声明，并在 `why` 中显示实际值 | — |
| Claim 与 Decision Request | **已关闭**（阶段二） | 由语义摘要提取；仍不提供手工 `--claim` 入口——手工写入的“陈述”没有来源，无法与 Agent 的陈述区分 | — |
| `attempt_problem / orphaned` | **已关闭**（阶段二） | 三个合取项：超时、有未提交修改、`semantic.next` 为空。去重的 Checkpoint 需沿 `semantic_source_checkpoint_id` 追到源头 | — |
| Attempt 归档字段与 CLI | **已关闭**（阶段二） | `agentboard attempt archive`。归档只影响阶段二规则的计算范围，不影响 `missing_facts` | — |
| `attention_observations` 的输入快照 | 开放 | 只存 `input_state_hash`，无法重放。Ghost 判定仍靠规则测试 | 需要事后复现某次误判 |
| Session 存活状态 | **部分关闭** | 阶段二有 `SessionStart`，能说“开始了且未收到结束”（open）；仍无心跳，不能说“此刻仍在运行” | 需要区分“进程还在”与“只是没收到结束事件” |
| 产物写在工作区内且不影响源码身份 | 开放 | 需要 `source_scope` 一类的局部失效范围。阶段一的处理是登记时警告 + 漂移说明，要求用户把产物加入 `.gitignore`（9.2） | 出现无法 ignore 产物的真实场景 |
| 执行期间“改后又恢复”的变化 | 开放 | 哈希只能比较前后两点，无法覆盖整个执行期间。字段名已按可观察事实命名 | 需要抵抗并发改动或主动干扰 |
| 多 Provider 与 Commit trailer | **已关闭**（阶段二） | Claude Code 与 Codex 两个适配器；trailer 由 `prepare-commit-msg` 注入，阶段二起参与关联推导 | — |
| `report` 与静态 HTML | **已关闭** | 不参与状态推导，因此先于阶段二其余能力实现（15.3） | — |

新增条目的规则：任何在讨论中提出但指不出对应验收场景的建议，先进入本表，不进入 Schema。

# 21. 附录：数据结构示例

## 21.1 Task Spec Revision

```json
{
  "task_id": "TASK-142",
  "revision": 2,
  "goal": "实现登录 Token 自动刷新",
  "base_branch": "main",
  "acceptance": [
    {
      "key": "AC-1",
      "behavior": "Access Token 过期且 Refresh Token 有效时，原请求只重试一次并成功返回"
    },
    {
      "key": "AC-2",
      "behavior": "同一用户的多个并发 401 请求只触发一次 Refresh 请求"
    },
    {
      "key": "AC-3",
      "behavior": "Refresh Token 失效时清理登录态并进入未登录状态"
    }
  ],
  "constraints": [
    "不得改变现有 API 调用签名"
  ]
}
```

## 21.2 Checkpoint（阶段一，facts-only）

```json
{
  "checkpoint_id": "cp_102",
  "worktree_path": "/project-wt/TASK-142",
  "task_id": "TASK-142",
  "task_revision_id": "tsr_007",
  "workspace_state_hash": "abc123",
  "facts": {
    "head_sha": "92bc801",
    "branch": "agent/TASK-142-refresh",
    "dirty": true,
    "changed_files": [
      "src/auth/refresh.ts",
      "tests/auth-refresh.spec.ts"
    ],
    "verification_ids": []
  },
  "facts_status": "succeeded",
  "semantic_json": null,
  "semantic_status": "not_requested"
}
```

## 21.3 Checkpoint（阶段二，含语义）

```json
{
  "checkpoint_id": "cp_118",
  "worktree_path": "/project-wt/TASK-142",
  "task_id": "TASK-142",
  "task_revision_id": "tsr_007",
  "workspace_state_hash": "def456",
  "semantic_input_hash": "9f21ac",
  "facts_status": "succeeded",
  "semantic": {
    "summary": "已实现刷新基础逻辑和并发锁",
    "completed": ["新增 RefreshTokenService"],
    "current": ["处理刷新失败状态"],
    "next": ["补充 AC-3 测试"],
    "blockers": [],
    "claims": [
      {
        "claim_scope": "criterion",
        "raw_criterion_key": "AC-2",
        "criterion_revision_id": "acr_018",
        "claim_type": "asserted"
      }
    ]
  },
  "semantic_status": "succeeded"
}
```

## 21.4 Verification Recipe Revision

```json
{
  "recipe_revision_id": "VR-AC2-2",
  "criterion_revision_id": "acr_018",
  "revision_number": 2,
  "command": ["npm", "test", "--", "auth-refresh"],
  "cwd": ".",
  "expected_exit_code": 0,
  "artifacts": ["junit.xml"],
  "supersedes_recipe_id": "VR-AC2-1",
  "approved_by": "kolar"
}
```

## 21.5 Acceptance 派生伪代码

v1.1 的版本对全部历史记录做 `any()` 扫描，会让历史失败和历史损坏永久支配当前状态。正确写法是先选记录、再判结果。

```python
def current_recipe(criterion_revision, recipes):
    rs = [r for r in recipes
          if r.criterion_revision_id == criterion_revision.id]
    return max(rs, key=lambda r: r.revision_number) if rs else None


def derive_verification(criterion_revision, recipes, runs,
                        current_source, availability):
    # 0. 不可用时不计算本维度（9.6）
    if availability != "available":
        return "unavailable"

    # 1. 当前 Recipe Revision（7.6 / 8.3）
    recipe = current_recipe(criterion_revision, recipes)
    if recipe is None:
        return "no_recipe"

    scoped = [r for r in runs
              if r.run_kind == "recipe"
              and r.recipe_revision_id == recipe.recipe_revision_id
              and r.criterion_revision_id == criterion_revision.id]

    # 2. 当前源码上最新完成的一次 run —— 只对它判断结果
    current_runs = [r for r in scoped
                    if r.source_content_identity == current_source]
    if current_runs:
        latest = max(current_runs, key=lambda r: r.finished_at)
        if recheck_evidence(latest) != "valid":   # 动态校验，不读存储字段
            return "invalid_evidence"
        if latest.exit_code != recipe.expected_exit_code:
            return "failing_current"
        return "passing_current"

    # 3. 没有当前源码的 run 时，才看旧源码
    if any(r.exit_code == recipe.expected_exit_code
           and recheck_evidence(r) == "valid"
           for r in scoped):
        return "stale_source"

    # 4. 没有当前 revision 的 run 时，才看同一逻辑 Criterion 的历史 revision
    logical_id = logical_criterion_id(criterion_revision)
    historical = [r for r in runs
                  if r.run_kind == "recipe"
                  and logical_criterion_id_of(r) == logical_id
                  and r.criterion_revision_id != criterion_revision.id]
    if any(r.exit_ok and recheck_evidence(r) == "valid" for r in historical):
        return "stale_spec"

    return "none"


def logical_criterion_id(criterion_revision):
    # 跨 revision 稳定身份，派生值，不新增列
    return (criterion_revision.task_revision.task_id,
            criterion_revision.criterion_key)


def recheck_evidence(run):
    # current_evidence_integrity：每次判定重新校验，不落库（8.3）
    if not run.identity_equal_before_after:
        return "invalid"
    return verify_manifest_hashes(run)
```

阶段二在此之上叠加 Claim，但 Claim 只影响 severity 与文案，不改变上面的返回值：

```python
def derive_claim(criterion_revision, claims):
    # 撤回是显式事实，不由“最新 Checkpoint 未提及”推导
    latest = latest_claim_for(criterion_revision, claims)
    if latest is None:
        return "none"
    return "retracted" if latest.claim_type == "retracted" else "present"
```

## 21.6 规则族输出（同一 subject 只输出一项）

```python
REASON_FROM_VERIFICATION = {
    "invalid_evidence": "invalid_evidence",
    "failing_current":  "failing_current",
    "stale_spec":       "stale_spec",
    "stale_source":     "stale_source",
    "no_recipe":        "no_recipe",
    "none":             "no_evidence",
}


def derive_verification_attention(criterion_revision, verification, claim, phase):
    # 阶段一：criterion 驱动，只要 criterion 存在且 Task 未归档就参与计算
    if verification == "passing_current":
        return None
    if verification == "unavailable":
        return None                       # 由 9.6 的抑制项代表

    reason = REASON_FROM_VERIFICATION[verification]
    severity = BASE_SEVERITY[reason]

    # 阶段二：Claim 只提升 severity 与改写文案，不改变激活与清除条件
    if phase >= 2 and claim == "present" and reason in ("no_recipe", "no_evidence"):
        severity = "P0"

    return {
        "rule_family": "verification_problem",
        "attention_key": f"verification_problem:criterion:{criterion_revision.id}",
        "reason": reason,
        "severity": severity,
    }


def apply_cross_family_suppression(items, availability):
    # 14.2 跨族抑制：只显示因，不显示果
    if availability == "git_state_unavailable":
        return [i for i in items
                if i["rule_family"] == "repository_problem"
                or i["reason"] == "assignment_conflict"]

    if availability == "source_identity_unavailable":
        return [i for i in items
                if i["reason"] in ("identity_budget_exceeded",
                                   "assignment_conflict",
                                   "unassigned",
                                   "invalid_evidence")]

    return items
```

## 21.7 设计原则摘要

```text
存：意图、观测、交接、陈述、证据、决策、已批准的验证方式
算：状态、可信度、是否过期、是否需要关注

Git 负责事实
LLM 负责解释
Recipe 负责“用什么检查”
Verification 负责“检查是否真的跑过并通过”
Attention 负责行动
```

产品承诺的边界（见 7.6、7.9）：

```text
可以证明：用户已确认的验证方式，在记录的源码和执行环境上真实运行并取得预期结果
不能证明：验收标准描述的行为已经成立
不防御：Agent 主动伪造审批、篡改数据库或伪造证据哈希
```

# 22. 参考资料

1. OpenAI Codex Hooks 文档：生命周期 Hook、事件输入输出与配置位置。  
   https://learn.chatgpt.com/docs/hooks
2. Anthropic Claude Code Hooks Reference：Session、Turn、Tool、Worktree 等 Hook 事件及结构。  
   https://code.claude.com/docs/en/hooks
3. Git `worktree` 官方文档：linked worktree、`--porcelain -z` 和状态字段。  
   https://git-scm.com/docs/git-worktree
4. Git `status` 官方文档：`--porcelain=v2 -z` 机器解析格式。  
   https://git-scm.com/docs/git-status
5. Git `interpret-trailers` 官方文档：Commit trailer 的添加和解析。  
   https://git-scm.com/docs/git-interpret-trailers

---

**最终产品原则：**

> AgentBoard 不试图替代 Git 或任务管理工具。它只保证：当 Agent 长时间推进项目后，人能够快速恢复上下文、识别不可信结果，并从一个可消除的 Attention Queue 中决定下一步。
>
> 它不声称验收标准已经满足，只声称用户确认过的检查确实跑过、跑在哪份源码上、结果是什么。
