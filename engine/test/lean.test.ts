// ADR 0012: steps the engine does itself or leaves out, and its own look at the results.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../src/config.js";
import { describeFlow } from "../src/flow.js";
import { acVerdicts, checkCriteria, DEFAULT_STREAMLINE, handoffFrom, needsDesignReview, openIssues, riskOf, validateStreamline, verificationProblem } from "../src/lean.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const TSX_CLI = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const MAIN = path.join(ROOT, "engine", "src", "main.ts");
const FAKE = path.join(ROOT, "engine", "test", "fake-runtime.ts");

const DESIGN = "# 方案\n\n## 5. 影响范围与风险\n\n登录页的其他按钮。\n\n## 8. 运行方式\n\n`npm run dev`，端口 3000\n\n## 9. 假设\n\n- 文案不换行（界面）\n\n## 10. 阻塞问题\n\n无\n\n## 11. 影响摘要\n\n登录按钮的文字变成“提交审批”。\n";
const IMPLEMENTATION = "# 实现\n\n## 4. 验收标准与测试对照\n\n| AC-1.1 | login.test.ts |\n\n## 5. 测试与检查结果\n\n12 项通过\n\n## 7. 未完成事项和已知问题\n\n无\n";

test("低风险判断：文件数、高风险路径、阻塞问题、影响数据或权限的假设；缺少依据时照常审核", () => {
  const s = DEFAULT_STREAMLINE;
  assert.equal(needsDesignReview(DESIGN, ["src/login/Button.tsx", "test/login.test.ts"], s), null);
  assert.match(needsDesignReview(DESIGN, [], s)!, /没有列出/);
  assert.match(needsDesignReview(DESIGN, ["src/login/"], s)!, /只写到目录/);
  assert.match(needsDesignReview(DESIGN, ["a.ts", "b.ts", "c.ts", "d.ts"], s)!, /4 个文件/);
  for (const f of ["db/migrations/1.ts", "src/x.sql", "src/Auth/login.ts", "src/userPermission.ts", "package.json", "web/package.json", ".github/workflows/ci.yml", "Dockerfile"]) assert.ok(riskOf([f], s), f);
  assert.match(needsDesignReview(DESIGN.replace("阻塞问题\n\n无", "阻塞问题\n\n- 要不要通知？"), ["a.ts"], s)!, /有阻塞问题/);
  assert.match(needsDesignReview(DESIGN.replace("阻塞问题\n\n无", "阻塞问题\n\n没有确认是否要通知"), ["a.ts"], s)!, /有阻塞问题/);
  assert.match(needsDesignReview(DESIGN.replace(/## 10[\s\S]*?(?=## 11)/, ""), ["a.ts"], s)!, /没有写明/);
  assert.match(needsDesignReview(DESIGN.replace("（界面）", "（数据）"), ["a.ts"], s)!, /假设/);
  assert.deepEqual(validateStreamline(s), []);
  assert.match(validateStreamline({ ...s, handoff: 1, maxFiles: 0, x: 1 }).join(), /不认识：x.*handoff.*maxFiles/);
});

test("提测说明：取自方案和实现记录；缺少任何一节时交给 agent 写", () => {
  const facts = {
    title: "按钮文案",
    branch: "feature/x",
    base: "a".repeat(40),
    head: "b".repeat(40),
    design: DESIGN,
    implementation: `${IMPLEMENTATION}\n${IMPLEMENTATION.replace("12 项", "15 项")}`,
    checks: ["质量门：全部通过"],
    review: { rounds: 1, verdict: "changes_required", unreviewed: [{ id: "CR-1", severity: "重要", title: "没有处理重复点击", file: "a.ts", line: 3 }], suggestions: [] },
    hasVerifyGuide: false,
  };
  const text = handoffFrom(facts)!;
  for (const want of [/这次改了什么\n\n登录按钮的文字/, /怎么跑起来\n\n`npm run dev`/, /12 项通过[\s\S]*15 项通过/, /没有再评审的意见：\n\n- CR-1（重要）没有处理重复点击（a\.ts:3）/, /已知问题和未完成项\n\n无/]) assert.match(text, want);
  assert.equal(handoffFrom({ ...facts, design: DESIGN.replace(/## 11[\s\S]*/, "") }), null);
  assert.equal(handoffFrom({ ...facts, implementation: "" }), null);
});

test("验收标准核对：以结果表最后一行为准，证据里的“失败”不算结论；没有结论和前后矛盾的指出来", () => {
  const spec = "# x\n\n### FR-1 a\n- **AC-1.1** a\n- **AC-1.2** b\n- **AC-1.3** c\n\n### FR-2 b（可以以后再说）\n- **AC-2.1** d\n";
  const table = "| AC | 结论 | 证据 |\n| --- | --- | --- |\n| AC-1.1 输错密码 | **通过** | 登录失败时有提示 |\n| AC-1.2 | 不通过 | x |\n";
  assert.deepEqual([...acVerdicts(table)], [["AC-1.1", "pass"], ["AC-1.2", "fail"]]);
  const check = checkCriteria(spec, table);
  assert.deepEqual(check, { missing: ["AC-1.3"], failed: ["AC-1.2"], unverified: [] });
  assert.match(verificationProblem(check, true)!, /没有结论：AC-1\.3[\s\S]*AC-1\.2 不通过/);
  assert.doesNotMatch(verificationProblem(check, false)!, /不通过。/);
  const later = checkCriteria(spec, `${table}\n## 复验结果（第 1 轮）\n\n| AC-1.2 | 通过 | y |\n| AC-1.3 | 通过 | z |\n`);
  assert.equal(verificationProblem(later, true), null);
  assert.deepEqual(openIssues({ gateFailures: [], criteria: later, verify: "pass" }), []);
  assert.equal(openIssues({ gateFailures: ["test"], criteria: check, verify: "defects_remaining" }).length, 4);
});

test("流程预览写明哪些步骤会精简；关掉后不写", () => {
  const detail = (config: typeof DEFAULT_CONFIG, id: string) => describeFlow(config, { type: null, profile: "quick" }).find((n) => n.id === id)?.detail ?? "";
  assert.doesNotMatch(detail(DEFAULT_CONFIG, "design_review"), /不单独审核/, "默认保留独立的方案审核");
  assert.match(detail({ ...DEFAULT_CONFIG, streamline: { ...DEFAULT_STREAMLINE, designReview: true } }, "design_review"), /不单独审核/);
  assert.match(detail(DEFAULT_CONFIG, "handoff"), /由程序/);
  const off = { ...DEFAULT_CONFIG, streamline: { ...DEFAULT_STREAMLINE, handoff: false, designReview: false } };
  assert.doesNotMatch(detail(off, "design_review") + detail(off, "handoff"), /不单独审核|由程序/);
});

const FEATURE = "docs/features/20261228-lean";

function setup(steps: Record<string, unknown>, config: Record<string, unknown> = {}, scenario: Record<string, unknown> = {}) {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-lean-")));
  const repo = path.join(work, "repo");
  fs.mkdirSync(path.join(repo, FEATURE), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("checkout", "-q", "-b", "feature/20261228-lean");
  fs.writeFileSync(path.join(repo, FEATURE, "spec.md"), "# 按钮文案\n\n- 状态：已确认（2026-12-28）\n- 档位：快速\n\n### FR-1 文案\n- **AC-1.1** 改文字\n- **AC-1.2** 不换行\n");
  git("add", "-A");
  git("commit", "-q", "-m", "spec");
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, "config.example.json"), "utf8"));
  const configPath = path.join(work, "config.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      ...base,
      agents: { builder: { provider: "claude/test-model" }, reviewer: { provider: "codex/test-model" } },
      checks: [],
      specReview: "off",
      waitChunkSeconds: 0.05,
      notifyMilestones: false,
      watchdogMinutes: 0,
      selfHeal: false,
      ...config,
    }),
  );
  const documents = {
    design: { result: { has_runnable_service: false, files: ["src/Button.tsx"] }, writeFiles: { [`${FEATURE}/design.md`]: DESIGN } },
    implement: { writeFiles: { [`${FEATURE}/implementation.md`]: IMPLEMENTATION, "src/Button.tsx": "x\n" } },
  };
  const scenarioFile = path.join(work, "scenario.json");
  fs.writeFileSync(scenarioFile, JSON.stringify({ ...scenario, steps: { ...documents, ...steps } }));
  const eventsFile = path.join(work, "events.jsonl");
  const env: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: path.join(work, "home"), REQ_KIT_NO_RECORD: "1", REQ_PIPELINE_FAKE_RUNTIME: FAKE, FAKE_SCENARIO: scenarioFile, FAKE_EVENTS: eventsFile };
  delete env.PASEO_AGENT_ID;
  delete env.PASEO_AGENT_CWD;
  const res = spawnSync(process.execPath, [TSX_CLI, MAIN, "--repo", repo, "--feature", FEATURE, "--config", configPath, "--origin-agent", "chat-1"], { env, encoding: "utf8", timeout: process.platform === "win32" ? 180_000 : 90_000 });
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  const events = fs.readFileSync(eventsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return {
    starts: events.filter((e) => e.type === "start").map((e) => e.key as string),
    prompt: (key: string) => events.find((e) => e.type === "start" && e.key === key)?.prompt as string,
    asked: (key: string) => events.filter((e) => e.type === "followUp" && e.key === key).map((e) => e.text as string),
    state: JSON.parse(fs.readFileSync(path.join(repo, FEATURE, ".pipeline", "state.json"), "utf8")),
    doc: (f: string) => fs.readFileSync(path.join(repo, FEATURE, f), "utf8"),
    dirty: () => git("status", "--porcelain", "--", `${FEATURE}/handoff.md`).trim(),
  };
}

test("流水线：低风险小改动不单独审核方案，提测说明由程序整理；代码评审和报告写明，修复后没再评审的意见交给验证", () => {
  const t = setup({ code_review: { result: { verdict: "changes_required", findings: [{ id: "CR-1", severity: "重要", title: "重复点击", evidence: "点两次提交两次" }] } } }, { streamline: { designReview: true } });
  assert.deepEqual(t.starts, ["design", "implement", "code_review-r1", "review_fix-r1", "verify", "report"]);
  assert.match(t.prompt("code_review-r1"), /方案没有单独审核.*先判断方案本身/);
  assert.match(t.prompt("verify"), /没有再评审，请逐条实际验证.*CR-1（重要）重复点击/);
  assert.match(t.prompt("report"), /方案审核：没有单独执行/);
  assert.match(t.doc("handoff.md"), /提交审批/);
  assert.equal(t.dirty(), "");
  assert.equal(t.state.outcome, "completed");
});

test("流水线：关掉精简，或方案碰到高风险路径时，照常审核和写提测说明", () => {
  const usual = setup({});
  assert.deepEqual(usual.starts, ["design", "design_review-r1", "implement", "code_review-r1", "verify", "report"], "默认仍单独审核方案");
  const off = setup({}, { streamline: { handoff: false } });
  assert.deepEqual(off.starts, ["design", "design_review-r1", "implement", "code_review-r1", "handoff", "verify", "report"]);
  const risky = setup({ design: { result: { has_runnable_service: false, files: ["db/migrations/1.sql"] }, writeFiles: { [`${FEATURE}/design.md`]: DESIGN } } }, { streamline: { designReview: true } });
  assert.deepEqual(risky.starts, ["design", "design_review-r1", "implement", "code_review-r1", "verify", "report"]);
});

test("流水线：平台启动的服务通过健康检查时，不再单独做服务启动验证", () => {
  const t = setup(
    { design: { result: { has_runnable_service: true, files: ["src/Button.tsx"] }, writeFiles: { [`${FEATURE}/design.md`]: DESIGN } } },
    { phases: { mode: "continuous", verify: { serviceStart: true } } },
    { services: { names: ["web"] } },
  );
  assert.equal(t.starts.includes("service_start"), false);
  assert.match(t.doc("service-start.md"), /web → http/);
  assert.match(t.prompt("verify"), /管理的服务：web/);
});

test("流水线：验证漏了验收标准时让同一个 agent 补上；仍有不通过的，报告不能写“可以验收”", () => {
  const added = setup({ verify: { criteria: { "AC-1.2": "" } } });
  assert.equal(added.asked("verify").length, 1);
  assert.match(added.asked("verify")[0], /没有结论：AC-1\.2/);
  assert.equal(added.state.outcome, "completed");

  const open = setup({ verify: { criteria: { "AC-1.2": "无法验证" }, result: { result: "blocked" } } });
  assert.equal(open.asked("verify").length, 0);
  assert.match(open.prompt("report"), /不能是"已完成，可以验收".*AC-1\.2/);
  assert.equal(open.asked("report").length, 1);
  assert.equal(open.state.outcome, "completed_with_issues", "提醒后仍写“可以验收”的，以流水线的记录为准");
  assert.match(open.doc("report.md"), /## 流水线核对[\s\S]*AC-1\.2/);
});
