// O-P2/O-P3/O-P4/O-N2/O-N3/O-N6: prompt trimming for quick runs, evidence for code review findings,
// the code map, per-step agents and the review panel only for risky changes.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { READABLE_FILES } from "../src/api.js";
import { ConfigError, loadConfig } from "../src/config.js";
import { panelRiskOf } from "../src/pipeline.js";
import { forProfile } from "../src/prompts.js";
import { findingsEvidence } from "../src/steps.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const TSX_CLI = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const MAIN = path.join(ROOT, "engine", "src", "main.ts");
const FAKE = path.join(ROOT, "engine", "test", "fake-runtime.ts");

test("快速档提示词（O-P4）：去掉标记为 standard-only 的部分，标记本身不会出现", () => {
  const text = "A\n<!-- standard-only -->\nB\n<!-- /standard-only -->\nC\n";
  assert.equal(forProfile(text, "quick"), "A\nC\n");
  assert.equal(forProfile(text, "standard"), "A\nB\nC\n");
  const shared = fs.readFileSync(path.join(ROOT, "engine", "prompts", "00-shared-context.md"), "utf8");
  const quick = forProfile(shared, "quick");
  assert.ok(quick.length < shared.length);
  assert.doesNotMatch(quick, /standard-only|多轮的步骤/);
  assert.doesNotMatch(forProfile(shared, "standard"), /standard-only/);
  for (const keep of ["如实报告", "这是一台真实的机器", "结束方式", "context-pack.md"]) assert.match(quick, new RegExp(keep));
});

test("代码评审结果（O-P3）：阻塞和重要的意见必须带证据；建议和待核实不要求", () => {
  assert.equal(findingsEvidence({ verdict: "pass" }), null);
  assert.equal(findingsEvidence({ verdict: "pass", findings: [] }), null);
  assert.equal(findingsEvidence({ verdict: "pass", findings: [{ id: "CR-1", severity: "建议", title: "x" }, { id: "CR-2", severity: "待核实", title: "y" }] }), null);
  assert.equal(findingsEvidence({ verdict: "changes_required", findings: [{ id: "CR-1", severity: "阻塞", title: "x", evidence: "curl … 返回 200" }] }), null);
  const err = findingsEvidence({ verdict: "changes_required", findings: [{ id: "CR-1", severity: "阻塞", title: "x" }, { id: "CR-2", severity: "重要", title: "y", evidence: " " }] });
  assert.match(err ?? "", /CR-1、CR-2/);
  assert.match(err ?? "", /待核实/);
  assert.match(fs.readFileSync(path.join(ROOT, "engine", "prompts", "06-code-review.md"), "utf8"), /"evidence"/);
});

test("代码地图（O-P2）：方案设计写 context-pack.md，各步骤先读它；插件和看板可以读取", () => {
  assert.match(fs.readFileSync(path.join(ROOT, "engine", "prompts", "03-design.md"), "utf8"), /`context-pack\.md` 的内容/);
  assert.match(fs.readFileSync(path.join(ROOT, "engine", "prompts", "00-shared-context.md"), "utf8"), /先读代码地图/);
  assert.ok(READABLE_FILES.includes("context-pack.md"));
});

test("评审小组按风险启用（O-N3）：命中高风险路径或改动行数过线才启用；没配置时照旧", () => {
  assert.equal(panelRiskOf(null, { files: null, lines: null }).risky, true);
  const risk = { paths: ["src/auth/**", "db/migrations/"], minChangedLines: 300 };
  assert.equal(panelRiskOf(risk, { files: ["src/auth/login.ts"], lines: 10 }).risky, true);
  assert.equal(panelRiskOf(risk, { files: ["db/migrations/001.sql"], lines: 10 }).risky, true);
  assert.equal(panelRiskOf(risk, { files: ["src/ui/button.tsx"], lines: 450 }).risky, true);
  const low = panelRiskOf(risk, { files: ["src/ui/button.tsx"], lines: 12 });
  assert.equal(low.risky, false);
  assert.match(low.why, /不到 300 行/);
});

function writeConfig(dir: string, extra: Record<string, unknown>): string {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, "config.example.json"), "utf8"));
  const file = path.join(dir, "config.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      ...base,
      agents: { builder: { provider: "claude/strong", modeId: "bypassPermissions" }, reviewer: { provider: "codex/strong", modeId: "full-access" } },
      checks: [],
      designApproval: { mode: "off", profiles: ["quick", "standard"], autoContinueHours: 0 },
      specReview: "off",
      waitChunkSeconds: 0.05,
      permissionPollSeconds: 0.01,
      notifyMilestones: false,
      reviewAxes: { enabled: false, profiles: ["standard"] },
      watchdogMinutes: 0,
      selfHeal: false,
      answerQuestionsFirst: false,
      ...extra,
    }),
  );
  return file;
}

test("按步骤选模型（O-N2）：stepAgents 校验；指定的步骤用自己的 agent，其余按角色", () => {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-step-agents-")));
  assert.throws(() => loadConfig(writeConfig(work, { stepAgents: { nope: { provider: "claude/x" } } })), (e: Error) => e instanceof ConfigError && /没有这个步骤/.test(e.message));
  assert.throws(() => loadConfig(writeConfig(work, { stepAgents: { report: { provider: "bad" } } })), /stepAgents\.report\.provider 必须是/);

  const repo = path.join(work, "repo");
  const featureDir = "docs/features/20261203-step-agents";
  fs.mkdirSync(path.join(repo, featureDir), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["checkout", "-q", "-b", "feature/20261203-step-agents"], { cwd: repo });
  fs.writeFileSync(path.join(repo, featureDir, "spec.md"), "# 按步骤选模型\n\n- 状态：已确认（2026-12-03）\n- 档位：快速\n\n## 5. 功能需求与验收标准\n\n### FR-1 演示\n- **AC-1.1** ...\n");
  const configPath = writeConfig(work, { stepAgents: { report: { provider: "claude/cheap", modeId: "bypassPermissions" }, handoff: { provider: "claude/cheap", modeId: "bypassPermissions" } } });
  const scenario = path.join(work, "scenario.json");
  const events = path.join(work, "events.jsonl");
  fs.writeFileSync(scenario, JSON.stringify({ steps: {} }));
  const env: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: path.join(work, "home"), REQ_KIT_NO_RECORD: "1", REQ_PIPELINE_FAKE_RUNTIME: FAKE, FAKE_SCENARIO: scenario, FAKE_EVENTS: events };
  delete env.PASEO_AGENT_ID;
  delete env.PASEO_AGENT_CWD;
  const res = spawnSync(process.execPath, [TSX_CLI, MAIN, "--repo", repo, "--feature", featureDir, "--config", configPath, "--origin-agent", "chat-1"], { env, encoding: "utf8", timeout: 90_000 });
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  const starts = fs.readFileSync(events, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "start");
  const providerOf = (key: string) => starts.find((e) => e.key === key)?.provider;
  assert.equal(providerOf("report"), "claude/cheap");
  assert.equal(providerOf("handoff"), "claude/cheap");
  assert.equal(providerOf("design"), "claude/strong");
  assert.equal(providerOf("code_review-r1"), "codex/strong");
});
