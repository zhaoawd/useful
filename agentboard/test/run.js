import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { makeSandbox, cleanupAll, pick, reasonsOf } from "./harness.js";
import { applyCrossFamilySuppression } from "../src/attention.js";
import { diffSnapshots } from "../src/metrics.js";

const results = [];
let failed = 0;

function test(name, fn) {
  try {
    fn();
    results.push(["PASS", name]);
  } catch (e) {
    failed += 1;
    results.push(["FAIL", name, e]);
  }
}

/** 一个已 init、已建 Task、已登记 Recipe 的沙箱。 */
function ready(name, { expectExit = 0, command } = {}) {
  const s = makeSandbox(name);
  s.abOk(["init"]);
  s.abOk([
    "task",
    "create",
    "TASK-142",
    "--goal",
    "实现 Token 自动刷新",
    "--ac",
    "AC-2=同一用户的多个并发 401 请求只触发一次 Refresh 请求",
  ]);
  s.write("check.sh", command ?? "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(s.repo, "check.sh"), 0o755);
  s.git(["add", "-A"]);
  s.git(["commit", "-qm", "add check"]);
  s.abOk([
    "recipe",
    "create",
    "--criterion",
    "AC-2",
    "--expect-exit",
    String(expectExit),
    "--",
    "./check.sh",
  ]);
  return s;
}

// ---------------------------------------------------------------- 场景 1
test("场景 1：missing_facts 可发现、可消除；阶段一不产生 semantic reason", () => {
  const s = makeSandbox("s1");
  s.abOk(["init"]);
  s.abOk(["task", "create", "TASK-1", "--goal", "g", "--ac", "AC-1=某个可观察行为"]);

  // 干净工作区且无活动：不应报缺失交接
  assert.equal(pick(s.attention(), "checkpoint_problem").length, 0, "干净工作区不该报 missing_facts");

  s.write("src.txt", "v2\n");
  let items = s.attention();
  assert.deepEqual(reasonsOf(items, "checkpoint_problem"), ["missing_facts"]);

  s.abOk(["checkpoint"]);
  items = s.attention();
  assert.equal(pick(items, "checkpoint_problem").length, 0, "checkpoint 后该项必须消失");

  // 阶段一 semantic_status 恒为 not_requested，不应出现任何 semantic reason
  const all = s.attention().map((i) => i.reason);
  assert.ok(!all.includes("semantic_failed") && !all.includes("semantic_missing"));

  // 代码再变一次，该项应重新出现（覆盖关系只认相同 workspace_state_hash）
  s.write("src.txt", "v3\n");
  assert.deepEqual(reasonsOf(s.attention(), "checkpoint_problem"), ["missing_facts"]);
});

// ---------------------------------------------------------------- 场景 3
test("场景 3：只有已批准的 Recipe 才能形成 passing_current", () => {
  const s = makeSandbox("s3");
  s.abOk(["init"]);
  s.abOk(["task", "create", "TASK-142", "--goal", "g", "--ac", "AC-2=可观察行为"]);

  // 未登记 Recipe
  assert.deepEqual(reasonsOf(s.attention(), "verification_problem"), ["no_recipe"]);
  const denied = s.ab(["verify", "--criterion", "AC-2"]);
  assert.equal(denied.code, 1, "未登记 Recipe 时 verify 必须失败");
  assert.match(denied.stderr, /recipe create/, "失败信息要给出登记命令");

  // 临时命令必须显式 --ad-hoc，且不能形成 passing_current
  s.write("check.sh", "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(s.repo, "check.sh"), 0o755);
  s.git(["add", "-A"]);
  s.git(["commit", "-qm", "add check"]);
  s.abOk(["recipe", "create", "--criterion", "AC-2", "--", "./check.sh"]);

  const adhoc = s.abOk(["verify", "--criterion", "AC-2", "--ad-hoc", "--", "true"]);
  assert.match(adhoc.stdout, /Derived result: ad_hoc_evidence/);
  assert.doesNotMatch(adhoc.stdout, /Derived result: passing_current/);
  assert.deepEqual(
    reasonsOf(s.attention(), "verification_problem"),
    ["no_evidence"],
    "ad_hoc 证据不参与推导，verification_problem 不能消失",
  );

  // 走 Recipe 才能通过
  const ok = s.abOk(["verify", "--criterion", "AC-2"]);
  assert.match(ok.stdout, /passing_current/);
  assert.equal(pick(s.attention(), "verification_problem").length, 0);
});

// ---------------------------------------------------------------- 场景 4
test("场景 4：源码变化使验证过期，且不新增第二项", () => {
  const s = ready("s4");
  s.abOk(["verify", "--criterion", "AC-2"]);
  assert.equal(pick(s.attention(), "verification_problem").length, 0);

  s.write("src.txt", "changed\n");
  const items = pick(s.attention(), "verification_problem");
  assert.equal(items.length, 1, "同一 criterion 只能有一项");
  assert.equal(items[0].reason, "stale_source");
  assert.match(items[0].attention_key, /^verification_problem:criterion:/);

  s.abOk(["verify", "--criterion", "AC-2"]);
  assert.equal(pick(s.attention(), "verification_problem").length, 0);
});

// ---------------------------------------------------------------- 场景 5
test("场景 5：规格变化使旧证据失效", () => {
  const s = ready("s5");
  s.abOk(["verify", "--criterion", "AC-2"]);
  assert.equal(pick(s.attention(), "verification_problem").length, 0);

  s.abOk(["task", "revise", "TASK-142", "--ac", "AC-2=修订后的可观察行为"]);
  const items = pick(s.attention(), "verification_problem");
  assert.equal(items.length, 1);
  assert.equal(items[0].reason, "no_recipe", "新 revision 尚未登记 Recipe");

  // 为新 revision 登记 Recipe 后，旧 revision 的通过记录表现为 stale_spec
  s.abOk(["recipe", "create", "--criterion", "AC-2", "--", "./check.sh"]);
  const after = pick(s.attention(), "verification_problem");
  assert.equal(after.length, 1);
  assert.equal(after[0].reason, "stale_spec");

  s.abOk(["verify", "--criterion", "AC-2"]);
  assert.equal(pick(s.attention(), "verification_problem").length, 0);
});

// ---------------------------------------------------------------- 场景 6
test("场景 6：证据完整性受损可见（读动态校验，而非 capture 字段）", () => {
  const s = ready("s6");
  const out = s.abOk(["verify", "--criterion", "AC-2"]).stdout;
  assert.match(out, /capture\): valid/);
  const id = out.match(/Verification (\S+)/)[1];
  assert.equal(pick(s.attention(), "verification_problem").length, 0);

  fs.rmSync(path.join(s.evidencePathFor(id), "stdout.log"));
  const items = pick(s.attention(), "verification_problem");
  assert.equal(items.length, 1, "同一 criterion 不能同时出现 invalid_evidence 与其他 reason");
  assert.equal(items[0].reason, "invalid_evidence");
  assert.ok(items[0].why.missing_or_mismatched_files.some((f) => f.path === "stdout.log"));
});

// ---------------------------------------------------------------- 场景 7
test("场景 7：未关联现场可见；关联冲突可纠正且不改写历史", () => {
  const s = makeSandbox("s7");
  s.abOk(["init"]);

  // 主现场：目录名与分支名都匹配不到任何 Task，且有代码活动 → unassigned
  s.write("src.txt", "dirty\n");
  const mine = (subject) => subject.worktree_path === s.repoReal;
  assert.deepEqual(
    pick(s.attention(), "attempt_problem", mine).map((i) => i.reason),
    ["unassigned"],
  );

  s.abOk(["task", "create", "TASK-100", "--goal", "g", "--ac", "AC-1=行为"]);
  s.abOk(["task", "create", "TASK-200", "--goal", "g", "--ac", "AC-1=行为"]);

  // 新建 worktree：目录名匹配 TASK-200，分支名不匹配任何 Task
  //   → 唯一候选来自目录名，assignment_source = exact_directory_task_id（优先级 4）
  const wt = s.addWorktree("TASK-200", "feature/x");
  const atWt = (subject) => subject.worktree_path === wt.path;
  let items = pick(s.attention(), "attempt_problem", atWt);
  assert.equal(items.length, 0, "唯一精确匹配应当自动关联，不报问题");
  assert.equal(s.attemptRow(wt.path).assignment_source, "exact_directory_task_id");

  // 在该 worktree 切到指向另一个 Task 的分支
  //   → exact_branch_task_id（优先级 3）高于当前来源，构成冲突
  s.git(["checkout", "-q", "-b", "agent/TASK-100-refresh"], wt.path);
  items = pick(s.attention(), "attempt_problem", atWt);
  assert.equal(items.length, 1);
  assert.equal(items[0].reason, "assignment_conflict");
  assert.equal(items[0].why.current_task_id, "TASK-200");
  assert.equal(items[0].why.current_assignment_source, "exact_directory_task_id");
  assert.equal(items[0].why.candidate_task_id, "TASK-100");
  assert.equal(items[0].why.candidate_assignment_source, "exact_branch_task_id");

  // 冲突期间生成的 Checkpoint 绑定的是当时的 task_id
  s.abOk(["checkpoint"], { cwd: wt.path });
  const cpBefore = s.checkpointsOf(wt.path);
  assert.equal(cpBefore.length, 1);
  assert.equal(cpBefore[0].task_id, "TASK-200");

  // 显式纠正
  s.abOk(["task", "assign", "TASK-100", "--worktree", wt.path, "--reason", "correction"]);
  assert.equal(
    pick(s.attention(), "attempt_problem", atWt).length,
    0,
    "显式纠正后冲突必须消失",
  );
  assert.equal(s.attemptRow(wt.path).assignment_source, "explicit");

  // 历史 Checkpoint 不被改写
  const cpAfter = s.checkpointsOf(wt.path);
  assert.equal(cpAfter[0].checkpoint_id, cpBefore[0].checkpoint_id);
  assert.equal(cpAfter[0].task_id, "TASK-200", "纠正当前关联不得改写历史 Checkpoint");
  assert.equal(cpAfter[0].task_revision_id, cpBefore[0].task_revision_id);
});

// ---------------------------------------------------------------- 场景 8
test("场景 8：不产生幽灵项；同一族同一 subject 只输出一项", () => {
  const s = ready("s8");
  s.write("src.txt", "dirty\n");
  const items = s.attention();
  const keys = items.map((i) => i.attention_key);
  assert.equal(new Set(keys).size, keys.length, "attention_key 必须唯一");

  s.abOk(["checkpoint"]);
  s.abOk(["verify", "--criterion", "AC-2"]);
  assert.equal(s.attention().length, 0, "底层问题解决后 Queue 必须清空");
});

// ---------------------------------------------------------------- 场景 9
test("场景 9：身份计算超限时失败可见，并抑制下游项", () => {
  const s = ready("s9");
  s.abOk(["verify", "--criterion", "AC-2"]);
  s.setBudget({ max_untracked_files: 1, max_untracked_total_bytes: 16 });

  s.write("build/big1.bin", "x".repeat(1024));
  s.write("build/big2.bin", "y".repeat(1024));

  const items = s.attention();
  const reasons = items.map((i) => i.reason);
  assert.ok(reasons.includes("identity_budget_exceeded"), "必须显示真正的原因");
  assert.ok(!reasons.includes("missing_facts"), "身份不可用时不得报 missing_facts");
  assert.ok(!reasons.includes("stale_source"), "身份不可用时不得报 stale_source");

  const budgetItem = items.find((i) => i.reason === "identity_budget_exceeded");
  assert.equal(budgetItem.severity, "P0");
  assert.ok(budgetItem.why.observed_bytes > budgetItem.why.limit_bytes || budgetItem.why.observed_files > budgetItem.why.limit_files);
  assert.ok(budgetItem.suggested_action.procedure, "无单一命令时必须给出 procedure");

  // checkpoint 仍可保存 facts，但不得宣称覆盖工作区身份
  const cp = s.abOk(["checkpoint"]).stdout;
  assert.match(cp, /Facts: succeeded/);
  assert.match(cp, /Workspace identity: unavailable/);

  // verify 必须中止，不得生成截断身份
  const denied = s.ab(["verify", "--criterion", "AC-2"]);
  assert.equal(denied.code, 1);
  assert.match(denied.stderr, /身份计算预算/);

  // 加入 .gitignore 后恢复
  s.write(".gitignore", "build/\n");
  const recovered = s.attention().map((i) => i.reason);
  assert.ok(!recovered.includes("identity_budget_exceeded"));
});

// ---------------------------------------------------------------- 场景 10
test("场景 10：历史失败与历史损坏不支配当前状态", () => {
  // 先失败后成功
  const s = ready("s10a", { command: "#!/bin/sh\nexit 1\n" });
  s.abOk(["verify", "--criterion", "AC-2"]);
  let items = pick(s.attention(), "verification_problem");
  assert.equal(items[0].reason, "failing_current");

  s.write("check.sh", "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(s.repo, "check.sh"), 0o755);
  s.abOk(["verify", "--criterion", "AC-2"]);
  assert.equal(
    pick(s.attention(), "verification_problem").length,
    0,
    "第二次成功后，历史 failing 不得继续支配当前状态",
  );

  // 先损坏后重建
  const t = ready("s10b");
  const id = t.abOk(["verify", "--criterion", "AC-2"]).stdout.match(/Verification (\S+)/)[1];
  fs.rmSync(path.join(t.evidencePathFor(id), "stdout.log"));
  assert.equal(pick(t.attention(), "verification_problem")[0].reason, "invalid_evidence");

  t.abOk(["verify", "--criterion", "AC-2"]);
  assert.equal(
    pick(t.attention(), "verification_problem").length,
    0,
    "重新执行有效 Verification 后，历史损坏记录不得继续支配当前状态",
  );
});

// ---------------------------------------------------------------- 场景 11
test("场景 11：Recipe 更新使旧证据退出当前判定", () => {
  const s = ready("s11");
  s.abOk(["verify", "--criterion", "AC-2"]);
  assert.equal(pick(s.attention(), "verification_problem").length, 0);

  s.abOk(["recipe", "create", "--criterion", "AC-2", "--", "./check.sh", "--again"]);
  const items = pick(s.attention(), "verification_problem");
  assert.equal(items.length, 1);
  assert.equal(items[0].reason, "no_evidence", "换版后回到 no_evidence，不引入 stale_recipe");
  assert.ok(!items.some((i) => i.reason === "stale_recipe"));

  s.abOk(["verify", "--criterion", "AC-2"]);
  assert.equal(pick(s.attention(), "verification_problem").length, 0);
});

// ---------------------------------------------------------------- 场景 12
test("场景 12：Git 扫描失败时只显示原因", () => {
  const s = ready("s12");
  s.write("src.txt", "dirty\n");
  assert.ok(s.attention().length > 0);

  // 把 .git 换成损坏内容，使所有 git 命令失败
  fs.rmSync(path.join(s.repo, ".git"), { recursive: true, force: true });
  fs.writeFileSync(path.join(s.repo, ".git"), "gitdir: /nonexistent\n");

  const broken = s.ab(["status", "--json"]);
  assert.notEqual(broken.code, 0, "整个仓库不可解析时命令应显式失败，而不是假装正常");
  assert.match(broken.stderr, /git/i);
});

test("场景 13：产物未被 .gitignore 排除时，失败原因可见且可处理", () => {
  const s = makeSandbox("artifact");
  s.abOk(["init"]);
  s.abOk(["task", "create", "TASK-142", "--goal", "g", "--ac", "AC-2=可观察行为"]);
  s.write("check.sh", "#!/bin/sh\necho ok\nprintf '{}' > junit.json\nexit 0\n");
  fs.chmodSync(path.join(s.repo, "check.sh"), 0o755);
  s.git(["add", "-A"]);
  s.git(["commit", "-qm", "add check"]);

  // 登记时就应当警告：产物在工作区内且未被 ignore
  const created = s.abOk([
    "recipe", "create", "--criterion", "AC-2", "--artifact", "junit.json", "--", "./check.sh",
  ]);
  assert.match(created.stderr, /未被 \.gitignore 排除/);

  // 执行后身份改变，证据判为 invalid，且必须说清是哪个文件、怎么处理
  const run = s.abOk(["verify", "--criterion", "AC-2"]);
  assert.match(run.stdout, /Identity equal before\/after: false/);
  assert.match(run.stdout, /junit\.json/);
  assert.match(run.stdout, /\.gitignore/);

  // 这次 run 把自己搞失效了，因此不会被 9.4 第 2 步选中，reason 仍是 no_evidence；
  // 但必须说清“执行过、为什么没用、怎么处理”，否则用户会反复重跑同一条 verify。
  const items = pick(s.attention(), "verification_problem");
  assert.equal(items.length, 1);
  assert.equal(items[0].reason, "no_evidence");
  const rejected = items[0].why.last_run_rejected;
  assert.equal(rejected.reason, "identity_changed_during_run");
  assert.equal(rejected.identity_drift.caused_by_declared_artifacts, true);
  assert.deepEqual(rejected.identity_drift.added_untracked, ["junit.json"]);
  assert.match(items[0].suggested_action.procedure, /\.gitignore/);

  // 按提示处理后应当通过
  s.write(".gitignore", "junit.json\n");
  s.git(["add", "-A"]);
  s.git(["commit", "-qm", "ignore artifact"]);
  s.abOk(["verify", "--criterion", "AC-2"]);
  assert.equal(pick(s.attention(), "verification_problem").length, 0);
});

test("metrics：生命周期 diff 按 attention_key 计算，可行动率覆盖每个 reason", () => {
  const s = ready("metrics");

  // 制造一段有出现、有变更、有消除的历史
  s.write("src.txt", "dirty\n");
  s.attention();                                  // missing_facts + no_evidence 出现
  s.abOk(["checkpoint"]);
  s.attention();                                  // missing_facts 消除
  s.abOk(["verify", "--criterion", "AC-2"]);
  s.attention();                                  // no_evidence 消除

  const m = JSON.parse(s.abOk(["metrics", "--json"]).stdout);

  // 每个出现过的 reason 都必须带 why / clear_when / suggested_action（18.2.C）
  assert.ok(m.actionability.observed > 0);
  assert.equal(
    m.actionability.actionable,
    m.actionability.observed,
    `不可行动的 reason: ${m.actionability.reasons.filter((r) => !r.actionable).map((r) => r.reason)}`,
  );
  // 目录里没观测到的 reason 单列，不能被算成通过
  assert.ok(m.actionability.catalog_size >= m.actionability.observed);
  assert.ok(Array.isArray(m.actionability.not_observed));

  // 生命周期按 attention_key 计算，不是按快照条数
  const closedKeys = m.lifecycle.closed.map((c) => c.rule_family);
  assert.ok(closedKeys.includes("checkpoint_problem"), "missing_facts 应被记为已消除");
  assert.ok(closedKeys.includes("verification_problem"), "no_evidence 应被记为已消除");
  for (const c of m.lifecycle.closed) {
    assert.ok(Number.isFinite(c.duration_seconds));
    assert.ok(c.attention_key.includes(":"));
  }

  // Hook 覆盖率的分母必须来自 AgentBoard 之外，否则假设 A 无法证伪
  assert.ok("available" in m.hook_coverage);
  if (m.hook_coverage.available) {
    assert.ok(m.hook_coverage.transcript_root.length > 0);
  }

  // facts 覆盖率反映当前快照
  assert.equal(m.facts_coverage.filter((c) => c.state === "covered").length, 1);

  const text = s.abOk(["metrics"]).stdout;
  assert.match(text, /假设 A/);
  assert.match(text, /假设 B/);
  assert.match(text, /无法自动测量/);
});

test("metrics：第一份快照里已存在的项，时长标为下界", () => {
  const rows = [
    {
      observed_at: "2026-08-23T10:00:00.000Z",
      rule_version: "1",
      output_json: JSON.stringify([
        { attention_key: "a:attempt:x", rule_family: "checkpoint_problem", reason: "missing_facts", severity: "P0" },
      ]),
    },
    {
      observed_at: "2026-08-23T10:05:00.000Z",
      rule_version: "1",
      output_json: JSON.stringify([]),
    },
  ];
  const d = diffSnapshots(rows);
  assert.equal(d.closed.length, 1);
  assert.equal(d.closed[0].duration_seconds, 300);
  assert.equal(d.closed[0].first_seen_is_lower_bound, true);

  // 规则版本变化必须被标出：跨越处的 diff 不能归因于事实变化
  const withBump = diffSnapshots([
    rows[0],
    { ...rows[1], rule_version: "2", output_json: rows[0].output_json },
  ]);
  assert.equal(withBump.ruleVersionChanges.length, 1);
  assert.deepEqual(
    { from: withBump.ruleVersionChanges[0].from, to: withBump.ruleVersionChanges[0].to },
    { from: "1", to: "2" },
  );
});

test("场景 14：执行未真正完成时不得判为通过", () => {
  const s = makeSandbox("missing-artifact");
  s.abOk(["init"]);
  s.abOk(["task", "create", "T-1", "--goal", "g", "--ac", "AC-1=行为"]);
  s.write("check.sh", "#!/bin/sh\nexit 0\n");           // 从不生成 junit.xml
  fs.chmodSync(path.join(s.repo, "check.sh"), 0o755);
  s.write(".gitignore", "junit.xml\n");
  s.git(["add", "-A"]);
  s.git(["commit", "-qm", "init"]);
  s.abOk(["recipe", "create", "--criterion", "AC-1", "--artifact", "junit.xml", "--", "./check.sh"]);

  const out = s.abOk(["verify", "--criterion", "AC-1"]).stdout;
  assert.doesNotMatch(out, /Derived result: passing_current/);

  const items = pick(s.attention(), "verification_problem");
  assert.equal(items.length, 1);
  assert.equal(items[0].reason, "invalid_evidence");
  assert.ok(
    items[0].why.missing_or_mismatched_files.some((f) => f.problem === "missing_at_capture"),
  );

  // 被信号终止：退出码只是占位值，不能因为它碰巧等于期望值就算通过
  s.write("kill.sh", "#!/bin/sh\nkill -TERM $$\n");
  fs.chmodSync(path.join(s.repo, "kill.sh"), 0o755);
  s.abOk(["recipe", "create", "--criterion", "AC-1", "--", "./kill.sh"]);
  const killed = s.abOk(["verify", "--criterion", "AC-1"]).stdout;
  assert.doesNotMatch(killed, /Derived result: passing_current/);
  assert.equal(pick(s.attention(), "verification_problem")[0].reason, "invalid_evidence");
});

test("场景 15：同一 Task 的多个 Attempt 互不覆盖", () => {
  const s = makeSandbox("multi-wt");
  s.abOk(["init"]);
  s.abOk(["task", "create", "T-1", "--goal", "g", "--ac", "AC-1=行为"]);
  s.write("check.sh", "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(s.repo, "check.sh"), 0o755);
  s.git(["add", "-A"]);
  s.git(["commit", "-qm", "init"]);
  s.abOk(["recipe", "create", "--criterion", "AC-1", "--", "./check.sh"]);
  s.abOk(["verify", "--criterion", "AC-1"]);

  const wt = s.addWorktree("wt2", "b2");
  s.abOk(["task", "assign", "T-1", "--worktree", wt.path], { cwd: wt.path });
  fs.writeFileSync(path.join(wt.path, "check.sh"), "#!/bin/sh\nexit 1\n");
  fs.chmodSync(path.join(wt.path, "check.sh"), 0o755);

  // 第二个现场的 verify 只能反映它自己的结论
  const out = s.abOk(["verify", "--criterion", "AC-1"], { cwd: wt.path }).stdout;
  assert.match(out, /Derived result: failing_current/);

  // 两个现场各有一条，互不覆盖
  const items = pick(s.attention(), "verification_problem");
  const byPath = Object.fromEntries(items.map((i) => [i.subject.worktree_path, i.reason]));
  assert.equal(items.length, 1, `主 worktree 已通过，只应剩 wt2 一条：${JSON.stringify(byPath)}`);
  assert.equal(byPath[wt.path], "failing_current");

  // 主 worktree 改源码后两条并存，attention_key 必须不同
  s.write("src.txt", "changed\n");
  const both = pick(s.attention(), "verification_problem");
  assert.equal(both.length, 2);
  assert.equal(new Set(both.map((i) => i.attention_key)).size, 2);
  const reasons = Object.fromEntries(both.map((i) => [i.subject.worktree_path, i.reason]));
  assert.equal(reasons[s.repoReal], "stale_source");
  assert.equal(reasons[wt.path], "failing_current");
});

test("场景 16：并发 Checkpoint 不静默丢记录", () => {
  const s = ready("concurrent");
  const N = 24;
  const { codes, stderr } = s.concurrent(["checkpoint"], N);
  assert.equal(codes.length, N, "应当拿到 N 个退出码");
  const failed = codes.filter((c) => c !== 0);
  assert.equal(failed.length, 0, `失败 ${failed.length}/${N}：${stderr.slice(0, 400)}`);
  assert.doesNotMatch(stderr, /database is locked/);
  assert.equal(s.query("SELECT COUNT(*) AS n FROM checkpoints")[0].n, N, "不得丢记录");
});

test("场景 14 子断言：进程未启动，且期望退出码不得为负", () => {
  const s = makeSandbox("spawn-fail");
  s.abOk(["init"]);
  s.abOk(["task", "create", "T-1", "--goal", "g", "--ac", "AC-1=行为"]);

  // -1 是"未启动/被信号终止"的占位值，不能作为期望退出码
  const rejected = s.ab([
    "recipe", "create", "--criterion", "AC-1", "--expect-exit", "-1", "--", "./nope",
  ]);
  assert.equal(rejected.code, 1);
  assert.match(rejected.stderr, /不能为负数/);

  s.abOk(["recipe", "create", "--criterion", "AC-1", "--", "./definitely-not-here"]);
  const out = s.abOk(["verify", "--criterion", "AC-1"]).stdout;
  assert.doesNotMatch(out, /Derived result: passing_current/);
});

test("P1 约束：产物路径不得逃出执行目录", () => {
  const s = makeSandbox("traversal");
  s.abOk(["init"]);
  s.abOk(["task", "create", "T-1", "--goal", "g", "--ac", "AC-1=行为"]);
  for (const bad of ["../../../board.sqlite", "/etc/passwd"]) {
    const r = s.ab(["recipe", "create", "--criterion", "AC-1", "--artifact", bad, "--", "true"]);
    assert.equal(r.code, 1, `应拒绝 ${bad}`);
    assert.match(r.stderr, /产物路径/);
  }
});

test("P1 约束：input_state_hash 必须能区分输入变化", () => {
  const s = ready("input-hash");
  const h = () => JSON.parse(s.abOk(["status", "--json"]).stdout).input_state_hash;
  const before = h();                       // no_evidence
  s.abOk(["verify", "--criterion", "AC-2"]);
  const after = h();                        // Queue 变空
  assert.notEqual(before, after, "verify 改变了输入，哈希必须随之变化");
});

test("P1 约束：metrics --since 必须同时约束 Checkpoint 计数", () => {
  const s = ready("since");
  s.abOk(["checkpoint"]);
  const all = JSON.parse(s.abOk(["metrics", "--json"]).stdout);
  assert.ok(all.checkpoints > 0);
  const future = JSON.parse(s.abOk(["metrics", "--json", "--since", "2999-01-01T00:00:00Z"]).stdout);
  assert.equal(future.checkpoints, 0);
});

test("P1 约束：产物的 ignore 检查与漂移归因必须相对 Recipe 的 --cwd", () => {
  const s = makeSandbox("recipe-cwd");
  s.abOk(["init"]);
  s.abOk(["task", "create", "T-1", "--goal", "g", "--ac", "AC-1=行为"]);
  s.write("sub/check.sh", "#!/bin/sh\nprintf '{}' > junit.json\nexit 0\n");
  fs.chmodSync(path.join(s.repo, "sub/check.sh"), 0o755);
  s.write(".gitignore", "sub/junit.json\n");   // 正确 ignore 的是 sub/ 下那个
  s.git(["add", "-A"]);
  s.git(["commit", "-qm", "init"]);

  const created = s.abOk([
    "recipe", "create", "--criterion", "AC-1",
    "--cwd", "sub", "--artifact", "junit.json", "--", "./check.sh",
  ]);
  assert.doesNotMatch(
    created.stderr,
    /未被 \.gitignore 排除/,
    "产物相对 --cwd 解析后已被 ignore，不应再警告",
  );

  const out = s.abOk(["verify", "--criterion", "AC-1"]).stdout;
  assert.match(out, /Derived result: passing_current/);
  assert.equal(pick(s.attention(), "verification_problem").length, 0);
});

test("跨族抑制表（14.2）", () => {
  const mk = (family, reason, worktree = "/w") => ({
    rule_family: family,
    reason,
    subject: { worktree_path: worktree },
  });

  const withGitFail = applyCrossFamilySuppression([
    mk("repository_problem", "git_scan_failed", null),
    mk("checkpoint_problem", "missing_facts"),
    mk("verification_problem", "stale_source"),
    mk("attempt_problem", "unassigned"),
    mk("attempt_problem", "assignment_conflict"),
  ]);
  assert.deepEqual(
    withGitFail.map((i) => i.reason).sort(),
    ["assignment_conflict", "git_scan_failed"],
    "git_scan_failed 抑制其余全部，assignment_conflict 除外",
  );

  const withBudget = applyCrossFamilySuppression([
    mk("attempt_problem", "identity_budget_exceeded"),
    mk("checkpoint_problem", "missing_facts"),
    mk("verification_problem", "stale_source"),
    mk("verification_problem", "invalid_evidence"),
    mk("attempt_problem", "assignment_conflict"),
    mk("checkpoint_problem", "missing_facts", "/other"),
  ]);
  assert.deepEqual(
    withBudget.map((i) => i.reason).sort(),
    ["assignment_conflict", "identity_budget_exceeded", "invalid_evidence", "missing_facts"],
    "预算超限只抑制同一 attempt，且不抑制 invalid_evidence",
  );
});

test("Attention 观测只在输出变化时写入（14.5）", () => {
  const s = ready("obs");
  const countObs = () => {
    const repoIds = fs.readdirSync(path.join(s.home, "repos"));
    const dbFile = path.join(s.home, "repos", repoIds[0], "board.sqlite");
    const db = new DatabaseSync(dbFile);
    const n = db.prepare("SELECT COUNT(*) AS n FROM attention_observations").get().n;
    db.close();
    return n;
  };
  s.attention();
  const a = countObs();
  s.attention();
  s.attention();
  assert.equal(countObs(), a, "输出未变化时不得写入新观测");
  s.write("src.txt", "changed\n");
  s.attention();
  assert.ok(countObs() > a, "输出变化时必须写入观测");
});

test("Hook 装进本机私有的 settings.local.json，并清理旧位置", () => {
  const s = makeSandbox("hook-local");
  const claude = path.join(s.repo, ".claude");
  fs.mkdirSync(claude, { recursive: true });
  // 旧位置里同时有别人的 Hook 和 agentboard 的 Hook：只有后者该被摘掉。
  fs.writeFileSync(
    path.join(claude, "settings.json"),
    JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: "command", command: "/somewhere/agentboard hook stop" }] },
          { hooks: [{ type: "command", command: "make lint" }] },
        ],
      },
    }),
  );
  // 本机文件里已有的设置必须原样保留。
  fs.writeFileSync(
    path.join(claude, "settings.local.json"),
    JSON.stringify({ permissions: { allow: ["Bash(ls:*)"] } }),
  );

  s.abOk(["init", "--install-hooks"]);

  const local = JSON.parse(fs.readFileSync(path.join(claude, "settings.local.json"), "utf8"));
  assert.deepEqual(local.permissions.allow, ["Bash(ls:*)"], "已有设置不得被覆盖");
  assert.equal(Object.keys(local.hooks).sort().join(","), "SessionEnd,Stop");

  const legacy = JSON.parse(fs.readFileSync(path.join(claude, "settings.json"), "utf8"));
  assert.equal(legacy.hooks.Stop.length, 1, "只该摘掉 agentboard 自己的条目");
  assert.ok(JSON.stringify(legacy.hooks.Stop).includes("make lint"), "别人的 Hook 必须留下");
});

test("旧位置只剩空壳时整个文件删除，不留未跟踪噪声", () => {
  const s = makeSandbox("hook-legacy-empty");
  const claude = path.join(s.repo, ".claude");
  fs.mkdirSync(claude, { recursive: true });
  fs.writeFileSync(
    path.join(claude, "settings.json"),
    JSON.stringify({
      hooks: {
        SessionEnd: [{ hooks: [{ type: "command", command: "/x/agentboard hook sessionend" }] }],
      },
    }),
  );
  s.abOk(["init", "--install-hooks"]);
  assert.equal(
    fs.existsSync(path.join(claude, "settings.json")),
    false,
    "空壳文件会一直算作源码活动，必须删掉",
  );
});

test("重装 Hook 不重置测量窗口", () => {
  const s = makeSandbox("hook-window");
  const first = s.abOk(["init", "--install-hooks"]);
  const at = JSON.parse(fs.readFileSync(s.configFile(), "utf8")).hooks_installed_at["claude-code"];
  assert.ok(at, "首次安装必须记录时刻");
  assert.ok(first.stdout.includes("settings.local.json"));
  s.abOk(["init", "--install-hooks"]);
  const again = JSON.parse(fs.readFileSync(s.configFile(), "utf8")).hooks_installed_at["claude-code"];
  assert.equal(again, at, "重装不得移动窗口起点");
});

// ---------------------------------------------------------------- report（15.3）
test("report：产出 index.html / data.json / assets，且结论与 status 一致", () => {
  const s = ready("report-basic");
  s.write("dirty.txt", "x");
  const out = s.abOk(["report", "--output", "./out"]);
  assert.ok(out.stdout.includes("index.html"));

  const dir = path.join(s.repo, "out");
  for (const rel of ["index.html", "data.json", path.join("assets", "report.css")]) {
    assert.ok(fs.existsSync(path.join(dir, rel)), `缺少 ${rel}`);
  }

  const data = JSON.parse(fs.readFileSync(path.join(dir, "data.json"), "utf8"));
  const live = s.attention();
  // 报告只是渲染层：同一时刻的结论必须与 status 逐项一致，不能自行推导
  assert.deepEqual(
    data.attention.map((i) => i.attention_key).sort(),
    live.map((i) => i.attention_key).sort(),
    "报告里的 Attention 必须与 status --json 相同",
  );
  assert.equal(data.phase, 1);
  assert.ok(data.not_available.length, "阶段一缺席的内容必须写明，不能留空栏");
});

test("report：ad_hoc 记录出现在报告里但标注不参与推导", () => {
  const s = ready("report-adhoc");
  s.abOk(["verify", "--criterion", "AC-2", "--ad-hoc", "--", "true"]);
  s.abOk(["report", "--output", "./out"]);
  const data = JSON.parse(fs.readFileSync(path.join(s.repo, "out", "data.json"), "utf8"));

  const runs = data.attempts.flatMap((a) => a.runs);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].run_kind, "ad_hoc");
  assert.equal(runs[0].counts_toward_derivation, false, "ad_hoc 不得被算作推导依据");

  const ac = data.attempts.find((a) => a.task).task.criteria[0];
  assert.notEqual(ac.verification, "passing_current", "临时命令不能形成 passing_current");

  const html = fs.readFileSync(path.join(s.repo, "out", "index.html"), "utf8");
  assert.ok(html.includes("不参与推导"), "HTML 必须显式标注 ad_hoc 不参与推导");
});

test("report：报告目录未被 ignore 时，身份影响可见且可处理", () => {
  const s = ready("report-ignore");
  const dirty = s.ab(["report", "--output", "./agentboard-report"]);
  assert.equal(dirty.code, 0);
  assert.ok(dirty.stderr.includes(".gitignore"), "写进工作区且未 ignore 必须给出警告");

  // 报告目录本身现在就是未跟踪文件，会让已通过的验证过期——这正是警告的理由
  s.abOk(["verify", "--criterion", "AC-2"]);
  s.abOk(["report", "--output", "./agentboard-report"]);
  assert.equal(
    reasonsOf(s.attention(), "verification_problem").join(),
    "stale_source",
    "第二次生成报告改变了未跟踪清单，证据必须过期",
  );

  s.write(".gitignore", "agentboard-report/\n");
  s.git(["add", "-A"]);
  s.git(["commit", "-qm", "ignore report"]);
  const clean = s.ab(["report", "--output", "./agentboard-report"]);
  assert.ok(!clean.stderr.includes(".gitignore"), "已 ignore 后不应再警告");

  const outside = s.ab(["report", "--output", path.join(s.root, "outside-report")]);
  assert.ok(!outside.stderr.includes(".gitignore"), "工作区外的输出目录不该警告");
});

test("report：Task 文本按 HTML 转义，不注入标记", () => {
  const s = makeSandbox("report-escape");
  s.abOk(["init"]);
  s.abOk([
    "task",
    "create",
    "TASK-X",
    "--goal",
    "<script>alert(1)</script>",
    "--ac",
    "AC-1=某个可观察行为",
  ]);
  s.abOk(["report", "--output", "./out"]);
  const html = fs.readFileSync(path.join(s.repo, "out", "index.html"), "utf8");
  assert.ok(!html.includes("<script>alert(1)</script>"), "Task 文本必须转义后再渲染");
  assert.ok(html.includes("&lt;script&gt;"), "转义后的文本仍应可见");
});

// ---------------------------------------------------------------- 阶段二
/** 一个已进入阶段二、装好假摘要器的沙箱。 */
function phase2(name, summary) {
  const s = ready(name);
  s.useSummarizer(
    summary ?? {
      summary: "实现了刷新逻辑",
      completed: ["新增 RefreshTokenService"],
      current: [],
      next: ["补测试"],
      blockers: [],
      decisions: [],
      claims: [],
    },
  );
  return s;
}

test("schema 迁移：阶段一的库就地升级，既有事实一条不少", () => {
  const s = ready("migrate");
  s.abOk(["checkpoint"]);
  const before = s.query("SELECT checkpoint_id FROM checkpoints");
  assert.ok(before.length, "先得有数据");

  // 把库退回 v1 的样子：去掉阶段二加的列，版本号改回 1
  const db = new DatabaseSync(
    path.join(s.home, "repos", fs.readdirSync(path.join(s.home, "repos"))[0], "board.sqlite"),
  );
  db.exec("ALTER TABLE attempts DROP COLUMN archived_at");
  db.exec("ALTER TABLE attempts DROP COLUMN archived_reason");
  db.exec("ALTER TABLE sessions DROP COLUMN started_at");
  db.exec("ALTER TABLE checkpoints DROP COLUMN semantic_source_checkpoint_id");
  db.exec("PRAGMA user_version = 1");
  db.close();

  s.abOk(["status"]);
  assert.deepEqual(
    s.query("SELECT checkpoint_id FROM checkpoints"),
    before,
    "迁移不得丢弃任何既有 Checkpoint",
  );
  assert.equal(s.query("PRAGMA user_version")[0].user_version, 2);
});

test("阶段门禁：默认阶段一不产出阶段二 reason，rule_version 随阶段变化", () => {
  const s = ready("gate");
  s.failingSummarizer();
  s.setConfig({ phase: 1 }); // 语义开着但阶段仍是一
  s.abOk(["checkpoint"]);
  assert.equal(
    s.checkpointsOf(s.repoReal).at(-1).semantic_status,
    "not_requested",
    "阶段一必须固定 not_requested，否则会产生阶段二才有的失败项",
  );
  assert.equal(
    s.attention().filter((i) => i.phase === 2).length,
    0,
    "阶段一不得出现任何阶段二的项",
  );
  assert.equal(s.query("SELECT * FROM attention_observations ORDER BY observed_at").at(-1).rule_version, "1");

  s.abOk(["phase", "--set", "2"]);
  s.write("x.txt", "x");
  s.abOk(["status"]);
  assert.equal(
    s.query("SELECT * FROM attention_observations ORDER BY observed_at").at(-1).rule_version,
    "2",
    "换规则必须换 rule_version，否则跨阶段的观测无法解释（14.5）",
  );
});

test("场景 1（阶段二）：facts 与 semantic 分层，语义失败不冒充缺失交接", () => {
  const s = ready("s1-semantic");
  s.failingSummarizer();
  s.setConfig({ phase: 2 });
  s.write("dirty.txt", "x");
  s.abOk(["checkpoint", "--sync"]);

  const cp = s.checkpointsOf(s.repoReal).at(-1);
  assert.equal(cp.facts_status, "succeeded", "语义失败不能影响事实层");
  assert.equal(cp.semantic_status, "failed");
  assert.ok(cp.semantic_error, "失败原因必须留下");
  assert.ok(cp.workspace_state_hash, "覆盖关系只依赖事实层（10.6）");

  const items = reasonsOf(s.attention(), "checkpoint_problem");
  assert.deepEqual(items, ["semantic_failed"], "事实已在，缺的只是解释");
});

test("场景 2（阶段二）：Claim 提升 severity，撤回只降级不消除", () => {
  const s = phase2("s2-claim", {
    summary: "完成刷新",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [],
    claims: [{ criterion: "AC-2", status: "completed", text: "并发只刷新一次" }],
  });
  s.abOk(["checkpoint", "--sync"]);

  const claimed = pick(s.attention(), "verification_problem")[0];
  assert.equal(claimed.reason, "no_evidence");
  assert.equal(claimed.severity, "P0", "有 asserted Claim 时必须提升到 P0");
  assert.ok(claimed.message.includes("已声称完成"), `文案未改写：${claimed.message}`);

  // 撤回：severity 降回 P1，但项不消失——Recipe 仍在，仍然没有证据
  s.useSummarizer({
    summary: "撤回",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [],
    claims: [{ criterion: "AC-2", status: "retracted", text: "并发路径还没做" }],
  });
  s.write("more.txt", "x");
  s.abOk(["checkpoint", "--sync"]);

  const after = pick(s.attention(), "verification_problem")[0];
  assert.ok(after, "撤回 Claim 不能让 no_evidence 消失");
  assert.equal(after.reason, "no_evidence");
  assert.equal(after.severity, "P1", "撤回只把 severity 降回原值");
  assert.ok(!after.message.includes("已声称完成"));
});

test("场景 2（阶段二）：未绑定的 Claim 保留原始 key，缺席不等于撤回", () => {
  const s = phase2("s2-binding", {
    summary: "完成",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [],
    claims: [{ criterion: "AC-9", status: "completed", text: "AC-9 完成了" }],
  });
  s.abOk(["checkpoint", "--sync"]);

  const claim = s.query("SELECT * FROM claims")[0];
  assert.equal(claim.raw_criterion_key, "AC-9", "原始 key 不得丢失");
  assert.equal(claim.criterion_revision_id, null);

  const unresolved = pick(s.attention(), "checkpoint_problem").filter(
    (i) => i.reason === "binding_unresolved",
  );
  assert.equal(unresolved.length, 1);
  assert.deepEqual(unresolved[0].why.available_criterion_keys, ["AC-2"]);

  // 新 Checkpoint 不再提到 AC-9：该项必须仍然存在
  s.useSummarizer({
    summary: "继续",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [],
    claims: [],
  });
  s.write("a.txt", "1");
  s.abOk(["checkpoint", "--sync"]);
  assert.equal(
    pick(s.attention(), "checkpoint_problem").filter((i) => i.reason === "binding_unresolved").length,
    1,
    "缺席不等于撤回（5.8）",
  );

  // 显式撤回后才消失
  s.useSummarizer({
    summary: "撤回",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [],
    claims: [{ criterion: "AC-9", status: "retracted", text: "认错" }],
  });
  s.write("b.txt", "1");
  s.abOk(["checkpoint", "--sync"]);
  assert.equal(
    pick(s.attention(), "checkpoint_problem").filter((i) => i.reason === "binding_unresolved").length,
    0,
    "显式 retract 后该项必须消失",
  );
});

test("semantic_input_hash：输入不变不重复调用模型，--force 可以强制", () => {
  const s = phase2("dedupe");
  s.write("dirty.txt", "x");
  s.abOk(["checkpoint", "--sync"]);
  const first = s.checkpointsOf(s.repoReal).at(-1);
  assert.equal(first.semantic_status, "succeeded");

  // 输入完全没变：不该再调一次模型
  s.abOk(["checkpoint", "--sync"]);
  const second = s.checkpointsOf(s.repoReal).at(-1);
  assert.equal(second.semantic_status, "deduplicated");
  assert.equal(second.semantic_source_checkpoint_id, first.checkpoint_id, "必须能追到唯一那一份");
  assert.equal(second.semantic_json, null, "去重不复制内容，否则看起来像各自生成过一次");

  s.abOk(["checkpoint", "--sync", "--force"]);
  assert.equal(s.checkpointsOf(s.repoReal).at(-1).semantic_status, "succeeded", "--force 必须重新生成");
});

test("摘要是解释不是事实：语义成功不改变任何验证结论", () => {
  const s = phase2("layering", {
    summary: "全都做完了",
    completed: ["AC-2 完成"],
    current: [],
    next: [],
    blockers: [],
    decisions: [],
    claims: [{ criterion: "AC-2", status: "completed", text: "做完了" }],
  });
  s.abOk(["checkpoint", "--sync"]);
  const v = pick(s.attention(), "verification_problem")[0];
  assert.equal(v.reason, "no_evidence", "自报完成不能变成通过（7.6）");
  assert.equal(
    s.query("SELECT COUNT(*) AS n FROM verification_runs")[0].n,
    0,
    "摘要不得凭空产生验证记录",
  );
});

test("decision_required：摘要提出决策，decide 后消失，context 变化开新请求", () => {
  const s = phase2("decision", {
    summary: "卡住了",
    completed: [],
    current: [],
    next: [],
    blockers: ["等确认"],
    decisions: [{ key: "refresh-token-replay", question: "是否允许重放", options: ["允许", "禁止"] }],
    claims: [],
  });
  s.abOk(["checkpoint", "--sync"]);

  const pending = pick(s.attention(), "decision_required");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].severity, "P0");
  assert.equal(pending[0].why.decision_key, "refresh-token-replay");

  // 同一 context 再来一次：不能变成两条
  s.write("x.txt", "1");
  s.abOk(["checkpoint", "--sync", "--force"]);
  assert.equal(pick(s.attention(), "decision_required").length, 1, "相同 context 只保留一条 current 请求");

  s.abOk(["decide", "refresh-token-replay", "--choice", "禁止", "--reason", "安全策略"]);
  assert.equal(pick(s.attention(), "decision_required").length, 0, "记录决策后该项必须消失");

  // 问题变了 = context 变了：旧决策不适用，必须重新出现
  s.useSummarizer({
    summary: "又卡住了",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [
      { key: "refresh-token-replay", question: "是否允许跨设备重放", options: ["允许", "禁止"] },
    ],
    claims: [],
  });
  s.write("y.txt", "1");
  s.abOk(["checkpoint", "--sync"]);
  const again = pick(s.attention(), "decision_required");
  assert.equal(again.length, 1, "context 变化后旧决策不该继续生效");
  assert.notEqual(again[0].why.context_hash, pending[0].why.context_hash);

  const rows = s.query("SELECT * FROM decision_requests ORDER BY created_at");
  assert.equal(rows.length, 2);
  assert.equal(rows[1].supersedes_request_id, rows[0].request_id, "旧请求必须被显式作废（5.11）");
});

test("decision_required：withdraw 是显式事实，不靠“没再提到”推导", () => {
  const s = phase2("decision-withdraw", {
    summary: "卡住",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [{ key: "k1", question: "选哪个", options: [] }],
    claims: [],
  });
  s.abOk(["checkpoint", "--sync"]);
  assert.equal(pick(s.attention(), "decision_required").length, 1);

  s.useSummarizer({
    summary: "继续",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [],
    claims: [],
  });
  s.write("z.txt", "1");
  s.abOk(["checkpoint", "--sync"]);
  assert.equal(
    pick(s.attention(), "decision_required").length,
    1,
    "后续摘要没再提到，不构成关闭理由",
  );

  s.abOk(["decide", "k1", "--withdraw"]);
  assert.equal(pick(s.attention(), "decision_required").length, 0);
});

test("orphaned：三个合取项同时成立才报，显式归档后消失", () => {
  const s = phase2("orphaned", {
    summary: "停在半路",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [],
    claims: [],
  });
  s.setConfig({ orphaned: { threshold_ms: 1 } });
  s.write("wip.txt", "未提交");
  s.abOk(["checkpoint", "--sync"]);

  let items = pick(s.attention(), "attempt_problem").filter((i) => i.reason === "orphaned");
  assert.equal(items.length, 1, "超时 + 有未提交修改 + 没有下一步");
  assert.ok(items[0].why.threshold_ms, "阈值必须在 why 里显示实际值（14.3）");

  // 有下一步就不是 orphaned——时间只是合取项之一
  s.useSummarizer({
    summary: "停在半路",
    completed: [],
    current: [],
    next: ["接着写 refresh"],
    blockers: [],
    decisions: [],
    claims: [],
  });
  s.write("wip2.txt", "x");
  s.abOk(["checkpoint", "--sync"]);
  assert.equal(
    pick(s.attention(), "attempt_problem").filter((i) => i.reason === "orphaned").length,
    0,
    "有 next 时不得判为 orphaned",
  );

  // 回到没有下一步，然后显式归档
  s.useSummarizer({
    summary: "又停下了",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [],
    claims: [],
  });
  s.write("wip3.txt", "x");
  s.abOk(["checkpoint", "--sync"]);
  assert.equal(
    pick(s.attention(), "attempt_problem").filter((i) => i.reason === "orphaned").length,
    1,
  );
  s.abOk(["attempt", "archive", "--reason", "确认放弃"]);
  assert.equal(
    pick(s.attention(), "attempt_problem").filter((i) => i.reason === "orphaned").length,
    0,
    "显式归档是清除条件",
  );
  assert.ok(s.checkpointsOf(s.repoReal).length, "归档不删除任何历史事实");
});

test("commit trailer：注入可解析，且只在阶段二参与关联", () => {
  const s = ready("trailer");
  s.abOk(["init", "--install-hooks", "--provider", "git"]);
  s.write("f.txt", "1");
  s.git(["add", "-A"]);
  s.git(["commit", "-qm", "带 trailer 的提交"]);

  const msg = s.git(["log", "-1", "--format=%B"]);
  assert.ok(msg.includes("Agent-Task: TASK-142"), `trailer 未注入：${msg}`);
  assert.ok(msg.includes("Agent-Worktree:"));

  // 新 worktree：分支名和目录名都认不出 Task，只有 trailer 能认出
  const wt = s.addWorktree("wt-x", "feature-x");
  s.abOk(["status"], { cwd: wt.path });
  assert.equal(s.attemptRow(wt.path).task_id, null, "阶段一不看 trailer");

  s.abOk(["phase", "--set", "2"]);
  s.abOk(["status"], { cwd: wt.path });
  const row = s.attemptRow(wt.path);
  assert.equal(row.task_id, "TASK-142", "阶段二应能从 trailer 恢复关联");
  assert.equal(row.assignment_source, "commit_trailer");
});

test("codex 适配器：argv 传参、已有 notify 不覆盖", () => {
  const s = ready("codex");
  const codexHome = path.join(s.root, "codex-home");
  fs.mkdirSync(codexHome, { recursive: true });
  const cfg = path.join(codexHome, ".codex", "config.toml");
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  fs.writeFileSync(cfg, 'notify = ["/usr/local/bin/other-tool"]\n');

  const r = s.ab(["init", "--install-hooks", "--provider", "codex"], {
    env: { ...s.env, HOME: codexHome },
  });
  assert.equal(r.code, 0);
  assert.equal(
    fs.readFileSync(cfg, "utf8"),
    'notify = ["/usr/local/bin/other-tool"]\n',
    "Codex 只允许一个 notify，绝不能覆盖用户已有的集成",
  );
  assert.ok(r.stdout.includes("转发") || r.stderr.includes("转发"), "必须给出处理方式");

  // notify 的 payload 走 argv，字段名也不同
  const payload = JSON.stringify({
    type: "agent-turn-complete",
    "turn-id": "turn_1",
    "last-assistant-message": "我改完了 refresh 逻辑",
    cwd: s.repo,
  });
  s.abOk(["hook", "codex-notify", payload]);
  const session = s.query("SELECT * FROM sessions WHERE provider = 'codex'")[0];
  assert.ok(session, "Codex 的 turn-id 应记为 session");
  assert.equal(session.session_id, "turn_1");
});

test("跨族抑制：阶段二的项按 14.2 的表，不多抑制也不少抑制", () => {
  const budget = applyCrossFamilySuppression([
    { rule_family: "attempt_problem", reason: "identity_budget_exceeded", subject: { worktree_path: "/w" } },
    { rule_family: "checkpoint_problem", reason: "missing_facts", subject: { worktree_path: "/w" } },
    { rule_family: "checkpoint_problem", reason: "semantic_failed", subject: { worktree_path: "/w" } },
    { rule_family: "checkpoint_problem", reason: "binding_unresolved", subject: { worktree_path: "/w" } },
    { rule_family: "verification_problem", reason: "stale_source", subject: { worktree_path: "/w" } },
    { rule_family: "verification_problem", reason: "invalid_evidence", subject: { worktree_path: "/w" } },
  ]).map((i) => i.reason);
  assert.deepEqual(
    budget.sort(),
    ["binding_unresolved", "identity_budget_exceeded", "invalid_evidence", "semantic_failed"].sort(),
    "身份预算只抑制 missing_facts 与非 invalid_evidence 的验证项",
  );

  const gitFailed = applyCrossFamilySuppression([
    { rule_family: "repository_problem", reason: "git_scan_failed", subject: {} },
    { rule_family: "checkpoint_problem", reason: "semantic_failed", subject: { worktree_path: "/w" } },
    { rule_family: "decision_required", reason: "pending", subject: { worktree_path: "/w" } },
  ]).map((i) => i.reason);
  assert.deepEqual(
    gitFailed.sort(),
    ["git_scan_failed", "pending"].sort(),
    "人工决策与 Git 状态无关，不该被扫描失败抑制",
  );
});

test("摘要器输出不合格时算失败，不写半份摘要", () => {
  const s = ready("bad-output");
  s.useSummarizer("这不是 JSON");
  s.write("x.txt", "1");
  s.abOk(["checkpoint", "--sync"]);
  const cp = s.checkpointsOf(s.repoReal).at(-1);
  assert.equal(cp.semantic_status, "failed");
  assert.equal(cp.semantic_json, null, "结构不对就不能落库");
  assert.ok(cp.semantic_error.includes("unparseable_output"));

  // 同一份输入重试：成功后 semantic_failed 消失
  s.useSummarizer({
    summary: "好了",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [],
    claims: [],
  });
  s.abOk(["summarize", "--retry"]);
  assert.equal(s.checkpointsOf(s.repoReal).at(-1).semantic_status, "succeeded");
  assert.equal(
    pick(s.attention(), "checkpoint_problem").filter((i) => i.reason === "semantic_failed").length,
    0,
  );
});

// ---------------------------------------------------------------- 审查回归
test("未跟踪的符号链接必须改变源码身份", () => {
  const s = ready("symlink");
  s.abOk(["verify", "--criterion", "AC-2"]);
  assert.equal(pick(s.attention(), "verification_problem").length, 0, "先得是通过状态");

  fs.symlinkSync("src.txt", path.join(s.repo, "link.txt"));
  // Git 会把它报成未跟踪；lstat().isFile() 为 false，按文件类型跳过就会让
  // 新增一个符号链接完全不改变身份，已通过的验证仍然是 passing_current
  assert.equal(
    reasonsOf(s.attention(), "verification_problem").join(),
    "stale_source",
    "新增未跟踪符号链接必须使证据过期",
  );

  s.abOk(["verify", "--criterion", "AC-2"]);
  fs.rmSync(path.join(s.repo, "link.txt"));
  fs.symlinkSync("check.sh", path.join(s.repo, "link.txt"));
  assert.equal(
    reasonsOf(s.attention(), "verification_problem").join(),
    "stale_source",
    "改向另一个目标同样是内容变化",
  );
});

test("Codex 顶层 notify 不能被写进别的 TOML 表", () => {
  const s = ready("codex-toml");
  const codexHome = path.join(s.root, "codex-home2");
  const cfg = path.join(codexHome, ".codex", "config.toml");
  fs.mkdirSync(path.dirname(cfg), { recursive: true });
  // 文件以一个表结束：直接追加会变成 features.notify，Codex 根本读不到
  fs.writeFileSync(cfg, "model = \"gpt-5\"\n\n[features]\nweb_search = true\n");

  s.abOk(["init", "--install-hooks", "--provider", "codex"], {
    env: { ...s.env, HOME: codexHome },
  });
  const text = fs.readFileSync(cfg, "utf8");
  const notifyAt = text.indexOf("notify =");
  const tableAt = text.indexOf("[features]");
  assert.ok(notifyAt >= 0, "应当写入 notify");
  assert.ok(notifyAt < tableAt, `notify 必须在第一个表头之前，实际：\n${text}`);
  assert.ok(text.includes("web_search = true"), "原有配置不得丢失");
});

test("Codex 的会话是 thread-id，不是 turn-id", () => {
  const s = ready("codex-thread");
  const turn = (id) =>
    JSON.stringify({
      type: "agent-turn-complete",
      "thread-id": "thr_1",
      "turn-id": id,
      "last-assistant-message": "m",
      cwd: s.repo,
    });
  s.abOk(["hook", "codex-notify", turn("turn_1")]);
  s.abOk(["hook", "codex-notify", turn("turn_2")]);
  const rows = s.query("SELECT * FROM sessions WHERE provider = 'codex'");
  assert.equal(rows.length, 1, "同一会话的多轮不能算成多个 Session");
  assert.equal(rows[0].session_id, "thr_1");
});

test("去重键含 Task Revision：只改规格也要重新摘要", () => {
  const s = phase2("dedupe-revision");
  s.write("dirty.txt", "x");
  s.abOk(["checkpoint", "--sync"]);
  assert.equal(s.checkpointsOf(s.repoReal).at(-1).semantic_status, "succeeded");
  s.abOk(["checkpoint", "--sync"]);
  assert.equal(s.checkpointsOf(s.repoReal).at(-1).semantic_status, "deduplicated");

  // 源码与最后消息都没变，只改了规格：prompt 里的验收标准变了，必须重新摘要
  s.abOk(["task", "revise", "TASK-142", "--ac", "AC-2=改写后的可观察行为"]);
  s.abOk(["checkpoint", "--sync"]);
  assert.equal(
    s.checkpointsOf(s.repoReal).at(-1).semantic_status,
    "succeeded",
    "规格变化必须让去重失效，否则会沿用基于旧规格的摘要",
  );
});

test("Claim 绑定到 Checkpoint 记录的 revision，而不是绑到最新", () => {
  const s = phase2("claim-revision", {
    summary: "完成",
    completed: [],
    current: [],
    next: [],
    blockers: [],
    decisions: [],
    claims: [{ criterion: "AC-2", status: "completed", text: "做完了" }],
  });
  s.write("x.txt", "1");
  const before = s.query("SELECT * FROM acceptance_criterion_revisions")[0];

  // 先建 Checkpoint（此时绑定的是 rev1），再改规格，最后才跑摘要——
  // 摘要是异步的，这个顺序在真实使用中随时可能发生
  s.abOk(["checkpoint"]);
  const cp = s.checkpointsOf(s.repoReal).at(-1);
  s.abOk(["task", "revise", "TASK-142", "--ac", "AC-2=改写后的可观察行为"]);
  s.abOk(["summarize", "--checkpoint", cp.checkpoint_id]);

  const claim = s.query("SELECT * FROM claims")[0];
  assert.equal(
    claim.criterion_revision_id,
    before.criterion_revision_id,
    "陈述基于旧规格作出，就必须绑在旧规格上",
  );
  const current = s
    .query("SELECT * FROM acceptance_criterion_revisions")
    .find((c) => c.criterion_revision_id !== before.criterion_revision_id);
  assert.ok(current, "应当已经产生新 revision");
  // 新 revision 还没有 Recipe，因此是 no_recipe（基线 P2）。关键是它没有被
  // 提升到 P0：基于旧规格作出的陈述不能给新规格的项加权。
  const v = pick(s.attention(), "verification_problem")[0];
  assert.equal(v.reason, "no_recipe");
  assert.equal(v.severity, "P2", "旧规格上的 Claim 不该给新规格的项加权");
  assert.ok(!v.message.includes("已声称完成"), "文案也不该改写");
});

test("归档只影响阶段二规则，命令输出必须说清这一点", () => {
  const s = ready("archive-scope");
  s.write("dirty.txt", "x");
  assert.ok(
    pick(s.attention(), "checkpoint_problem").some((i) => i.reason === "missing_facts"),
  );
  const out = s.abOk(["attempt", "archive", "--reason", "放弃"]);
  assert.ok(
    pick(s.attention(), "checkpoint_problem").some((i) => i.reason === "missing_facts"),
    "归档不得让阶段一的事实缺口消失",
  );
  assert.ok(
    out.stdout.includes("阶段一规则不受影响"),
    `输出不能宣称“不再参与 Attention 计算”：\n${out.stdout}`,
  );
});

// ---------------------------------------------------------------- 汇总
for (const [state, name, err] of results) {
  process.stdout.write(`${state}  ${name}\n`);
  if (err) {
    process.stdout.write(`      ${String(err.message).split("\n").join("\n      ")}\n`);
  }
}
cleanupAll();
process.stdout.write(`\n${results.length - failed}/${results.length} 通过\n`);
process.exit(failed ? 1 : 0);
