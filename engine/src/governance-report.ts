// Organization governance aggregation, Markdown summary, and CSV export (0.4 G4/G5, docs/design/governance.md §4).
// Pure report-only computation: aggregates audit events, run records, and dynamic policy checks.

import path from "node:path";
import { AUDIT_CODE_LABELS, type AuditCategory, type AuditEvent, type AuditEventCode, dedupeAuditEvents } from "./audit.js";
import { DEFAULT_CONFIG, type PolicySettings } from "./config.js";
import { evaluateRequirementPolicy } from "./governance.js";
import type { Codebase } from "./identity.js";
import type { EventRecord, RunRecord } from "./records.js";
import { byRequirement, csvCell, dedupe, dedupeEvents, inPeriod, type Period } from "./stats.js";

export const GOVERNANCE_SCHEMA = 1;

export interface GovernanceFilters {
  user?: string | null;
  project?: string | null;
  category?: AuditCategory | null;
}

export interface GovernanceUserRow {
  user: string;
  requirements: number;
  compliant: number;
  deviations: number;
  securityEvents: number;
}

export interface GovernanceCodebaseRow {
  codebase: string;
  requirements: number;
  compliant: number;
  deviations: number;
  securityEvents: number;
}

export interface GovernanceCodeRow {
  code: string;
  label: string;
  category: AuditCategory;
  count: number;
}

export interface GovernanceSummary {
  schema: 1;
  period: { from: string | null; to: string | null; label: string };
  policy: { configured: boolean; mode: "off" | "report" };
  machines: string[];
  summary: {
    requirementsTotal: number;
    compliantCount: number;
    complianceRate: number | null;
    deviationCount: number;
    highSeverityCount: number;
    security: {
      secretHits: number;
      secretUnresolved: number;
      dangerCommands: number;
      permissionDecisions: number;
      autoApprovedPermissions: number;
    };
  };
  byDimension: {
    users: GovernanceUserRow[];
    codebases: GovernanceCodebaseRow[];
    codes: GovernanceCodeRow[];
  };
  events: AuditEvent[];
}

export interface SummarizeGovernanceInput {
  runs: RunRecord[];
  events?: EventRecord[];
  auditEvents: AuditEvent[];
  period: Period;
  policy?: PolicySettings;
  filters?: GovernanceFilters;
  maxEvents?: number;
}

function codebaseLabel(codebase: Codebase | null | undefined, project?: string | null): string {
  const proj = project?.trim();
  if (proj) return proj;
  if (codebase?.root) {
    const base = path.basename(codebase.root);
    if (base) return base;
  }
  if (codebase?.remote) {
    const clean = codebase.remote.replace(/\.git$/i, "");
    const tail = clean.split(/[/:]/).pop()?.trim();
    if (tail) return tail;
  }
  return "（未归属）";
}

function isPolicyConfigured(policy: PolicySettings): boolean {
  return (
    policy.mode !== "off" ||
    policy.requireQualityGate ||
    policy.requireDesignApproval !== "off" ||
    policy.requireHumanReview.length > 0 ||
    policy.requireExtensions.length > 0 ||
    policy.allowedModels !== null ||
    policy.maxBudgetTokens !== null ||
    policy.approvals !== null
  );
}

function isUnresolvedSecret(e: AuditEvent): boolean {
  if (e.code !== "secret_scan_hit") return false;
  if (e.details?.resolved === true) return false;
  if (e.severity === "high" || e.details?.resolved === false) return true;
  return typeof e.details?.unresolved === "number" && e.details.unresolved > 0;
}

function isAutoApprovedPermission(e: AuditEvent): boolean {
  if (e.code !== "permission_decision") return false;
  if (e.details?.decision === "deny") return false;
  return e.details?.mode === "auto" || e.details?.autoApproved === true;
}

/** Aggregates run records, after-run oversight events, and audit events for a period and optional filters. */
export function summarizeGovernance(input: SummarizeGovernanceInput): GovernanceSummary {
  const policy = input.policy ?? DEFAULT_CONFIG.policy;
  const filters = input.filters ?? {};
  const userFilter = filters.user?.trim().toLowerCase() || null;
  const projectFilter = filters.project?.trim().toLowerCase() || null;
  const categoryFilter = filters.category ?? null;
  const maxEvents = input.maxEvents ?? 200;

  const dedupedRuns = dedupe(input.runs);
  const dedupedAfterEvents = dedupeEvents(input.events ?? []);
  const dedupedAudit = dedupeAuditEvents(input.auditEvents);

  const runMatchesProject = (r: RunRecord) => {
    if (!projectFilter) return true;
    const label = codebaseLabel(r.requirement.codebase, r.requirement.project).toLowerCase();
    return r.requirement.project.toLowerCase() === projectFilter || label === projectFilter;
  };
  const runMatchesUser = (r: RunRecord) => !userFilter || (r.user ?? "").trim().toLowerCase() === userFilter;

  const periodRuns = dedupedRuns.filter((r) => inPeriod(r.run.endedAt, input.period) && runMatchesProject(r) && runMatchesUser(r));
  const activeKeySet = new Set(periodRuns.map((r) => `${r.requirement.project}\0${r.requirement.key}`));
  const allReqs = byRequirement(dedupedRuns.filter(runMatchesProject), dedupedAfterEvents);
  const activeReqs = allReqs.filter((q) => activeKeySet.has(`${q.project}\0${q.key}`));

  // Track latest run user & codebase label for each active requirement.
  const latestRunByReq = new Map<string, RunRecord>();
  for (const r of periodRuns) {
    const k = `${r.requirement.project}\0${r.requirement.key}`;
    const prev = latestRunByReq.get(k);
    if (!prev || prev.run.endedAt.localeCompare(r.run.endedAt) < 0) latestRunByReq.set(k, r);
  }

  const filteredAudit = dedupedAudit.filter((e) => {
    if (!inPeriod(e.at, input.period)) return false;
    if (userFilter && (e.user ?? "").trim().toLowerCase() !== userFilter) return false;
    if (projectFilter) {
      const proj = e.requirement?.project?.toLowerCase() ?? "";
      const cb = codebaseLabel(e.codebase, e.requirement?.project).toLowerCase();
      if (proj !== projectFilter && cb !== projectFilter) return false;
    }
    if (categoryFilter && e.category !== categoryFilter) return false;
    return true;
  });

  const userRows = new Map<string, GovernanceUserRow>();
  const ensureUser = (name: string): GovernanceUserRow => {
    let row = userRows.get(name);
    if (!row) {
      row = { user: name, requirements: 0, compliant: 0, deviations: 0, securityEvents: 0 };
      userRows.set(name, row);
    }
    return row;
  };

  const codebaseRows = new Map<string, GovernanceCodebaseRow>();
  const ensureCodebase = (name: string): GovernanceCodebaseRow => {
    let row = codebaseRows.get(name);
    if (!row) {
      row = { codebase: name, requirements: 0, compliant: 0, deviations: 0, securityEvents: 0 };
      codebaseRows.set(name, row);
    }
    return row;
  };

  let compliantCount = 0;
  let extraDynamicDeviations = 0;
  const evaluateDynamic = !categoryFilter || categoryFilter === "policy";

  for (const req of activeReqs) {
    const k = `${req.project}\0${req.key}`;
    const latestRun = latestRunByReq.get(k);
    const reqUser = latestRun?.user?.trim() || "（未记录）";
    const reqCodebase = codebaseLabel(latestRun?.requirement.codebase, req.project);

    const reqEvents = filteredAudit.filter(
      (e) =>
        e.requirement &&
        e.requirement.project === req.project &&
        (e.requirement.key === req.key || (!e.requirement.key && e.requirement.name === req.name)),
    );

    const totalTokens = req.inputTokens === null && req.outputTokens === null ? null : (req.inputTokens ?? 0) + (req.outputTokens ?? 0);
    const dynamicFindings = evaluateDynamic
      ? evaluateRequirementPolicy(policy, {
          profile: req.profile,
          status: req.status,
          totalTokens,
          humanReviews: req.afterRun.humanReviews,
          acceptances: req.afterRun.acceptance ? 1 : 0,
        })
      : [];

    const unrecordedDynamic = dynamicFindings.filter(
      (f) => !reqEvents.some((e) => e.code === "policy_mismatch" && e.details?.rule === f.rule),
    );
    extraDynamicDeviations += unrecordedDynamic.length;

    const compliant = !reqEvents.some((e) => e.severity === "warn" || e.severity === "high") && dynamicFindings.length === 0;
    if (compliant) compliantCount++;

    const uRow = ensureUser(reqUser);
    uRow.requirements++;
    if (compliant) uRow.compliant++;
    uRow.deviations += unrecordedDynamic.length;

    const cRow = ensureCodebase(reqCodebase);
    cRow.requirements++;
    if (compliant) cRow.compliant++;
    cRow.deviations += unrecordedDynamic.length;
  }

  const codeCounts = new Map<string, GovernanceCodeRow>();
  for (const e of filteredAudit) {
    const uName = e.user?.trim() || "（未记录）";
    const cName = codebaseLabel(e.codebase, e.requirement?.project);
    const uRow = ensureUser(uName);
    const cRow = ensureCodebase(cName);
    if (e.category === "deviation" || e.category === "policy") {
      uRow.deviations++;
      cRow.deviations++;
    } else if (e.category === "security") {
      uRow.securityEvents++;
      cRow.securityEvents++;
    }
    const existing = codeCounts.get(e.code);
    if (existing) {
      existing.count++;
    } else {
      codeCounts.set(e.code, {
        code: e.code,
        label: AUDIT_CODE_LABELS[e.code as AuditEventCode] ?? e.code,
        category: e.category,
        count: 1,
      });
    }
  }

  const deviationEventsCount = filteredAudit.filter((e) => e.category === "deviation" || e.category === "policy").length;
  const highSeverityCount = filteredAudit.filter((e) => e.severity === "high").length;
  const secretHits = filteredAudit.filter((e) => e.code === "secret_scan_hit").length;
  const secretUnresolved = filteredAudit.filter(isUnresolvedSecret).length;
  const dangerCommands = filteredAudit.filter((e) => e.code === "danger_command").length;
  const permissionDecisions = filteredAudit.filter((e) => e.code === "permission_decision").length;
  const autoApprovedPermissions = filteredAudit.filter(isAutoApprovedPermission).length;

  const requirementsTotal = activeReqs.length;
  const complianceRate = requirementsTotal === 0 ? null : Math.round((compliantCount / requirementsTotal) * 1000) / 1000;
  const machines = [...new Set([...periodRuns.map((r) => r.machine), ...filteredAudit.map((e) => e.machine)])].filter(Boolean).sort();
  const reverseEvents = [...filteredAudit].sort((a, b) => b.at.localeCompare(a.at)).slice(0, maxEvents);

  return {
    schema: GOVERNANCE_SCHEMA,
    period: {
      from: input.period.from?.toISOString() ?? null,
      to: input.period.to?.toISOString() ?? null,
      label: input.period.label,
    },
    policy: {
      configured: isPolicyConfigured(policy),
      mode: policy.mode,
    },
    machines,
    summary: {
      requirementsTotal,
      compliantCount,
      complianceRate,
      deviationCount: deviationEventsCount + extraDynamicDeviations,
      highSeverityCount,
      security: {
        secretHits,
        secretUnresolved,
        dangerCommands,
        permissionDecisions,
        autoApprovedPermissions,
      },
    },
    byDimension: {
      users: [...userRows.values()].sort((a, b) => b.deviations + b.securityEvents - (a.deviations + a.securityEvents) || b.requirements - a.requirements || a.user.localeCompare(b.user)),
      codebases: [...codebaseRows.values()].sort(
        (a, b) => b.deviations + b.securityEvents - (a.deviations + a.securityEvents) || b.requirements - a.requirements || a.codebase.localeCompare(b.codebase),
      ),
      codes: [...codeCounts.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)),
    },
    events: reverseEvents,
  };
}

function pct(rate: number | null): string {
  return rate === null ? "无运行需求" : `${Math.round(rate * 1000) / 10}%`;
}

/** Human-readable Markdown governance report in Chinese. */
export function describeGovernance(g: GovernanceSummary, options: { by?: "user" | "codebase" | "requirement" } = {}): string {
  const s = g.summary;
  const lines = [`# 流程合规与安全汇总（${g.period.label}）`, ""];
  const policyText = g.policy.mode === "report" ? "已启用（仅报告，不阻断）" : "未启用策略校验（仅记录客观流程偏离与安全事件）";
  lines.push(`- 组织策略状态：${policyText}`);
  lines.push(`- 汇总机器：${g.machines.length > 0 ? g.machines.join("、") : "（无记录）"}`);
  lines.push(
    `- 需求合规率：${s.requirementsTotal > 0 ? `${pct(s.complianceRate)}（${s.compliantCount}/${s.requirementsTotal}）` : "无运行需求"}；偏离次数：${s.deviationCount}；高严重级事件：${s.highSeverityCount}`,
  );
  lines.push(
    `- 安全事件：密钥扫描命中 ${s.security.secretHits}（未解决 ${s.security.secretUnresolved}）、危险命令 ${s.security.dangerCommands}、审批决定 ${s.security.permissionDecisions}（自动放行 ${s.security.autoApprovedPermissions}）`,
  );

  if (g.byDimension.codes.length > 0) {
    lines.push("", "## 按事件类型", "", "| 事件 | 分类 | 次数 |", "| --- | --- | --- |");
    for (const c of g.byDimension.codes) {
      lines.push(`| ${c.label}（\`${c.code}\`） | ${c.category} | ${c.count} |`);
    }
  }

  const showUsers = g.byDimension.users.length > 0;
  const showCodebases = g.byDimension.codebases.length > 0;
  const renderUsers = () => {
    if (!showUsers) return;
    lines.push("", "## 按成员", "", "| 成员 | 需求数 | 合规数 | 偏离次数 | 安全事件 |", "| --- | --- | --- | --- | --- |");
    for (const u of g.byDimension.users) {
      lines.push(`| ${u.user} | ${u.requirements} | ${u.compliant} | ${u.deviations} | ${u.securityEvents} |`);
    }
  };
  const renderCodebases = () => {
    if (!showCodebases) return;
    lines.push("", "## 按代码库", "", "| 代码库 | 需求数 | 合规数 | 偏离次数 | 安全事件 |", "| --- | --- | --- | --- | --- |");
    for (const c of g.byDimension.codebases) {
      lines.push(`| ${c.codebase} | ${c.requirements} | ${c.compliant} | ${c.deviations} | ${c.securityEvents} |`);
    }
  };

  if (options.by === "codebase") {
    renderCodebases();
    renderUsers();
  } else {
    renderUsers();
    renderCodebases();
  }

  const highlighted = g.events.filter((e) => e.severity === "high" || e.severity === "warn").slice(0, 20);
  if (highlighted.length > 0) {
    lines.push("", "## 最近告警事件（最多 20 条）", "");
    for (const e of highlighted) {
      const target = e.requirement ? `${e.requirement.project}/${e.requirement.name}` : "安装级";
      const label = AUDIT_CODE_LABELS[e.code as AuditEventCode] ?? e.code;
      lines.push(`- [${e.severity}] ${e.at.slice(0, 19).replace("T", " ")} | ${e.user} | ${target} | ${label}${e.reason ? `：${e.reason}` : ""}`);
    }
  }

  if (g.events.length === 0 && s.requirementsTotal === 0 && s.deviationCount === 0) {
    lines.push("", "这个时间段还没有审计事件或运行记录。");
  }

  return lines.join("\n");
}

/** One row per audit event; UTF-8 with BOM so spreadsheet apps open Chinese text properly. */
export function governanceEventsCsv(events: AuditEvent[]): string {
  const header = ["时间", "级别", "分类", "事件代码", "事件名称", "成员", "机器", "项目", "需求", "详情"];
  const rows = [header.join(",")];
  for (const e of events) {
    const label = AUDIT_CODE_LABELS[e.code as AuditEventCode] ?? e.code;
    const project = codebaseLabel(e.codebase, e.requirement?.project);
    const reqName = e.requirement?.name ?? "";
    const detailText = e.reason ?? JSON.stringify(e.details);
    rows.push(
      [e.at, e.severity, e.category, e.code, label, e.user, e.machine, project, reqName, detailText].map((v) => csvCell(v)).join(","),
    );
  }
  return `\uFEFF${rows.join("\n")}\n`;
}
