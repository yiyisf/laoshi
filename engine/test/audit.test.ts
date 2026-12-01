import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  AUDIT_CODE_LABELS,
  AUDIT_SCHEMA,
  appendAuditEvent,
  auditEventsFile,
  auditRequirementOf,
  dedupeAuditEvents,
  readAuditEvents,
  redactAuditValue,
} from "../src/audit.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const TSX_CLI = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const MAIN = path.join(ROOT, "engine", "src", "main.ts");
const FAKE = path.join(ROOT, "engine", "test", "fake-runtime.ts");

function makeTmp(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

test("audit 读写与去重：追加写入 schema 1 事件、跳过坏行、按 id 幂等去重", () => {
  const home = makeTmp("laoshi-audit-home-");
  const env: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: home, LAOSHI_USER: "alice" };
  delete env.REQ_KIT_NO_RECORD;

  assert.deepEqual(readAuditEvents(auditEventsFile(env)), []);
  assert.ok(Object.keys(AUDIT_CODE_LABELS).length >= 12);

  const e1 = appendAuditEvent(
    {
      at: "2026-12-01T10:00:00.000Z",
      category: "deviation",
      code: "quality_gate_not_configured",
      severity: "warn",
      actor: "pipeline",
      reason: "未配置检查命令",
      details: { attempt: 1, configuredChecks: 0 },
    },
    env,
  );
  const e2 = appendAuditEvent(
    {
      at: "2026-12-01T10:05:00.000Z",
      category: "security",
      code: "permission_decision",
      severity: "info",
      actor: "operator",
      reason: "手工批准",
      details: { decision: "approve" },
    },
    env,
  );
  assert.ok(e1 && e2);
  assert.equal(e1.schema, AUDIT_SCHEMA);
  assert.equal(e1.user, "alice");
  assert.match(e1.id, /^aud_\d{8}T\d{6}Z_[0-9a-f]{8}$/);

  // Torn/bad JSON lines should be skipped cleanly without breaking reads.
  fs.appendFileSync(auditEventsFile(env), "{invalid json\n{\"schema\":99}\n\n", "utf8");
  const read = readAuditEvents(auditEventsFile(env));
  assert.equal(read.length, 2);
  assert.deepEqual(dedupeAuditEvents([e2, e1, e1]).map((e) => e.id), [e1.id, e2.id]);
});

test("REQ_KIT_NO_RECORD=1 时不写审计账本；写入文本和 commandPreview 经过脱敏与截断", () => {
  const home = makeTmp("laoshi-audit-redact-");
  const offEnv: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: home, REQ_KIT_NO_RECORD: "1" };
  const skipped = appendAuditEvent(
    { category: "deviation", code: "phase_skipped", severity: "warn", actor: "pipeline", reason: "skip" },
    offEnv,
  );
  assert.equal(skipped, null);
  assert.equal(fs.existsSync(auditEventsFile(offEnv)), false);

  const env: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: home };
  delete env.REQ_KIT_NO_RECORD;

  const redacted = redactAuditValue({
    nested: ["Authorization: Bearer abcdef1234567890", "https://user:supersecret@git.internal/a.git"],
    token: "sk-proj-abcdefghijklmnopqrstuvwxyz1234",
  }) as { nested: string[]; token: string };
  assert.doesNotMatch(JSON.stringify(redacted), /abcdef1234567890|supersecret|sk-proj-abcdefgh/);

  const longReason = `${"x".repeat(520)} Bearer secret_token_value`;
  const longCmd = `curl -H "Authorization: Bearer my_secret_987654" ${"a".repeat(260)}`;
  const ev = appendAuditEvent(
    {
      category: "security",
      code: "danger_command",
      severity: "high",
      actor: "agent",
      reason: longReason,
      details: {
        commandPreview: longCmd,
        note: "https://bot:pass1234@example.internal/repo",
      },
    },
    env,
  );
  assert.ok(ev);
  assert.ok((ev.reason?.length ?? 0) <= 500);
  const preview = String(ev.details.commandPreview);
  assert.ok(preview.length <= 200);
  assert.doesNotMatch(preview, /my_secret_987654/);
  assert.doesNotMatch(String(ev.details.note), /pass1234/);
});

test("auditRequirementOf 从仓库与 spec.md 构建代码库及需求信息，流水线运行真实写入审计事件", () => {
  const work = makeTmp("laoshi-audit-e2e-");
  const home = path.join(work, "laoshi-home");
  const repo = path.join(work, "demo-repo");
  const featureDir = "docs/features/20261201-audit-demo";

  fs.mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["checkout", "-q", "-b", "feature/20261201-audit-demo"], { cwd: repo });
  fs.mkdirSync(path.join(repo, featureDir), { recursive: true });
  fs.writeFileSync(
    path.join(repo, featureDir, "spec.md"),
    "# 审计打点验证需求\n\n- 状态：已确认（2026-12-01）\n\n## 5. 功能需求与验收标准\n\n### FR-1 验证\n- **AC-1.1** ...\n",
  );

  const meta = auditRequirementOf({ repo, featureDir, profile: "quick" });
  assert.equal(meta.requirement.title, "审计打点验证需求");
  assert.equal(meta.requirement.project, "demo-repo");
  assert.equal(meta.codebase.root, fs.realpathSync(repo));

  const base = JSON.parse(fs.readFileSync(path.join(ROOT, "config.example.json"), "utf8"));
  const configPath = path.join(work, "config.json");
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
      specReview: "off",
      extensions: [
        {
          id: "warn-script",
          title: "告警扩展",
          after: "design",
          kind: "script",
          command: "node -e \"process.exit(2)\"",
          onFailure: "warn",
        },
      ],
      waitChunkSeconds: 0.05,
      permissionPollSeconds: 0.01,
      notifyMilestones: false,
      reviewAxes: { enabled: false, profiles: ["standard"] },
      watchdogMinutes: 0,
      selfHeal: false,
      answerQuestionsFirst: false,
    }),
  );

  const scenarioPath = path.join(work, "scenario.json");
  const eventsPath = path.join(work, "fake-events.jsonl");
  fs.writeFileSync(scenarioPath, JSON.stringify({ steps: {} }));

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LAOSHI_HOME: home,
    LAOSHI_USER: "audit-tester",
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
  const codes = new Set(events.map((e) => e.code));
  assert.ok(codes.has("extension_skipped_or_failed"), `缺少 extension_skipped_or_failed：${[...codes].join(", ")}`);
  assert.ok(codes.has("design_approval_bypassed"), `缺少 design_approval_bypassed：${[...codes].join(", ")}`);
  assert.ok(codes.has("quality_gate_not_configured"), `缺少 quality_gate_not_configured：${[...codes].join(", ")}`);
  assert.ok(codes.has("review_skipped_or_bypassed"), `缺少 review_skipped_or_bypassed：${[...codes].join(", ")}`);
  assert.equal(events.every((e) => e.requirement?.title === "审计打点验证需求" && e.user === "audit-tester"), true);
});
