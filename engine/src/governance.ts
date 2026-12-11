// Organization governance policy evaluator (0.4 G2, docs/design/governance.md §3).
// Evaluates resolved install/project configs and requirement outcomes against `config.policy`
// in pure report-only mode (never mutates state or blocks runs in 0.4).

import type { AuditSeverity } from "./audit.js";
import type { AgentProfile, PipelineConfig, PolicyApprovalLevel, PolicySettings, ProfileName } from "./config.js";

export interface PolicyFinding {
  rule: string;
  severity: AuditSeverity;
  expected: string;
  actual: string;
  message: string;
  target?: string;
}

const APPROVAL_RANK: Record<PolicyApprovalLevel, number> = {
  off: 0,
  ui: 1,
  always: 2,
};

/** Checks whether a resolved "provider/model" matches at least one allowlist pattern (exact or trailing "*"). */
export function matchesAllowedModel(provider: string, patterns: string[]): boolean {
  const candidate = provider.trim();
  if (!candidate) return false;
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    if (pattern.endsWith("*")) {
      if (candidate.startsWith(pattern.slice(0, -1))) return true;
    } else if (candidate === pattern) {
      return true;
    }
  }
  return false;
}

function collectAgentTargets(config: PipelineConfig): Array<{ label: string; profile: AgentProfile }> {
  const list: Array<{ label: string; profile: AgentProfile }> = [
    { label: "agents.builder", profile: config.agents.builder },
    { label: "agents.reviewer", profile: config.agents.reviewer },
  ];
  if (config.agents.fallback) list.push({ label: "agents.fallback", profile: config.agents.fallback });
  for (const [step, profile] of Object.entries(config.stepAgents ?? {})) if (profile) list.push({ label: `stepAgents.${step}`, profile });
  if (config.reviewPanel.enabled) {
    config.reviewPanel.members.forEach((member, i) => {
      list.push({ label: `reviewPanel.members[${i}]`, profile: member });
    });
  }
  if (config.designProposals.enabled) {
    config.designProposals.members.forEach((member, i) => {
      list.push({ label: `designProposals.members[${i}]`, profile: member });
    });
  }
  return list;
}

/**
 * Evaluates effective configuration against `config.policy` when `mode === "report"`.
 * Returns an empty array when `mode === "off"`.
 */
export function evaluateConfigPolicy(
  config: PipelineConfig,
  options: { hasRepo?: boolean; profile?: ProfileName } = {},
): PolicyFinding[] {
  const policy = config.policy;
  if (!policy || policy.mode !== "report") return [];
  const findings: PolicyFinding[] = [];

  if (policy.requireQualityGate && options.hasRepo !== false && config.checks.length === 0) {
    findings.push({
      rule: "requireQualityGate",
      severity: "warn",
      expected: "checks.length > 0",
      actual: "0",
      message: "组织策略要求配置质量门检查（checks），当前项目未配置",
    });
  }

  if (APPROVAL_RANK[config.designApproval.mode] < APPROVAL_RANK[policy.requireDesignApproval]) {
    findings.push({
      rule: "requireDesignApproval",
      severity: "warn",
      expected: policy.requireDesignApproval,
      actual: config.designApproval.mode,
      message: `组织策略要求方案确认点至少为 ${policy.requireDesignApproval}，当前为 ${config.designApproval.mode}`,
    });
  }

  if (policy.requireExtensions.length > 0) {
    const installedIds = new Set(config.extensions.map((e) => e.id));
    for (const reqId of policy.requireExtensions) {
      if (!installedIds.has(reqId)) {
        findings.push({
          rule: "requireExtensions",
          severity: "warn",
          expected: reqId,
          actual: "missing",
          target: reqId,
          message: `组织策略要求挂载流程扩展「${reqId}」，当前生效配置中缺少该扩展`,
        });
      }
    }
  }

  if (policy.allowedModels !== null) {
    const patterns = policy.allowedModels;
    for (const { label, profile } of collectAgentTargets(config)) {
      if (typeof profile.provider !== "string" || !profile.provider.trim()) continue;
      if (!matchesAllowedModel(profile.provider, patterns)) {
        findings.push({
          rule: "allowedModels",
          severity: "warn",
          expected: patterns.join(", "),
          actual: profile.provider,
          target: label,
          message: `${label} 使用的模型「${profile.provider}」不在组织白名单（${patterns.join("、")}）内`,
        });
      }
    }
  }

  if (policy.maxBudgetTokens !== null) {
    const configured = config.budget.tokens;
    if (configured === null || configured > policy.maxBudgetTokens) {
      findings.push({
        rule: "maxBudgetTokens",
        severity: "warn",
        expected: `<= ${policy.maxBudgetTokens}`,
        actual: configured === null ? "unlimited" : String(configured),
        message:
          configured === null
            ? `组织策略要求设置单需求 token 预算上限（<= ${policy.maxBudgetTokens}），当前为不限`
            : `单需求 token 预算（${configured}）高于组织策略上限（${policy.maxBudgetTokens}）`,
      });
    }
  }

  if (policy.approvals !== null && config.platform && typeof config.platform === "object") {
    for (const [adapterId, section] of Object.entries(config.platform)) {
      if (adapterId === "adapter" || !section || typeof section !== "object" || Array.isArray(section)) continue;
      const raw = (section as Record<string, unknown>).approvals;
      if (typeof raw === "string" && raw !== policy.approvals) {
        findings.push({
          rule: "approvals",
          severity: "warn",
          expected: policy.approvals,
          actual: raw,
          target: `platform.${adapterId}.approvals`,
          message: `适配器「${adapterId}」审批策略为 ${raw}，与组织策略要求（${policy.approvals}）不一致`,
        });
      }
    }
  }

  return findings;
}

/**
 * Evaluates a single requirement run/record against dynamic organization rules
 * (`requireHumanReview` and actual `maxBudgetTokens` consumption).
 */
export function evaluateRequirementPolicy(
  policy: PolicySettings,
  input: {
    profile: string;
    status: string;
    totalTokens?: number | null;
    humanReviews?: number;
    acceptances?: number;
  },
): PolicyFinding[] {
  if (!policy || policy.mode !== "report") return [];
  const findings: PolicyFinding[] = [];

  if (
    input.status === "completed" &&
    policy.requireHumanReview.includes(input.profile as ProfileName) &&
    (input.humanReviews ?? 0) === 0 &&
    (input.acceptances ?? 0) === 0
  ) {
    findings.push({
      rule: "requireHumanReview",
      severity: "warn",
      expected: "humanReview >= 1 || acceptance >= 1",
      actual: "0",
      message: `${input.profile} 档已完成需求未留下人工代码评审或验收记录`,
    });
  }

  if (policy.maxBudgetTokens !== null && typeof input.totalTokens === "number" && input.totalTokens > policy.maxBudgetTokens) {
    findings.push({
      rule: "maxBudgetTokens",
      severity: "warn",
      expected: `<= ${policy.maxBudgetTokens}`,
      actual: String(input.totalTokens),
      message: `需求实际消耗 ${input.totalTokens} tokens，超过组织预算上限 ${policy.maxBudgetTokens}`,
    });
  }

  return findings;
}
