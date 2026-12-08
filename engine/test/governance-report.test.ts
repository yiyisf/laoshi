import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { type AuditEvent, auditEventsFile } from "../src/audit.js";
import { DEFAULT_CONFIG, type PolicySettings } from "../src/config.js";
import { digestText } from "../src/digest.js";
import { governanceMain } from "../src/governance-cmd.js";
import { describeGovernance, governanceEventsCsv, summarizeGovernance } from "../src/governance-report.js";
import { type EventRecord, type RunRecord, runsFile } from "../src/records.js";
import { parsePeriod } from "../src/stats.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const TSX_CLI = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const API_CLI = path.join(ROOT, "engine", "src", "api.ts");
const DIGEST_CLI = path.join(ROOT, "engine", "src", "digest.ts");

function makeTmp(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function makeRun(overrides: {
  machine?: string;
  user?: string;
  project?: string;
  key?: string;
  name?: string;
  profile?: string;
  status?: string;
  outcome?: string | null;
  startedAt?: string;
  endedAt?: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
}): RunRecord {
  const project = overrides.project ?? "orders";
  const key = overrides.key ?? "req1";
  const name = overrides.name ?? "20261201-refund";
  return {
    schema: 1,
    kind: "run",
    machine: overrides.machine ?? "dev-a",
    kitVersion: "0.4.0",
    user: overrides.user ?? "alice",
    requirement: {
      key,
      project,
      codebase: { root: `/work/${project}`, remote: `git@git.internal:team/${project}.git` },
      name,
      title: name,
      type: null,
      profile: overrides.profile ?? "quick",
    },
    run: {
      startedAt: overrides.startedAt ?? "2026-12-01T09:00:00.000Z",
      endedAt: overrides.endedAt ?? "2026-12-01T09:30:00.000Z",
      attempt: 1,
      phase: null,
      phaseMode: "continuous",
      status: overrides.status ?? "completed",
      outcome: overrides.outcome === undefined ? "completed" : overrides.outcome,
      stopReason: null,
    },
    steps: [
      {
        key: "implement",
        stepId: "implement",
        phase: "develop",
        attempt: 1,
        round: null,
        startedAt: overrides.startedAt ?? "2026-12-01T09:00:00.000Z",
        endedAt: overrides.endedAt ?? "2026-12-01T09:30:00.000Z",
        minutes: 30,
        outcome: "done",
        inputTokens: overrides.inputTokens === undefined ? 10_000 : overrides.inputTokens,
        outputTokens: overrides.outputTokens === undefined ? 5_000 : overrides.outputTokens,
        costUsd: 0.1,
      },
    ],
    gate: { runs: 1, failed: 0 },
    agents: { builder: "claude/sonnet", reviewer: "codex/gpt-5" },
  };
}

function makeAudit(overrides: Partial<AuditEvent> & { id: string; code: AuditEvent["code"]; category: AuditEvent["category"]; severity: AuditEvent["severity"] }): AuditEvent {
  return {
    schema: 1,
    at: "2026-12-01T09:20:00.000Z",
    machine: "dev-a",
    kitVersion: "0.4.0",
    user: "alice",
    codebase: { root: "/work/orders", remote: "git@git.internal:team/orders.git" },
    requirement: {
      key: "req1",
      project: "orders",
      name: "20261201-refund",
      title: "退款改造",
      type: null,
      profile: "quick",
    },
    actor: "pipeline",
    reason: null,
    details: {},
    ...overrides,
  };
}

test("summarizeGovernance 聚合合规率、多维度统计、安全明细与动态策略评估", () => {
  const runs: RunRecord[] = [
    // alice / orders / req1: compliant
    makeRun({ machine: "dev-a", user: "alice", project: "orders", key: "req1", name: "20261201-a", profile: "quick" }),
    // bob / orders / req2: standard profile without human review + exceeds budget
    makeRun({
      machine: "dev-b",
      user: "bob",
      project: "orders",
      key: "req2",
      name: "20261201-b",
      profile: "standard",
      inputTokens: 120_000,
      outputTokens: 30_000,
    }),
    // alice / billing / req3: has deviation event
    makeRun({ machine: "dev-a", user: "alice", project: "billing", key: "req3", name: "20261201-c", profile: "quick" }),
  ];

  const auditEvents: AuditEvent[] = [
    // req3 has quality_gate_not_configured (warn deviation)
    makeAudit({
      id: "aud_1",
      user: "alice",
      codebase: { root: "/work/billing", remote: null },
      requirement: { key: "req3", project: "billing", name: "20261201-c", title: "对账", type: null, profile: "quick" },
      category: "deviation",
      code: "quality_gate_not_configured",
      severity: "warn",
    }),
    // security events: unresolved secret hit, resolved secret hit, danger command, auto-approved permission, manual deny
    makeAudit({
      id: "aud_2",
      user: "bob",
      requirement: { key: "req2", project: "orders", name: "20261201-b", title: "分账", type: null, profile: "standard" },
      category: "security",
      code: "secret_scan_hit",
      severity: "high",
      details: { rule: "aws-key", resolved: false },
    }),
    makeAudit({
      id: "aud_3",
      user: "alice",
      codebase: { root: "/work/billing", remote: null },
      requirement: { key: "req3", project: "billing", name: "20261201-c", title: "对账", type: null, profile: "quick" },
      category: "security",
      code: "secret_scan_hit",
      severity: "warn",
      details: { rule: "generic-token", resolved: true },
    }),
    makeAudit({
      id: "aud_4",
      user: "bob",
      requirement: { key: "req2", project: "orders", name: "20261201-b", title: "分账", type: null, profile: "standard" },
      category: "security",
      code: "danger_command",
      severity: "high",
      details: { commandPreview: "rm -rf /tmp/x" },
    }),
    makeAudit({
      id: "aud_5",
      user: "alice",
      category: "security",
      code: "permission_decision",
      severity: "info",
      details: { mode: "auto", decision: "approve" },
    }),
    makeAudit({
      id: "aud_6",
      user: "bob",
      requirement: { key: "req2", project: "orders", name: "20261201-b", title: "分账", type: null, profile: "standard" },
      category: "security",
      code: "permission_decision",
      severity: "info",
      details: { mode: "manual", decision: "deny" },
    }),
  ];

  // Duplicate aud_1 intentionally to test dedupe
  const policy: PolicySettings = {
    ...DEFAULT_CONFIG.policy,
    mode: "report",
    requireHumanReview: ["standard"],
    maxBudgetTokens: 100_000,
  };
  const period = parsePeriod({ since: "all" });
  const summary = summarizeGovernance({ runs, auditEvents: [...auditEvents, auditEvents[0]], period, policy });

  assert.equal(summary.schema, 1);
  assert.equal(summary.policy.configured, true);
  assert.equal(summary.policy.mode, "report");
  assert.deepEqual(summary.machines, ["dev-a", "dev-b"]);
  assert.equal(summary.summary.requirementsTotal, 3);
  // req1 has only severity=info security events -> compliant (1/3 = 0.333)
  assert.equal(summary.summary.compliantCount, 1);
  assert.equal(summary.summary.complianceRate, 0.333);
  // 1 deviation event (aud_1) + 2 dynamic policy findings on req2 (requireHumanReview + maxBudgetTokens) = 3
  assert.equal(summary.summary.deviationCount, 3);
  assert.equal(summary.summary.highSeverityCount, 2);
  assert.deepEqual(summary.summary.security, {
    secretHits: 2,
    secretUnresolved: 1,
    dangerCommands: 1,
    permissionDecisions: 2,
    autoApprovedPermissions: 1,
  });

  const usersByName = Object.fromEntries(summary.byDimension.users.map((u) => [u.user, u]));
  assert.equal(usersByName.alice.requirements, 2);
  assert.equal(usersByName.alice.compliant, 1);
  assert.equal(usersByName.alice.deviations, 1);
  assert.equal(usersByName.alice.securityEvents, 2);
  assert.equal(usersByName.bob.requirements, 1);
  assert.equal(usersByName.bob.compliant, 0);
  assert.equal(usersByName.bob.deviations, 2);
  assert.equal(usersByName.bob.securityEvents, 3);

  const cbByName = Object.fromEntries(summary.byDimension.codebases.map((c) => [c.codebase, c]));
  assert.equal(cbByName.orders.requirements, 2);
  assert.equal(cbByName.billing.requirements, 1);

  // Filters by user & category
  const onlyAliceSec = summarizeGovernance({
    runs,
    auditEvents,
    period,
    policy,
    filters: { user: "alice", category: "security" },
  });
  assert.equal(onlyAliceSec.events.length, 2);
  assert.equal(onlyAliceSec.summary.deviationCount, 0);

  // Markdown + UTF-8 BOM CSV formatting
  const md = describeGovernance(summary, { by: "codebase" });
  assert.match(md, /需求合规率：33\.3%（1\/3）/);
  assert.match(md, /## 按代码库[\s\S]*## 按成员/);
  const csv = governanceEventsCsv(summary.events);
  assert.ok(csv.startsWith("\uFEFF时间,级别,分类,事件代码,事件名称,成员,机器,项目,需求,详情"));
  assert.match(csv, /secret_scan_hit/);
});

test("governanceMain 支持 --export 与 --merge 跨机幂等去重合并并输出 --report / --json", () => {
  const work = makeTmp("laoshi-gov-merge-");
  try {
    const homeA = path.join(work, "home-a");
    const homeB = path.join(work, "home-b");
    const outDir = path.join(work, "out");
    const envA: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: homeA };
    const envB: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: homeB };
    delete envA.REQ_KIT_NO_RECORD;
    delete envB.REQ_KIT_NO_RECORD;

    const run1 = makeRun({ machine: "mac-a", user: "alice", key: "k1", name: "20261201-x", startedAt: "2026-12-01T08:00:00.000Z", endedAt: "2026-12-01T08:20:00.000Z" });
    const run2 = makeRun({ machine: "win-b", user: "bob", key: "k2", name: "20261201-y", startedAt: "2026-12-01T09:00:00.000Z", endedAt: "2026-12-01T09:20:00.000Z" });
    const sharedAudit = makeAudit({
      id: "aud_shared_1",
      machine: "mac-a",
      user: "alice",
      requirement: { key: "k1", project: "orders", name: "20261201-x", title: "x", type: null, profile: "quick" },
      category: "deviation",
      code: "phase_skipped",
      severity: "warn",
    });
    const auditB = makeAudit({
      id: "aud_b_2",
      machine: "win-b",
      user: "bob",
      requirement: { key: "k2", project: "orders", name: "20261201-y", title: "y", type: null, profile: "quick" },
      category: "security",
      code: "danger_command",
      severity: "high",
    });

    fs.mkdirSync(path.dirname(runsFile(envA)), { recursive: true });
    fs.writeFileSync(runsFile(envA), `${JSON.stringify(run1)}\n`, "utf8");
    fs.mkdirSync(path.dirname(auditEventsFile(envA)), { recursive: true });
    fs.writeFileSync(auditEventsFile(envA), `${JSON.stringify(sharedAudit)}\n`, "utf8");

    fs.mkdirSync(path.dirname(runsFile(envB)), { recursive: true });
    // Include run1 again in B plus run2; include sharedAudit again plus auditB
    const afterReview: EventRecord = {
      schema: 1,
      kind: "review",
      at: "2026-12-01T08:30:00.000Z",
      machine: "win-b",
      kitVersion: "0.4.0",
      requirement: { key: "k1", project: "orders", name: "20261201-x", title: "x" },
      review: { verdict: "approved", reviewer: "alice", items: 0, head: null },
    };
    fs.writeFileSync(runsFile(envB), `${JSON.stringify(run1)}\n${JSON.stringify(run2)}\n${JSON.stringify(afterReview)}\n`, "utf8");
    fs.mkdirSync(path.dirname(auditEventsFile(envB)), { recursive: true });
    fs.writeFileSync(auditEventsFile(envB), `${JSON.stringify(sharedAudit)}\n${JSON.stringify(auditB)}\n`, "utf8");

    const exportA = path.join(work, "a.jsonl");
    const exportB = path.join(work, "b.jsonl");
    assert.equal(governanceMain(["--since", "all", "--export", exportA], envA, work), 0);
    assert.equal(governanceMain(["--since", "all", "--export", exportB], envB, work), 0);
    assert.ok(fs.existsSync(exportA) && fs.existsSync(exportB));

    // Merge both exports into report directory
    assert.equal(governanceMain(["--since", "all", "--merge", exportA, exportB, "--report", "--out", outDir], envA, work), 0);
    const generated = fs.readdirSync(outDir);
    const mdName = generated.find((n) => n.startsWith("governance-report-") && n.endsWith(".md"));
    const csvName = generated.find((n) => n.startsWith("governance-events-") && n.endsWith(".csv"));
    assert.ok(mdName && csvName);

    const mdContent = fs.readFileSync(path.join(outDir, mdName), "utf8");
    // 2 unique requirements, neither compliant (sharedAudit on k1, auditB on k2) -> 0% (0/2), deviationCount=1 (not 2!)
    assert.match(mdContent, /需求合规率：0%（0\/2）；偏离次数：1；高严重级事件：1/);
    assert.match(mdContent, /mac-a、win-b/);

    const csvContent = fs.readFileSync(path.join(outDir, csvName), "utf8");
    assert.ok(csvContent.startsWith("\uFEFF"));
    const csvLines = csvContent.trim().split("\n");
    assert.equal(csvLines.length, 3); // header + 2 deduped audit events
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("laoshi api governance 输出 schema 1 合规数据并校验非法参数", () => {
  const work = makeTmp("laoshi-api-gov-");
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: work };
    delete env.REQ_KIT_NO_RECORD;
    fs.mkdirSync(path.dirname(auditEventsFile(env)), { recursive: true });
    fs.writeFileSync(
      auditEventsFile(env),
      `${JSON.stringify(makeAudit({ id: "aud_api_1", category: "deviation", code: "phase_skipped", severity: "warn" }))}\n`,
      "utf8",
    );

    const raw = execFileSync(process.execPath, [TSX_CLI, API_CLI, "governance", "--since", "all"], { env, encoding: "utf8" });
    const parsed = JSON.parse(raw.trim()) as { schema: number; kitVersion: string; data: { schema: number; summary: { deviationCount: number } } };
    assert.equal(parsed.schema, 1);
    assert.equal(parsed.data.schema, 1);
    assert.equal(parsed.data.summary.deviationCount, 1);

    const bad = spawnSync(process.execPath, [TSX_CLI, API_CLI, "governance", "--category", "invalid"], { env, encoding: "utf8" });
    assert.equal(bad.status, 1);
    const errJson = JSON.parse(bad.stdout.trim()) as { error: { code: string } };
    assert.equal(errJson.error.code, "bad_arguments");
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("digestText 与 digest --with-governance 附带合规与安全摘要", () => {
  // "最近 7 天" is counted back from now: the events must be recent, not a fixed date.
  const recent = new Date(Date.now() - 60 * 60_000).toISOString();
  const work = makeTmp("laoshi-digest-gov-");
  try {
    const repo = path.join(work, "demo-repo");
    const home = path.join(work, "home");
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(home, { recursive: true });

    const baseCfg = JSON.parse(fs.readFileSync(path.join(ROOT, "config.example.json"), "utf8"));
    const cfgPath = path.join(home, "config.json");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        ...baseCfg,
        agents: {
          builder: { provider: "claude/sonnet", modeId: "bypassPermissions" },
          reviewer: { provider: "codex/gpt-5", modeId: "full-access" },
        },
        policy: { mode: "report" },
      }),
    );

    const env: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: home };
    delete env.REQ_KIT_NO_RECORD;
    fs.mkdirSync(path.dirname(auditEventsFile(env)), { recursive: true });
    fs.writeFileSync(
      auditEventsFile(env),
      `${JSON.stringify(
        makeAudit({
          id: "aud_digest_1",
          requirement: { key: "r1", project: "demo-repo", name: "20261201-d", title: "d", type: null, profile: "quick" },
          category: "security",
          code: "danger_command",
          severity: "high",
          at: recent,
        }),
      )}\n`,
      "utf8",
    );

    const gov = summarizeGovernance({
      runs: [makeRun({ project: "demo-repo", key: "r1", name: "20261201-d", startedAt: recent, endedAt: recent })],
      auditEvents: [
        makeAudit({
          id: "aud_digest_1",
          requirement: { key: "r1", project: "demo-repo", name: "20261201-d", title: "d", type: null, profile: "quick" },
          category: "security",
          code: "danger_command",
          severity: "high",
          at: recent,
        }),
      ],
      period: parsePeriod({ since: "7d" }),
      policy: { ...DEFAULT_CONFIG.policy, mode: "report" },
    });

    const rendered = digestText("demo-repo", [], new Date(), 7, [], gov);
    assert.match(rendered, /合规与安全（最近 7 天）：/);
    assert.match(rendered, /危险命令 1/);

    const cliOut = execFileSync(process.execPath, [TSX_CLI, DIGEST_CLI, "--with-governance", "--repo", repo, "--config", cfgPath], {
      env,
      encoding: "utf8",
    });
    assert.match(cliOut, /合规与安全（最近 7 天）：/);
    assert.match(cliOut, /高严重级事件：1/);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});
