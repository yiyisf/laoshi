import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { auditEventsFile, readAuditEvents } from "../src/audit.js";
import { ConfigError, DEFAULT_CONFIG, loadConfig, type PipelineConfig } from "../src/config.js";
import { configView } from "../src/config-view.js";
import { evaluateConfigPolicy, evaluateRequirementPolicy, matchesAllowedModel } from "../src/governance.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const TSX_CLI = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const MAIN = path.join(ROOT, "engine", "src", "main.ts");
const DOCTOR = path.join(ROOT, "engine", "src", "doctor.ts");
const FAKE = path.join(ROOT, "engine", "test", "fake-runtime.ts");

function makeTmp(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

test("policy 仅限安装级配置：项目配置试图覆盖时被忽略，非法值报错，configView 正确展示", () => {
  const work = makeTmp("laoshi-policy-cfg-");
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, "config.example.json"), "utf8"));
  const cfgPath = path.join(work, "config.json");
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      ...base,
      agents: {
        builder: { provider: "claude/sonnet", modeId: "bypassPermissions" },
        reviewer: { provider: "codex/gpt-5", modeId: "full-access" },
      },
      policy: {
        mode: "report",
        requireQualityGate: true,
        requireDesignApproval: "always",
        allowedModels: ["claude/*", "codex/*"],
        maxBudgetTokens: 3000000,
      },
    }),
  );
  const repo = path.join(work, "app");
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, ".laoshi.json"), JSON.stringify({ policy: { mode: "off" } }));

  const loaded = loadConfig(cfgPath, repo);
  assert.equal(loaded.config.policy.mode, "report");
  assert.equal(loaded.config.policy.requireQualityGate, true);
  assert.ok(loaded.ignored.some((item) => item.includes("policy")));

  const view = configView(cfgPath, repo);
  const items = Object.fromEntries(view.groups.flatMap((g) => g.items).map((i) => [i.key, i]));
  assert.match(items.policy.display, /^只报告（必配质量门/);
  assert.equal(items.policy.scope, "machine_team");

  const enforcePath = path.join(work, "enforce.json");
  fs.writeFileSync(enforcePath, JSON.stringify({ ...base, agents: loaded.config.agents, policy: { mode: "enforce" } }));
  assert.throws(() => loadConfig(enforcePath), (e: Error) => e instanceof ConfigError && /只报告模式/.test(e.message));
});

test("matchesAllowedModel、evaluateConfigPolicy 与 evaluateRequirementPolicy 判定准确", () => {
  assert.equal(matchesAllowedModel("deepseek/deepseek-chat", ["deepseek/*"]), true);
  assert.equal(matchesAllowedModel("claude/sonnet", ["deepseek/*", "claude/sonnet"]), true);
  assert.equal(matchesAllowedModel("openai/gpt-5", ["deepseek/*", "claude/*"]), false);

  const offFindings = evaluateConfigPolicy({ ...DEFAULT_CONFIG, checks: [] });
  assert.deepEqual(offFindings, []);

  const cfg: PipelineConfig = {
    ...DEFAULT_CONFIG,
    agents: {
      builder: { provider: "deepseek/chat" },
      reviewer: { provider: "openai/gpt-5" },
      fallback: { provider: "anthropic/haiku" },
    },
    reviewPanel: { enabled: true, steps: ["code_review"], profiles: ["standard"], members: [{ provider: "google/gemini" }] },
    checks: [],
    designApproval: { mode: "ui", profiles: ["standard"], autoContinueHours: 0 },
    budget: { tokens: 5_000_000, warnPercent: 80 },
    platform: { adapter: "custom", custom: { approvals: "allow" } },
    policy: {
      mode: "report",
      requireHumanReview: ["standard"],
      requireQualityGate: true,
      requireDesignApproval: "always",
      requireExtensions: ["sec-scan"],
      allowedModels: ["deepseek/*"],
      maxBudgetTokens: 2_000_000,
      approvals: "ask",
    },
  };

  const staticFindings = evaluateConfigPolicy(cfg, { hasRepo: true });
  const rules = new Set(staticFindings.map((f) => f.rule));
  assert.deepEqual(
    rules,
    new Set(["requireQualityGate", "requireDesignApproval", "requireExtensions", "allowedModels", "maxBudgetTokens", "approvals"]),
  );
  assert.equal(staticFindings.filter((f) => f.rule === "allowedModels").length, 3);

  const dynFindings = evaluateRequirementPolicy(cfg.policy, {
    profile: "standard",
    status: "completed",
    totalTokens: 2_500_000,
    humanReviews: 0,
    acceptances: 0,
  });
  assert.deepEqual(new Set(dynFindings.map((f) => f.rule)), new Set(["requireHumanReview", "maxBudgetTokens"]));
  assert.deepEqual(
    evaluateRequirementPolicy(cfg.policy, {
      profile: "standard",
      status: "completed",
      totalTokens: 1_000_000,
      humanReviews: 1,
      acceptances: 0,
    }),
    [],
  );
});

test("doctor 只告警不失败，流水线启动在只报告模式下写 policy_mismatch 但不阻断运行", () => {
  const work = makeTmp("laoshi-policy-e2e-");
  const home = path.join(work, "laoshi-home");
  fs.mkdirSync(home, { recursive: true });
  const repo = path.join(work, "repo");
  const featureDir = "docs/features/20261201-policy-demo";
  fs.mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["checkout", "-q", "-b", "feature/20261201-policy-demo"], { cwd: repo });
  fs.mkdirSync(path.join(repo, featureDir), { recursive: true });
  fs.writeFileSync(
    path.join(repo, featureDir, "spec.md"),
    "# 组织策略检查验证\n\n- 状态：已确认（2026-12-01）\n\n## 5. 功能需求与验收标准\n\n### FR-1 验证\n- **AC-1.1** ...\n",
  );
  fs.writeFileSync(path.join(repo, ".laoshi.json"), JSON.stringify({ policy: { mode: "off" } }));

  const base = JSON.parse(fs.readFileSync(path.join(ROOT, "config.example.json"), "utf8"));
  const configPath = path.join(home, "config.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      ...base,
      agents: {
        builder: { provider: "claude/test-model", modeId: "bypassPermissions" },
        reviewer: { provider: "codex/test-model", modeId: "full-access" },
      },
      checks: [],
      designApproval: { mode: "off", profiles: ["quick", "standard"], autoContinueHours: 0 },
      policy: {
        mode: "report",
        requireHumanReview: ["standard"],
        requireQualityGate: true,
        requireDesignApproval: "always",
        requireExtensions: ["required-ext"],
        allowedModels: ["claude/*"],
        maxBudgetTokens: 1_000_000,
        approvals: null,
      },
      waitChunkSeconds: 0.05,
      permissionPollSeconds: 0.01,
      notifyMilestones: false,
      reviewAxes: { enabled: false, profiles: ["standard"] },
      watchdogMinutes: 0,
      selfHeal: false,
      answerQuestionsFirst: false,
    }),
  );

  const doctorOut = spawnSync(process.execPath, [TSX_CLI, DOCTOR, "--repo", repo, "--config", configPath, "--offline"], {
    env: { ...process.env, LAOSHI_HOME: home },
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.match(doctorOut.stdout, /⚠ 组织策略提醒（requireQualityGate）/);
  assert.match(doctorOut.stdout, /⚠ 组织策略提醒（allowedModels）/);
  assert.doesNotMatch(doctorOut.stdout, /✗ 组织策略/);

  const scenarioPath = path.join(work, "scenario.json");
  const eventsPath = path.join(work, "fake-events.jsonl");
  fs.writeFileSync(scenarioPath, JSON.stringify({ steps: {} }));

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LAOSHI_HOME: home,
    LAOSHI_USER: "policy-tester",
    REQ_PIPELINE_FAKE_RUNTIME: FAKE,
    FAKE_SCENARIO: scenarioPath,
    FAKE_EVENTS: eventsPath,
  };
  delete env.REQ_KIT_NO_RECORD;

  const res = spawnSync(
    process.execPath,
    [TSX_CLI, MAIN, "--repo", repo, "--feature", featureDir, "--config", configPath, "--origin-agent", "chat-1"],
    { env, encoding: "utf8", timeout: process.platform === "win32" ? 180_000 : 60_000 },
  );
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);

  const events = readAuditEvents(auditEventsFile(env));
  const policyEvents = events.filter((e) => e.category === "policy" && e.code === "policy_mismatch");
  const policyRules = new Set(policyEvents.map((e) => String(e.details.rule)));
  assert.ok(policyRules.has("policy_scope"), `缺少 policy_scope：${[...policyRules].join(", ")}`);
  assert.ok(policyRules.has("requireQualityGate"));
  assert.ok(policyRules.has("requireDesignApproval"));
  assert.ok(policyRules.has("requireExtensions"));
  assert.ok(policyRules.has("allowedModels"));
  assert.ok(policyRules.has("maxBudgetTokens"));
});
