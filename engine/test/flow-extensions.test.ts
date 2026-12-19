// O-F1–O-F5: checks that send problems to a fix step, human checks, before hooks, conditions,
// and the flow preview, run through the real pipeline with the fake runtime.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { apiStatus } from "../src/api.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import { validateExtensions, whenHolds } from "../src/extensions.js";
import { matchesPath } from "../src/gate.js";
import { describeFlow } from "../src/flow.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const TSX_CLI = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const MAIN = path.join(ROOT, "engine", "src", "main.ts");
const FAKE = path.join(ROOT, "engine", "test", "fake-runtime.ts");

test("扩展配置（O-F1～O-F4）：before / when / review / human 的校验", () => {
  const ok = validateExtensions([
    { id: "lint", title: "规范检查", after: "implement", kind: "script", command: "npm run lint", review: true, maxRounds: 3 },
    { id: "dba", title: "DBA 审批", before: "implement", kind: "human", who: "DBA", instructions: "看 design.md 的数据变更", when: { paths: ["db/**"] } },
    { id: "cases", title: "生成测试用例", before: "implement", kind: "ai", prompt: "写测试用例", when: { uiChange: true } },
  ]);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.extensions[1].before, "implement");
  assert.equal(ok.extensions[1].after, undefined);

  const bad = validateExtensions([
    { id: "a", title: "A", after: "design", before: "implement", kind: "script", command: "x" },
    { id: "b", title: "B", before: "design_review", kind: "script", command: "x" },
    { id: "c", title: "C", after: "design", kind: "script", command: "x", review: true },
    { id: "d", title: "D", after: "implement", kind: "human", review: true },
    { id: "e", title: "E", after: "implement", kind: "script", command: "x", when: { paths: [] } },
    { id: "f", title: "F", after: "implement", kind: "script", command: "x", when: { branch: "main" } },
    { id: "g", title: "G", after: "implement", kind: "script", command: "x", review: true, maxRounds: 9 },
  ]).errors.join("\n");
  for (const want of [/只能写 after 或 before/, /before 必须是/, /review 检查只能放在有代码可修的位置/, /human 类型不能设置 review/, /when\.paths 必须是非空/, /when 不认识：branch/, /maxRounds 必须是 1～5/]) {
    assert.match(bad, want);
  }
});

test("执行条件（O-F3）：路径模式与是否改界面；事实不明时不执行", () => {
  assert.ok(matchesPath("db/migrations/2026/x.sql", "db/migrations/**"));
  assert.ok(matchesPath("a/b/c.sql", "**/*.sql"));
  assert.ok(matchesPath("c.sql", "**/*.sql"));
  assert.ok(matchesPath("src/a.ts", "src"));
  assert.ok(!matchesPath("src/a/b.ts", "src/*.ts"));
  assert.equal(whenHolds({ paths: ["db/**"] }, { files: ["src/a.ts", "db/m.sql"], uiChange: null }).holds, true);
  assert.equal(whenHolds({ paths: ["db/**"] }, { files: ["src/a.ts"], uiChange: null }).holds, false);
  assert.equal(whenHolds({ paths: ["db/**"] }, { files: null, uiChange: null }).holds, false);
  assert.equal(whenHolds({ uiChange: true }, { files: [], uiChange: null }).holds, false);
  assert.equal(whenHolds({ uiChange: false }, { files: [], uiChange: false }).holds, true);
  assert.equal(whenHolds(undefined, { files: null, uiChange: null }).holds, true);
});

test("流程预览（O-F5）：按类型、档位列出核心步骤、扩展和停下等人的地方", () => {
  const { extensions } = validateExtensions([
    { id: "lint", title: "规范检查", after: "implement", kind: "script", command: "x", review: true },
    { id: "dba", title: "DBA 审批", before: "implement", kind: "human", who: "DBA" },
    { id: "only-defect", title: "缺陷专用", after: "design", kind: "script", command: "x", types: ["defect"] },
  ]);
  const config = { ...DEFAULT_CONFIG, extensions, designApproval: { mode: "always" as const, profiles: ["standard" as const], autoContinueHours: 0 } };
  const ids = describeFlow(config, { type: null, profile: "standard" }).map((n) => n.id);
  assert.deepEqual(ids, ["design", "design_review", "design_approval", "dba", "implement", "lint", "code_review", "handoff", "service_start", "verify", "report"]);
  assert.ok(describeFlow(config, { type: "defect", profile: "standard" }).some((n) => n.id === "only-defect"));
  assert.deepEqual(describeFlow(config, { type: "assessment", profile: "standard" }).map((n) => n.id), ["design", "design_review", "report"]);
  assert.ok(describeFlow(config, { type: null, profile: "standard", mode: "gated" }).some((n) => n.id === "phase_gate"));
  assert.equal(describeFlow(config, { type: null, profile: "standard", mode: "develop-only" }).at(-1)?.title, "研发报告");
});

test("流程预览与流水线一致：pipeline.ts 中每个扩展挂载点都出现在 flow.ts 中", () => {
  const pipeline = fs.readFileSync(path.join(ROOT, "engine", "src", "pipeline.ts"), "utf8");
  const flow = fs.readFileSync(path.join(ROOT, "engine", "src", "flow.ts"), "utf8");
  const used = new Set([...pipeline.matchAll(/runExtensions(Before|After)\(ctx, "(\w+)"\)/g)].map((m) => `${m[1] === "Before" ? "before" : "after"} ${m[2]}`));
  const described = new Set([...flow.matchAll(/ext\("(before|after)", "(\w+)"\)/g)].map((m) => `${m[1]} ${m[2]}`));
  assert.deepEqual([...used].sort(), [...described].sort());
});

function setup(extensions: unknown[]) {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-flow-ext-")));
  const repo = path.join(work, "repo");
  const featureDir = "docs/features/20261203-flow-ext";
  fs.mkdirSync(path.join(repo, featureDir), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["checkout", "-q", "-b", "feature/20261203-flow-ext"], { cwd: repo });
  fs.writeFileSync(path.join(repo, featureDir, "spec.md"), "# 扩展演示\n\n- 状态：已确认（2026-12-03）\n- 档位：快速\n\n## 5. 功能需求与验收标准\n\n### FR-1 演示\n- **AC-1.1** ...\n");
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, "config.example.json"), "utf8"));
  const configPath = path.join(work, "config.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      ...base,
      agents: { builder: { provider: "claude/test-model", modeId: "bypassPermissions" }, reviewer: { provider: "codex/test-model", modeId: "full-access" } },
      checks: [],
      designApproval: { mode: "off", profiles: ["quick", "standard"], autoContinueHours: 0 },
      specReview: "off",
      extensions,
      waitChunkSeconds: 0.05,
      permissionPollSeconds: 0.01,
      notifyMilestones: false,
      reviewAxes: { enabled: false, profiles: ["standard"] },
      watchdogMinutes: 0,
      selfHeal: false,
      answerQuestionsFirst: false,
    }),
  );
  const scenario = path.join(work, "scenario.json");
  fs.writeFileSync(scenario, JSON.stringify({ steps: {} }));
  const env: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: path.join(work, "home"), REQ_KIT_NO_RECORD: "1", REQ_PIPELINE_FAKE_RUNTIME: FAKE, FAKE_SCENARIO: scenario, FAKE_EVENTS: path.join(work, "events.jsonl") };
  delete env.PASEO_AGENT_ID;
  delete env.PASEO_AGENT_CWD;
  const run = (...extra: string[]) =>
    spawnSync(process.execPath, [TSX_CLI, MAIN, "--repo", repo, "--feature", featureDir, "--config", configPath, "--origin-agent", "chat-1", ...extra], {
      env,
      encoding: "utf8",
      timeout: process.platform === "win32" ? 180_000 : 90_000,
    });
  const state = () => JSON.parse(fs.readFileSync(path.join(repo, featureDir, ".pipeline", "state.json"), "utf8"));
  return { work, repo, featureDir, run, state };
}

test("流水线（O-F1/O-F3/O-F4）：检查型扩展发现问题 → 修复步骤 → 再检查通过；before 扩展先于实现；条件不满足时跳过", () => {
  const counter = "node -e \"const f='.check-count';const fs=require('fs');const n=(fs.existsSync(f)?+fs.readFileSync(f,'utf8'):0)+1;fs.writeFileSync(f,String(n));if(n===1){console.log('lint: 2 problems');process.exit(1)}\"";
  const { run, state, repo, featureDir } = setup([
    { id: "prep", title: "实现前准备", before: "implement", kind: "script", command: "node -e \"require('fs').writeFileSync('.prep', process.env.LAOSHI_HOOK_POSITION + ' ' + process.env.LAOSHI_HOOK)\"" },
    { id: "lint", title: "规范检查", after: "implement", kind: "script", command: counter, review: true, maxRounds: 2 },
    { id: "db-check", title: "数据库检查", after: "implement", kind: "script", command: "node -e \"process.exit(1)\"", when: { paths: ["db/**"] } },
  ]);
  const res = run();
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  const s = state();
  assert.equal(fs.readFileSync(path.join(repo, ".prep"), "utf8"), "before implement");
  assert.equal(s.results["ext:lint-r1"].verdict, "changes_required");
  assert.match(s.results["ext:lint-r1"].findings[0].suggestion, /lint: 2 problems/);
  assert.ok(s.results["ext-lint-fix-r1"], "检查发现问题后应运行修复步骤");
  assert.equal(s.results["ext:lint"].verdict, "pass");
  assert.equal(s.results["ext:lint"].rounds, 2);
  assert.equal(s.results["ext:db-check"].skipped, true);
  assert.equal(s.status, "completed");
  const shown = (apiStatus(repo, featureDir) as { extensions: Array<{ id: string; outcome: string; position: string }> }).extensions;
  assert.deepEqual(
    shown.map((x) => `${x.id}:${x.outcome}:${x.position}`),
    ["prep:passed:before", "lint:passed:after", "db-check:skipped:after"],
  );
});

test("流水线（O-F1）：修复轮次用完仍未通过时按 onFailure 停止", () => {
  const { run, state } = setup([{ id: "always-bad", title: "总是失败的检查", after: "code_review", kind: "script", command: "node -e \"process.exit(3)\"", review: true, maxRounds: 1 }]);
  const res = run();
  assert.notEqual(res.status, 0);
  const s = state();
  assert.ok(s.results["ext-always-bad-fix-r1"]);
  assert.equal(s.results["ext:always-bad"].verdict, "changes_required");
  assert.equal(s.status, "failed");
});

test("流水线（O-F2）：人工确认节点停下等待，req approve 后从这里继续", () => {
  const { run, state } = setup([{ id: "ux", title: "设计师确认", after: "design_review", kind: "human", who: "UI 设计师", instructions: "看 preview.md" }]);
  const first = run();
  assert.equal(first.status, 3, `${first.stdout}\n${first.stderr}`);
  let s = state();
  assert.equal(s.status, "waiting_for_approval");
  assert.equal(s.humanCheck.status, "waiting");
  assert.match(s.stopReason, /设计师确认.*UI 设计师.*看 preview\.md/);
  assert.equal(s.results.implement, undefined);

  const second = run("--approve");
  assert.equal(second.status, 0, `${second.stdout}\n${second.stderr}`);
  s = state();
  assert.equal(s.results["ext:ux"].approved, true);
  assert.equal(s.humanCheck, null);
  assert.ok(s.results.implement);
  assert.notEqual(s.approval?.status, "approved", "人工确认不应记为方案确认");
  assert.equal(s.status, "completed");
});
