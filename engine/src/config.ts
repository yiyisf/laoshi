import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type ExtensionStep, mergeExtensions, validateExtensions } from "./extensions.js";
import { DEFAULT_STREAMLINE, type StreamlineSettings, validateStreamline } from "./lean.js";
import { type McpServerConfig, validateMcpServers } from "./mcp-client.js";
import { type IntegrationConfig, validateIntegrations } from "./integrations.js";
import { NOTIFIER_EVENT_TYPES, type NotifierConfig } from "./notifiers.js";
import type { StepId } from "./steps.js";

/** O-N2: steps that can have their own agent (stepAgents); the review panel and proposals have their own settings. */
export const STEP_AGENT_STEPS: readonly string[] = [
  "spec_review",
  "design",
  "design_review",
  "design_revise",
  "implement",
  "code_review",
  "review_fix",
  "handoff",
  "service_start",
  "verify",
  "defect_fix",
  "reverify",
  "report",
];

export interface AgentProfile {
  /**
   * Name (or ID) of a platform agent profile to take the settings from, e.g. "实现".
   * Resolved against the daemon when a run starts; fields written next to it win.
   * See the adapter
   */
  platformProfile?: string;
  /**
   * "provider/model", split at the first "/". Examples: "claude/claude-sonnet-5",
   * "pi/anthropic/claude-sonnet-5" (Pi model IDs carry their own "upstream/model").
   * Run `npm run smoke -- check` to list what your daemon offers. Required unless
   * platformProfile is given.
   */
  provider?: string;
  /**
   * Provider mode. Use one that does not stop for approvals, e.g. "bypassPermissions" (Claude)
   * or "full-access" (Codex). Omit it for providers without modes, such as Pi.
   */
  modeId?: string;
  thinkingOptionId?: string;
  /** Provider feature toggles, e.g. { "auto_accept": true } for OpenCode. */
  featureValues?: Record<string, unknown>;
  /** Provider-native options, passed through unchanged. */
  options?: Record<string, unknown>;
}

/** Settings ready to launch an agent: a platform agent profile, if named, has been resolved. */
export type ResolvedProfile = AgentProfile & { provider: string };

export function isResolved(profile: AgentProfile): profile is ResolvedProfile {
  return typeof profile.provider === "string" && profile.provider.includes("/");
}

export interface ReviewPanelMember extends AgentProfile {
  /** Short name shown in titles and the consolidated review, e.g. "安全视角". */
  name?: string;
  /** Extra focus for this member, appended to its prompt, e.g. "重点检查权限和数据安全". */
  focus?: string;
}

export interface ReviewPanelSettings {
  enabled: boolean;
  /** Which reviews use the panel (first round only; later rounds check fixes with the single reviewer). */
  steps: Array<"design_review" | "code_review">;
  /** Which profiles use the panel. */
  profiles: ProfileName[];
  /** Reviewers that run in parallel; the configured reviewer then consolidates their findings. */
  members: ReviewPanelMember[];
  /**
   * O-N3: use the panel only for risky changes: any changed (for the design review: planned) file
   * matching `paths`, or at least `minChangedLines` changed lines (code review). Every time when absent.
   */
  risk?: { paths?: string[]; minChangedLines?: number } | null;
}

export type ProfileName = "quick" | "standard";

export const PROFILE_NAMES: readonly ProfileName[] = ["quick", "standard"];

export const PROFILE_LABELS: Record<ProfileName, string> = { quick: "快速", standard: "标准" };

export interface ProfileSettings {
  /** Maximum number of rounds for each review/fix loop. */
  rounds: { designReview: number; codeReview: number; defectFix: number };
  /** Run the service start check when the design says the project has a long-running service. */
  serviceStart: boolean;
}

/**
 * How the develop phase (design → code review → handoff) and the verify phase
 * (service start → verification → defect fixes) relate. See ADR 0022.
 * - continuous: verification follows straight away (the behaviour before 1.7)
 * - gated: the run stops after the handoff ("研发完成，待测试验证"); someone starts the verify phase later
 * - develop-only: the run ends after the handoff with a development report; people test by hand
 */
export type PhaseMode = "continuous" | "gated" | "develop-only";

export const PHASE_MODES: readonly PhaseMode[] = ["continuous", "gated", "develop-only"];

export const PHASE_MODE_LABELS: Record<PhaseMode, string> = { continuous: "连续", gated: "分阶段", "develop-only": "只做研发" };

/** Where the verify phase checks the result: services started here, or an environment deployed for testing. */
export type VerifyEnvironment = "local" | "deployed";

/** What the verify phase does with defects: fix and re-verify, hand back to a new develop round, or only record them. */
export type DefectHandling = "fix" | "handback" | "report";

export interface VerifyPhaseSettings {
  environment: VerifyEnvironment;
  /** Agents for the verify-phase steps, per role; a role left out uses the top-level agents. */
  agents: Partial<Record<"builder" | "reviewer", AgentProfile>>;
  defects: DefectHandling;
  /** Run the service start check in the verify phase; null: as the profile says. Ignored for "deployed". */
  serviceStart: boolean | null;
}

export interface PhaseSettings {
  mode: PhaseMode;
  verify: VerifyPhaseSettings;
}

/**
 * Requirement types with their own playbook (see playbooks.ts and ADR 0023). The spec's
 * "- 类型：" line picks one; anything else (新需求, 小改动) runs the normal flow.
 */
export type RequirementType = "defect" | "refactor" | "assessment";

export const REQUIREMENT_TYPES: readonly RequirementType[] = ["defect", "refactor", "assessment"];

export const REQUIREMENT_TYPE_LABELS: Record<RequirementType, string> = { defect: "缺陷修复", refactor: "重构", assessment: "评估" };

/**
 * One project check the engine runs itself (the quality gate): formatting, lint, type
 * check, tests, build. Commands should read the same on every system (see /laoshi-setup).
 */
export interface CheckDef {
  /** Short name, e.g. "lint", "web 测试". */
  name: string;
  command: string;
  /** Directory to run in, relative to the repository root; default the root. */
  cwd?: string;
  /**
   * Run only when the change touches these paths (prefixes like "web/", or globs with *);
   * default: `cwd` when given, otherwise always. Lets a monorepo check only changed modules.
   */
  paths?: string[];
  /** Minutes before the check is stopped; default qualityGate.timeoutMinutes. */
  timeoutMinutes?: number;
}

export interface QualityGateSettings {
  /** How many times the step agent is asked to fix newly failing checks before the run moves on. */
  fixAttempts: number;
  /** Default time limit of one check. */
  timeoutMinutes: number;
}

/** A repository the step agents may read but never change (e.g. the backend of a frontend project). */
export interface RelatedRepo {
  /** Name used in prompts and reports, e.g. "后端". */
  name: string;
  /** Path on this machine: absolute, "~/…", or relative to the project's checkout. */
  path: string;
  /** What it is for, e.g. "提供登录和订单接口". */
  role?: string;
}

/**
 * 1.12: after the push, a draft merge request made with the machine's own GitLab (or other)
 * command, logged in beforehand. Placeholders: {branch} {target} {title} {description} {card}
 * {cardUrl}. Never merged by req-kit.
 */
export interface MergeRequestSettings {
  command: string;
  args: string[];
  /** Branch the merge request targets; default: the remote's default branch (origin/HEAD), else main. */
  target?: string | null;
  /** Arguments that check the command is logged in (req doctor), e.g. ["auth", "status"]. */
  check?: string[] | null;
  timeoutSeconds?: number;
}

export interface PipelineConfig {
  /**
   * laoshi: the agent platform the pipeline runs on. `adapter` picks the adapter under
   * adapters/<id>/ (runtime-loader.ts); `<id>` (laoshi M2c) holds that adapter's own settings,
   * e.g. { "adapter": "<id>", "<id>": { … } }. Install-level only.
   */
  platform: { adapter: string } & Record<string, unknown>;
  /** laoshi M2c: who uses this install (ADR 0007); LAOSHI_USER wins, else the system user name. Install-level only. */
  user: string | null;
  daemonUrl: string;
  /** Name of the environment variable holding the daemon password, if the daemon has one. */
  daemonPasswordEnv: string;
  /**
   * builder and reviewer; `fallback` (1.12, optional) is used when a step's own agent keeps
   * failing (rate limits or quota after the retries, an agent error): the step is run once
   * more with it instead of stopping.
   */
  agents: Record<"builder" | "reviewer", AgentProfile> & { fallback?: AgentProfile | null };
  /**
   * O-N2: a different agent for some steps, e.g. a cheaper model for the report and the handoff
   * note, a stronger one for the design; the other steps use `agents` by their role. Like
   * `agents`, it can be set per platform (platform.<id>.stepAgents).
   */
  stepAgents: Partial<Record<StepId, AgentProfile>>;
  /**
   * 1.12: handle failures without a person where that is safe: wait once more for a step that
   * runs over its time, redo a step once after an agent error or an invalid result file.
   */
  selfHeal: boolean;
  /**
   * 1.12: questions the design review says only the requester can decide go to the builder
   * first, who answers what the code, the documents and the spec settle; only the real
   * business choices, each with a recommended answer, reach the requester.
   */
  answerQuestionsFirst: boolean;
  /** Profile used when neither --profile nor the spec names one. */
  defaultProfile: ProfileName;
  profiles: Record<ProfileName, ProfileSettings>;
  stepTimeoutMinutes: Record<StepId, number>;
  /** Send short progress notes to the chat at key points (design settled, review done, fixing defects). */
  notifyMilestones: boolean;
  /** Length of one waitForFinish() call. Long waits are split so a dropped connection costs little. */
  waitChunkSeconds: number;
  /** How often to re-check an agent that is waiting for a permission decision. */
  permissionPollSeconds: number;
  /** How many times to ask an agent to fix a missing or invalid result file. */
  resultFollowUps: number;
  /** Create step agents as subagents of the chat that launched the pipeline. */
  attachToOriginChat: boolean;
  /** Archive each step agent after its step completes. */
  archiveStepAgents: boolean;
  /** Machine config only: path of a team config file merged between the machine and project configs. */
  teamConfig: string | null;
  /** Range of req-kit versions this team or project expects, e.g. ">=1.2.0 <2". Checked, never enforced. */
  requiredVersion: string | null;
  /**
   * How laoshi keeps itself up to date (ADR 0009, bin/update.mjs): "auto" installs a new version of
   * the channel `delayHours` after it was published, "notify" only says there is one. Machine or
   * team config only.
   */
  update: { mode: "auto" | "notify" | "off"; channel: "latest" | "beta"; delayHours: number };
  /** Optional review panel: several reviewers in parallel, then a consolidation. Off by default. */
  reviewPanel: ReviewPanelSettings;
  /** External notifiers (e.g. an internal IM). Machine or team config only. */
  notifiers: NotifierConfig[];
  /**
   * O-U3: where people open the requirement board (`laoshi board`, or the board hosted by a
   * platform plugin), e.g. "http://127.0.0.1:7788/". Notifications then carry a link that opens
   * the requirement there, where its pending decision can be made. Machine or team config.
   */
  boardUrl: string | null;
  /**
   * 1.12: how to reach people by name, for notifiers that send to a person: the requester's
   * name as the card shows it → their accounts, e.g. { "张广祥": { "um": "ZHANGGX001" } }.
   * Machine or team config only.
   */
  people: Record<string, Record<string, string>>;
  /** External systems kept in step with requirements, e.g. an ALM's CLI (1.9). Machine or team config only: they run commands. */
  integrations: IntegrationConfig[];
  /** Per integration name, values for its {field.*} placeholders; a project's file may set these (e.g. its project id). */
  integrationDefaults: Record<string, Record<string, string>>;
  /**
   * Pushing the branch of a requirement that started from a card, once development is done and
   * the handoff is written (1.10). Off by default; machine or team config only. Never forced,
   * only to branches under `branchPrefix`, never merged.
   */
  push: { enabled: boolean; remote: string; branchPrefix: string; mergeRequest?: MergeRequestSettings | null };
  /**
   * Which cards this repository takes (1.10, written by /laoshi-setup in the project's file): the
   * system, its space (project id) and subsystems; `titleKeywords` tells apart repositories
   * that share a subsystem (e.g. "message-service", "后端").
   */
  cardSource: { system: string; projectId: string | null; subsystems: string[]; titleKeywords: string[] } | null;
  /**
   * The intake process (1.11, `req factory`): how often it looks for new cards, which title tags
   * mark a card for it, and how many requirements it starts per look at most. Machine or team
   * config only.
   */
  factory: { pollMinutes: number; titleTags: string[]; maxNewPerPoll: number };
  /**
   * 1.12: a requirement from a card that is small (quick profile) and has nothing to answer
   * starts this many hours after its summary is on the card, unless the requester objects; 0: off.
   */
  autoConfirm: { hours: number };
  /**
   * 1.13: tokens (input + output, all steps and attempts) one requirement may use before the
   * pipeline stops to ask; null: no limit. A notice at warnPercent; continuing gives one more budget.
   */
  budget: { tokens: number | null; warnPercent: number };
  /**
   * 1.13: interrupt a step agent's search of a very large directory (the whole disk, the home
   * directory, ~/.m2, the global node_modules, …) after a minute, and any search after `minutes`,
   * and tell it how to find what it needs instead. `paths`: more directories never to search whole.
   */
  scanGuard: import("./scan-guard.js").ScanGuardSettings;
  /**
   * 1.14: stop a step agent's dangerous commands (push, publish, cluster changes, remote databases
   * and hosts, deleting outside the repository, downloaded scripts) and tell the person.
   * `production`: text that marks production systems (host names, addresses); `allow`: regular
   * expressions of commands that are allowed after all.
   */
  dangerGuard: import("./danger-guard.js").DangerGuardSettings;
  /** 1.14: look for keys, tokens and passwords in what the requirement added (quality gate, before push). `allow`: files never scanned. */
  secretScan: import("./secret-scan.js").SecretScanSettings;
  /** Automatic retries of a step after a transient error (rate limit, dropped connection). */
  retry: { attempts: number; backoffSeconds: number[] };
  /**
   * "auto": when the chat's workspace has platform service definitions, the pipeline starts
   * them through the platform (supervised, own port per worktree) for the service start and
   * verification steps, and stops them afterwards. "off": step agents start services themselves.
   */
  platformServices: "auto" | "off";
  /** How long to wait for platform-managed services to report healthy. */
  serviceReadySeconds: number;
  /** Warn before a run when a provider's subscription window is at least this full (percent); 0 turns it off. */
  quotaWarnPercent: number;
  /**
   * Parallel design proposals: before the design step, several agents (different models
   * work best) each propose an approach; the design step compares them and decides.
   * Members default to the builder and the reviewer. Off by default (it costs extra runs).
   */
  designProposals: { enabled: boolean; profiles: ProfileName[]; members: ReviewPanelMember[] };
  /** "auto": tell verification steps to use the platform's browser tools for web pages when they are on. */
  browserVerify: "auto" | "off";
  /** When /laoshi offers the independent spec review before confirmation: "standard" (standard profile only), "always", "off". */
  specReview: "standard" | "always" | "off";
  /** Machine-wide limit on pipelines running at once; later ones queue. 0: no limit. */
  maxConcurrentPipelines: number;
  /** How often a queued pipeline checks for a free slot. */
  queuePollSeconds: number;
  /** Remind the chat (a platform schedule) when a decision has been waited for this long; 0: never. */
  waitingReminderHours: number;
  /** After a stop caused by a transient error, continue automatically after this many minutes (through the chat); 0: never. */
  autoResumeMinutes: number;
  /** How many automatic continuations per attempt. */
  autoResumeMax: number;
  /** Ask the chat to check on a running pipeline this often and continue it if the process died; 0: off. */
  watchdogMinutes: number;
  /** Develop and verify phases: continuous (default), gated, or develop-only, plus verify-phase options. */
  phases: PhaseSettings;
  /** Requirement types whose playbook is used; a type left out runs the normal flow. */
  requirementTypes: RequirementType[];
  /** Project checks for the quality gate; empty: no gate. Usually in the project config, written by /laoshi-setup. */
  checks: CheckDef[];
  qualityGate: QualityGateSettings;
  /**
   * Slice-by-slice implementation: when the design splits the work into vertical slices,
   * each slice is implemented by a fresh agent, committed and checked on its own.
   */
  slices: { profiles: ProfileName[]; max: number };
  /** Repositories the steps may read for reference, never change. */
  relatedRepos: RelatedRepo[];
  /** Maximum number of additional joint repositories in one requirement (default 2, up to 10). */
  maxJointRepos: number;
  /**
   * Design confirmation point (1.8): after the design review, show the requester what they
   * will get (preview.md, a prototype for UI changes) and wait for "yes" before writing code.
   * mode "ui": only when the design says the change is visible in the UI; "always"; "off".
   * autoContinueHours > 0: carry on with the design after that long without an answer.
   */
  designApproval: { mode: "off" | "ui" | "always"; profiles: ProfileName[]; autoContinueHours: number };
  /**
   * Code review in two axes (1.8): the first round runs a spec reviewer (is every AC done, is
   * anything outside the scope) and a standards reviewer (project conventions, tests, security)
   * in parallel; the reviewer consolidates. A configured review panel takes precedence.
   */
  reviewAxes: { enabled: boolean; profiles: ProfileName[] };
  /**
   * Controlled flow extensions (M3): custom AI/skill or shell script steps attached after
   * fixed core stages, without altering the core pipeline skeleton.
   */
  extensions: ExtensionStep[];
  /** Steps the engine does itself or leaves out when that loses nothing (ADR 0012). */
  streamline: StreamlineSettings;
  /** Company platforms' MCP servers that "mcp" extensions call, by name (machine or team configuration only). */
  mcpServers: Record<string, McpServerConfig>;
  /** Organization governance policy (0.4 G2, report-only in 0.4; install-level only). */
  policy: PolicySettings;
}

export type PolicyMode = "off" | "report";
export type PolicyApprovalLevel = "off" | "ui" | "always";

export interface PolicySettings {
  mode: PolicyMode;
  requireHumanReview: ProfileName[];
  requireQualityGate: boolean;
  requireDesignApproval: PolicyApprovalLevel;
  requireExtensions: string[];
  allowedModels: string[] | null;
  maxBudgetTokens: number | null;
  approvals: "ask" | "allow" | null;
}

export const DEFAULT_CONFIG: PipelineConfig = {
  platform: { adapter: "paseo" }, // platform-name: the default adapter, as in req-kit
  user: null,
  daemonUrl: "ws://127.0.0.1:6767/ws",
  daemonPasswordEnv: "PASEO_DAEMON_PASSWORD", // platform-name: req-kit 1.x default, read by that adapter
  agents: {
    builder: { provider: "claude/CHANGE-ME", modeId: "bypassPermissions" },
    reviewer: { provider: "codex/CHANGE-ME", modeId: "full-access" },
  },
  stepAgents: {},
  defaultProfile: "standard",
  profiles: {
    quick: { rounds: { designReview: 1, codeReview: 1, defectFix: 1 }, serviceStart: false },
    standard: { rounds: { designReview: 2, codeReview: 3, defectFix: 3 }, serviceStart: true },
  },
  stepTimeoutMinutes: {
    design: 60,
    design_review: 30,
    design_revise: 30,
    implement: 240,
    code_review: 45,
    review_fix: 90,
    service_start: 30,
    verify: 120,
    defect_fix: 120,
    reverify: 90,
    report: 30,
    handoff: 30,
    panel_review: 45,
    spec_review: 20,
    design_proposal: 45,
  },
  notifyMilestones: true,
  waitChunkSeconds: 600,
  permissionPollSeconds: 30,
  resultFollowUps: 2,
  attachToOriginChat: true,
  archiveStepAgents: false,
  teamConfig: null,
  requiredVersion: null,
  update: { mode: "auto", channel: "latest", delayHours: 24 },
  reviewPanel: { enabled: false, steps: ["design_review", "code_review"], profiles: ["standard"], members: [] },
  notifiers: [],
  boardUrl: null,
  people: {},
  integrations: [],
  integrationDefaults: {},
  push: { enabled: false, remote: "origin", branchPrefix: "req/" },
  cardSource: null,
  factory: { pollMinutes: 5, titleTags: ["[AI]", "【AI】"], maxNewPerPoll: 3 },
  autoConfirm: { hours: 0 },
  budget: { tokens: null, warnPercent: 80 },
  scanGuard: { enabled: true, minutes: 5, paths: [] },
  dangerGuard: { enabled: true, production: [], allow: [] },
  secretScan: { enabled: true, allow: [] },
  retry: { attempts: 2, backoffSeconds: [60, 300] },
  platformServices: "auto",
  serviceReadySeconds: 120,
  quotaWarnPercent: 85,
  designProposals: { enabled: false, profiles: ["standard"], members: [] },
  browserVerify: "auto",
  specReview: "standard",
  maxConcurrentPipelines: 0,
  queuePollSeconds: 60,
  waitingReminderHours: 24,
  autoResumeMinutes: 30,
  autoResumeMax: 2,
  watchdogMinutes: 60,
  selfHeal: true,
  answerQuestionsFirst: true,
  phases: { mode: "continuous", verify: { environment: "local", agents: {}, defects: "fix", serviceStart: null } },
  requirementTypes: ["defect", "refactor", "assessment"],
  checks: [],
  qualityGate: { fixAttempts: 2, timeoutMinutes: 20 },
  slices: { profiles: ["standard"], max: 6 },
  relatedRepos: [],
  maxJointRepos: 2,
  designApproval: { mode: "ui", profiles: ["standard"], autoContinueHours: 0 },
  reviewAxes: { enabled: true, profiles: ["standard"] },
  extensions: [],
  streamline: DEFAULT_STREAMLINE,
  mcpServers: {},
  policy: {
    mode: "off",
    requireHumanReview: [],
    requireQualityGate: false,
    requireDesignApproval: "off",
    requireExtensions: [],
    allowedModels: null,
    maxBudgetTokens: null,
    approvals: null,
  },
};

/** Project file, at the repository root, that overrides the install-level configuration (laoshi M2c). */
export const PROJECT_CONFIG_FILE = ".laoshi.json";
/** req-kit's name for it: still read when the repository has no .laoshi.json. */
export const LEGACY_PROJECT_CONFIG_FILE = ".requirement-pipeline.json";

/** The repository's project configuration file: .laoshi.json, else the legacy name when only that exists. */
export function projectConfigPath(repo: string): string {
  const current = path.join(repo, PROJECT_CONFIG_FILE);
  const legacy = path.join(repo, LEGACY_PROJECT_CONFIG_FILE);
  return !fs.existsSync(current) && fs.existsSync(legacy) ? legacy : current;
}

/** Settings that describe this install, not a project; a team or project file may not change them. */
export const MACHINE_ONLY_KEYS = ["daemonUrl", "daemonPasswordEnv", "teamConfig", "platform", "user"] as const;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * laoshi M2e: req-kit 1.x's names for settings that are now neutral, read as the new ones:
 * the old profile key in any agent setting → `platformProfile`, the old top-level services key → `platformServices`.
 * The new name wins when a file has both.
 */
export function normalizeLegacyKeys<T>(raw: T): T {
  const LEGACY_PROFILE = "pa" + "seoProfile"; // platform-name: legacy key of req-kit 1.x
  const LEGACY_SERVICES = "pa" + "seoServices"; // platform-name: legacy key of req-kit 1.x
  const walk = (value: unknown, top: boolean): unknown => {
    if (Array.isArray(value)) return value.map((v) => walk(v, false));
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      if (key === LEGACY_PROFILE) {
        if (value.platformProfile === undefined) out.platformProfile = v;
      } else if (top && key === LEGACY_SERVICES) {
        if (value.platformServices === undefined) out.platformServices = v;
      } else out[key] = walk(v, false);
    }
    return out;
  };
  return walk(raw, true) as T;
}

function readJson(file: string, label: string): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new ConfigError(`${label}不是合法的 JSON（${file}）：${(error as Error).message}`);
  }
  if (!isRecord(raw)) throw new ConfigError(`${label}的顶层必须是对象（${file}）`);
  return normalizeLegacyKeys(raw);
}

/** Layers `raw` over `base`. Agents are replaced per role; nested settings are merged per key. */
function merge(base: PipelineConfig, raw: Record<string, unknown>): PipelineConfig {
  const merged: PipelineConfig = { ...base, ...(raw as Partial<PipelineConfig>) };
  merged.agents = { ...base.agents, ...(isRecord(raw.agents) ? raw.agents : {}) } as PipelineConfig["agents"];
  merged.stepAgents = { ...base.stepAgents, ...(isRecord(raw.stepAgents) ? raw.stepAgents : {}) } as PipelineConfig["stepAgents"];
  // Integration defaults add up by integration and field: the team sets the shared ones, a project its own.
  if (isRecord(raw.integrationDefaults)) {
    const combined: Record<string, Record<string, string>> = { ...base.integrationDefaults };
    for (const [name, fields] of Object.entries(raw.integrationDefaults)) {
      combined[name] = { ...(combined[name] ?? {}), ...(isRecord(fields) ? (fields as Record<string, string>) : {}) };
    }
    merged.integrationDefaults = combined;
  }
  // A platform that is not an object is kept as written so that validate() rejects it.
  merged.platform = (
    isRecord(raw.platform) ? { ...base.platform, ...raw.platform } : (raw.platform ?? base.platform)
  ) as PipelineConfig["platform"];
  merged.push = { ...base.push, ...(isRecord(raw.push) ? raw.push : {}) } as PipelineConfig["push"];
  merged.factory = { ...base.factory, ...(isRecord(raw.factory) ? raw.factory : {}) } as PipelineConfig["factory"];
  merged.autoConfirm = { ...base.autoConfirm, ...(isRecord(raw.autoConfirm) ? raw.autoConfirm : {}) } as PipelineConfig["autoConfirm"];
  merged.budget = { ...base.budget, ...(isRecord(raw.budget) ? raw.budget : {}) } as PipelineConfig["budget"];
  merged.scanGuard = { ...base.scanGuard, ...(isRecord(raw.scanGuard) ? raw.scanGuard : {}) } as PipelineConfig["scanGuard"];
  merged.dangerGuard = { ...base.dangerGuard, ...(isRecord(raw.dangerGuard) ? raw.dangerGuard : {}) } as PipelineConfig["dangerGuard"];
  merged.secretScan = { ...base.secretScan, ...(isRecord(raw.secretScan) ? raw.secretScan : {}) } as PipelineConfig["secretScan"];
  if (isRecord(raw.cardSource)) {
    const c = raw.cardSource;
    merged.cardSource = {
      system: c.system as string,
      projectId: c.projectId === undefined || c.projectId === null ? null : String(c.projectId),
      subsystems: (c.subsystems ?? []) as string[],
      titleKeywords: (c.titleKeywords ?? []) as string[],
    };
  }
  merged.stepTimeoutMinutes = {
    ...base.stepTimeoutMinutes,
    ...(isRecord(raw.stepTimeoutMinutes) ? raw.stepTimeoutMinutes : {}),
  } as PipelineConfig["stepTimeoutMinutes"];

  const profiles = { ...base.profiles };
  // COMPAT: configs written before profiles existed had a top-level "rounds" for the standard run.
  if (isRecord(raw.rounds)) {
    profiles.standard = { ...profiles.standard, rounds: { ...profiles.standard.rounds, ...raw.rounds } };
  }
  if (isRecord(raw.profiles)) {
    for (const name of PROFILE_NAMES) {
      const override = raw.profiles[name];
      if (!isRecord(override)) continue;
      profiles[name] = {
        ...profiles[name],
        ...(override as Partial<ProfileSettings>),
        rounds: { ...profiles[name].rounds, ...(isRecord(override.rounds) ? override.rounds : {}) },
      };
    }
  }
  merged.profiles = profiles;
  merged.retry = { ...base.retry, ...(isRecord(raw.retry) ? (raw.retry as Partial<PipelineConfig["retry"]>) : {}) };
  merged.reviewPanel = { ...base.reviewPanel, ...(isRecord(raw.reviewPanel) ? (raw.reviewPanel as Partial<ReviewPanelSettings>) : {}) };
  merged.designProposals = {
    ...base.designProposals,
    ...(isRecord(raw.designProposals) ? (raw.designProposals as Partial<PipelineConfig["designProposals"]>) : {}),
  };
  const rawPhases = isRecord(raw.phases) ? raw.phases : {};
  const rawVerify = isRecord(rawPhases.verify) ? rawPhases.verify : {};
  merged.phases = {
    ...base.phases,
    ...(rawPhases as Partial<PhaseSettings>),
    verify: {
      ...base.phases.verify,
      ...(rawVerify as Partial<VerifyPhaseSettings>),
      agents: { ...base.phases.verify.agents, ...(isRecord(rawVerify.agents) ? rawVerify.agents : {}) },
    },
  };
  merged.qualityGate = { ...base.qualityGate, ...(isRecord(raw.qualityGate) ? (raw.qualityGate as Partial<QualityGateSettings>) : {}) };
  merged.slices = { ...base.slices, ...(isRecord(raw.slices) ? (raw.slices as Partial<PipelineConfig["slices"]>) : {}) };
  merged.designApproval = {
    ...base.designApproval,
    ...(isRecord(raw.designApproval) ? (raw.designApproval as Partial<PipelineConfig["designApproval"]>) : {}),
  };
  merged.reviewAxes = { ...base.reviewAxes, ...(isRecord(raw.reviewAxes) ? (raw.reviewAxes as Partial<PipelineConfig["reviewAxes"]>) : {}) };
  merged.policy = { ...base.policy, ...(isRecord(raw.policy) ? (raw.policy as Partial<PolicySettings>) : {}) };
  merged.streamline = (raw.streamline === undefined || isRecord(raw.streamline) ? { ...base.streamline, ...((raw.streamline as object | undefined) ?? {}) } : raw.streamline) as PipelineConfig["streamline"];
  if (isRecord(raw.mcpServers)) merged.mcpServers = { ...base.mcpServers, ...(raw.mcpServers as PipelineConfig["mcpServers"]) };
  if (raw.extensions !== undefined) {
    if (Array.isArray(raw.extensions) && Array.isArray(base.extensions)) {
      const checked = validateExtensions(raw.extensions);
      merged.extensions = checked.errors.length === 0 ? mergeExtensions(base.extensions, checked.extensions) : (raw.extensions as ExtensionStep[]);
    } else {
      merged.extensions = raw.extensions as ExtensionStep[];
    }
  }
  delete (merged as unknown as Record<string, unknown>).rounds;
  return merged;
}

function validateProvider(label: string, profile: unknown, opts?: { allowPlaceholder?: boolean }): void {
  if (isRecord(profile) && profile.platformProfile !== undefined) {
    if (typeof profile.platformProfile !== "string" || profile.platformProfile.trim() === "") {
      throw new ConfigError(`${label}.platformProfile 必须是平台中 agent profile 的名称`);
    }
    if (profile.provider === undefined) return;
  }
  if (!isRecord(profile) || typeof profile.provider !== "string") {
    throw new ConfigError(`${label}.provider 缺失（或用 platformProfile 写平台中 agent profile 的名称）`);
  }
  const slash = profile.provider.indexOf("/");
  if (slash <= 0 || slash === profile.provider.length - 1) {
    throw new ConfigError(`${label}.provider 必须是 "provider/model" 格式，当前为 "${profile.provider}"`);
  }
  if (!opts?.allowPlaceholder && profile.provider.includes("CHANGE-ME")) {
    throw new ConfigError(`${label}.provider 还是示例值，请在终端运行配置向导 laoshi configure，也可以手工填写真实的 provider/model`);
  }
}

function validatePanel(panel: ReviewPanelSettings): void {
  if (typeof panel.enabled !== "boolean") throw new ConfigError("reviewPanel.enabled 必须是 true 或 false");
  if (!Array.isArray(panel.steps) || !panel.steps.every((s) => s === "design_review" || s === "code_review")) {
    throw new ConfigError('reviewPanel.steps 只能包含 "design_review" 和 "code_review"');
  }
  if (!Array.isArray(panel.profiles) || !panel.profiles.every((p) => PROFILE_NAMES.includes(p))) {
    throw new ConfigError('reviewPanel.profiles 只能包含 "quick" 和 "standard"');
  }
  if (!Array.isArray(panel.members)) throw new ConfigError("reviewPanel.members 必须是数组");
  if (panel.enabled && panel.members.length === 0) {
    throw new ConfigError("开启了 reviewPanel，但 reviewPanel.members 为空。请至少配置一位成员（建议 2–3 位，使用不同的模型）");
  }
  panel.members.forEach((member, i) => validateProvider(`reviewPanel.members[${i}]`, member));
  if (panel.risk !== undefined && panel.risk !== null) {
    const risk = panel.risk as Record<string, unknown>;
    if (!isRecord(risk)) throw new ConfigError('reviewPanel.risk 必须是对象，例如 { "paths": ["src/auth/**"], "minChangedLines": 300 }');
    if (risk.paths !== undefined && (!Array.isArray(risk.paths) || !risk.paths.every((p) => typeof p === "string" && p.trim()))) {
      throw new ConfigError("reviewPanel.risk.paths 必须是路径模式数组");
    }
    if (risk.minChangedLines !== undefined && (!Number.isInteger(risk.minChangedLines) || (risk.minChangedLines as number) < 1)) {
      throw new ConfigError("reviewPanel.risk.minChangedLines 必须是正整数");
    }
    if (risk.paths === undefined && risk.minChangedLines === undefined) throw new ConfigError("reviewPanel.risk 至少要写 paths 或 minChangedLines");
  }
}

function validatePhases(phases: PhaseSettings): void {
  if (!PHASE_MODES.includes(phases.mode)) throw new ConfigError(`phases.mode 只能是 ${PHASE_MODES.map((m) => `"${m}"`).join("、")}`);
  const v = phases.verify;
  if (v.environment !== "local" && v.environment !== "deployed") throw new ConfigError('phases.verify.environment 只能是 "local" 或 "deployed"');
  if (!["fix", "handback", "report"].includes(v.defects)) throw new ConfigError('phases.verify.defects 只能是 "fix"、"handback" 或 "report"');
  if (v.serviceStart !== null && typeof v.serviceStart !== "boolean") throw new ConfigError("phases.verify.serviceStart 必须是 true、false 或 null");
  if (!isRecord(v.agents)) throw new ConfigError("phases.verify.agents 必须是对象，例如 { \"reviewer\": { \"platformProfile\": \"测试\" } }");
  for (const [role, profile] of Object.entries(v.agents)) {
    if (role !== "builder" && role !== "reviewer") throw new ConfigError("phases.verify.agents 只能包含 builder 和 reviewer");
    validateProvider(`phases.verify.agents.${role}`, profile);
  }
}

function validateChecks(config: PipelineConfig): void {
  if (!Array.isArray(config.requirementTypes) || !config.requirementTypes.every((t) => REQUIREMENT_TYPES.includes(t))) {
    throw new ConfigError(`requirementTypes 只能包含 ${REQUIREMENT_TYPES.map((t) => `"${t}"`).join("、")}`);
  }
  if (!Array.isArray(config.checks)) throw new ConfigError('checks 必须是数组，例如 [{ "name": "test", "command": "npm test" }]');
  const names = new Set<string>();
  config.checks.forEach((c, i) => {
    if (!isRecord(c) || typeof c.name !== "string" || c.name.trim() === "") throw new ConfigError(`checks[${i}].name 必须是非空字符串`);
    if (names.has(c.name)) throw new ConfigError(`checks 中有两个检查都叫 "${c.name}"，名称不能重复`);
    names.add(c.name);
    if (typeof c.command !== "string" || c.command.trim() === "") throw new ConfigError(`checks[${i}].command 必须是要运行的命令`);
    if (c.cwd !== undefined && (typeof c.cwd !== "string" || path.isAbsolute(c.cwd) || c.cwd.split(/[\\/]/).includes(".."))) {
      throw new ConfigError(`checks[${i}].cwd 必须是仓库之内的相对路径`);
    }
    if (c.paths !== undefined && (!Array.isArray(c.paths) || !c.paths.every((p) => typeof p === "string" && p.trim() !== ""))) {
      throw new ConfigError(`checks[${i}].paths 必须是路径数组，例如 ["web/"]`);
    }
    if (c.timeoutMinutes !== undefined && (typeof c.timeoutMinutes !== "number" || c.timeoutMinutes <= 0)) {
      throw new ConfigError(`checks[${i}].timeoutMinutes 必须是正数`);
    }
  });
  const gate = config.qualityGate;
  if (!Number.isInteger(gate.fixAttempts) || gate.fixAttempts < 0) throw new ConfigError("qualityGate.fixAttempts 必须是不小于 0 的整数");
  if (typeof gate.timeoutMinutes !== "number" || gate.timeoutMinutes <= 0) throw new ConfigError("qualityGate.timeoutMinutes 必须是正数");
  if (!Array.isArray(config.slices.profiles) || !config.slices.profiles.every((p) => PROFILE_NAMES.includes(p))) {
    throw new ConfigError('slices.profiles 只能包含 "quick" 和 "standard"（空数组表示不按切片实现）');
  }
  if (!Number.isInteger(config.slices.max) || config.slices.max < 1) throw new ConfigError("slices.max 必须是不小于 1 的整数");
  const approval = config.designApproval;
  if (!["off", "ui", "always"].includes(approval.mode)) throw new ConfigError('designApproval.mode 只能是 "off"、"ui" 或 "always"');
  if (!Array.isArray(approval.profiles) || !approval.profiles.every((p) => PROFILE_NAMES.includes(p))) {
    throw new ConfigError('designApproval.profiles 只能包含 "quick" 和 "standard"');
  }
  if (typeof approval.autoContinueHours !== "number" || approval.autoContinueHours < 0) {
    throw new ConfigError("designApproval.autoContinueHours 必须是不小于 0 的数（0 表示一直等待确认）");
  }
  if (typeof config.reviewAxes.enabled !== "boolean") throw new ConfigError("reviewAxes.enabled 必须是 true 或 false");
  if (!Array.isArray(config.reviewAxes.profiles) || !config.reviewAxes.profiles.every((p) => PROFILE_NAMES.includes(p))) {
    throw new ConfigError('reviewAxes.profiles 只能包含 "quick" 和 "standard"');
  }
  if (!Array.isArray(config.relatedRepos)) throw new ConfigError('relatedRepos 必须是数组，例如 [{ "name": "后端", "path": "../backend" }]');
  config.relatedRepos.forEach((r, i) => {
    if (!isRecord(r) || typeof r.name !== "string" || r.name.trim() === "") throw new ConfigError(`relatedRepos[${i}].name 必须是非空字符串`);
    if (typeof r.path !== "string" || r.path.trim() === "") throw new ConfigError(`relatedRepos[${i}].path 必须是这台机器上的目录`);
    if (r.role !== undefined && typeof r.role !== "string") throw new ConfigError(`relatedRepos[${i}].role 必须是字符串`);
  });
  if (!Number.isInteger(config.maxJointRepos) || config.maxJointRepos < 1 || config.maxJointRepos > 10) {
    throw new ConfigError("maxJointRepos 必须是 1 到 10 之间的整数");
  }
}

/** Where a related repository is on this machine; relative paths start from the project's checkout. */
export function resolveRelatedRepo(repo: RelatedRepo, projectDir: string): string {
  if (repo.path.startsWith("~/") || repo.path.startsWith("~\\")) return path.join(os.homedir(), repo.path.slice(2));
  return path.resolve(projectDir, repo.path);
}

function validate(config: PipelineConfig): void {
  for (const role of ["builder", "reviewer"] as const) validateProvider(`agents.${role}`, config.agents[role]);
  if (config.agents.fallback !== undefined && config.agents.fallback !== null) validateProvider("agents.fallback", config.agents.fallback);
  if (!isRecord(config.stepAgents)) throw new ConfigError("stepAgents 必须是对象：步骤名 → agent，例如 { \"report\": { \"provider\": \"…\" } }");
  for (const [step, profile] of Object.entries(config.stepAgents)) {
    if (!STEP_AGENT_STEPS.includes(step)) throw new ConfigError(`stepAgents.${step}：没有这个步骤。可用：${STEP_AGENT_STEPS.join("、")}`);
    validateProvider(`stepAgents.${step}`, profile);
  }
  if (typeof config.selfHeal !== "boolean") throw new ConfigError("selfHeal 必须是 true 或 false");
  if (typeof config.answerQuestionsFirst !== "boolean") throw new ConfigError("answerQuestionsFirst 必须是 true 或 false");
  if (!PROFILE_NAMES.includes(config.defaultProfile)) {
    throw new ConfigError(`defaultProfile 必须是 ${PROFILE_NAMES.join(" 或 ")}`);
  }
  for (const name of PROFILE_NAMES) {
    for (const [key, value] of Object.entries(config.profiles[name].rounds)) {
      if (!Number.isInteger(value) || value < 1) {
        throw new ConfigError(`profiles.${name}.rounds.${key} 必须是不小于 1 的整数`);
      }
    }
    if (typeof config.profiles[name].serviceStart !== "boolean") {
      throw new ConfigError(`profiles.${name}.serviceStart 必须是 true 或 false`);
    }
  }
  for (const [key, value] of Object.entries(config.stepTimeoutMinutes)) {
    if (typeof value !== "number" || value <= 0) throw new ConfigError(`stepTimeoutMinutes.${key} 必须是正数`);
  }
  validatePanel(config.reviewPanel);
  if (!Number.isInteger(config.retry.attempts) || config.retry.attempts < 0) throw new ConfigError("retry.attempts 必须是不小于 0 的整数");
  if (!Array.isArray(config.retry.backoffSeconds) || config.retry.backoffSeconds.length === 0 || !config.retry.backoffSeconds.every((n) => typeof n === "number" && n >= 0)) {
    throw new ConfigError("retry.backoffSeconds 必须是非空的秒数数组，例如 [60, 300]");
  }
  if (config.boardUrl !== null && (typeof config.boardUrl !== "string" || !/^https?:\/\/\S+$/.test(config.boardUrl))) {
    throw new ConfigError('boardUrl 必须是以 http:// 或 https:// 开头的看板地址，例如 "http://127.0.0.1:7788/"，或者不写');
  }
  if (!Array.isArray(config.notifiers)) throw new ConfigError("notifiers 必须是数组");
  config.notifiers.forEach((n, i) => {
    if (!isRecord(n) || typeof n.module !== "string" || n.module.trim() === "") {
      throw new ConfigError(`notifiers[${i}].module 必须是通知模块文件的路径`);
    }
    if (n.events !== undefined && (!Array.isArray(n.events) || !n.events.every((e) => NOTIFIER_EVENT_TYPES.includes(e)))) {
      throw new ConfigError(`notifiers[${i}].events 只能包含 ${NOTIFIER_EVENT_TYPES.join("、")}`);
    }
  });
  const integrationProblem = validateIntegrations(config.integrations);
  if (integrationProblem) throw new ConfigError(integrationProblem);
  if (!isRecord(config.integrationDefaults) || !Object.values(config.integrationDefaults).every((m) => isRecord(m) && Object.values(m).every((v) => typeof v === "string"))) {
    throw new ConfigError('integrationDefaults 必须是 { "<集成名称>": { "<字段>": "<值>" } }');
  }
  const push = config.push;
  if (typeof push.enabled !== "boolean") throw new ConfigError("push.enabled 必须是 true 或 false");
  if (typeof push.remote !== "string" || !/^[\w.-]+$/.test(push.remote)) throw new ConfigError('push.remote 必须是远程仓库名，例如 "origin"');
  if (typeof push.branchPrefix !== "string" || !/^[A-Za-z0-9._-]+\/$/.test(push.branchPrefix)) throw new ConfigError('push.branchPrefix 必须是以 / 结尾的分支前缀，例如 "req/"');
  const mr = push.mergeRequest;
  if (mr !== undefined && mr !== null) {
    if (!isRecord(mr) || typeof mr.command !== "string" || !mr.command.trim() || !Array.isArray(mr.args) || !mr.args.every((a) => typeof a === "string")) {
      throw new ConfigError('push.mergeRequest 必须写成 { "command": "glab", "args": ["mr", "create", "--draft", …] }，参数中可以用 {branch} {target} {title} {description}');
    }
    if (!mr.args.some((a) => a.includes("{branch}"))) throw new ConfigError("push.mergeRequest.args 中要有 {branch}（推送的分支）");
  }
  if (!isRecord(config.people) || !Object.values(config.people).every((v) => isRecord(v) && Object.values(v).every((x) => typeof x === "string"))) {
    throw new ConfigError('people 必须写成 { "<姓名>": { "<账号类型>": "<账号>" } }，例如 { "张广祥": { "um": "ZHANGGX001" } }');
  }
  if (typeof config.autoConfirm.hours !== "number" || config.autoConfirm.hours < 0) throw new ConfigError("autoConfirm.hours 必须是不小于 0 的小时数（0 表示关闭）");
  if (config.budget.tokens !== null && (typeof config.budget.tokens !== "number" || !Number.isFinite(config.budget.tokens) || config.budget.tokens <= 0)) {
    throw new ConfigError("budget.tokens 必须是正数（每个需求最多用多少 tokens，例如 3000000），或 null 表示不限");
  }
  if (typeof config.budget.warnPercent !== "number" || config.budget.warnPercent <= 0 || config.budget.warnPercent >= 100) {
    throw new ConfigError("budget.warnPercent 必须在 1 到 99 之间（用到预算的百分之几时提醒）");
  }
  const sg = config.scanGuard;
  if (typeof sg.enabled !== "boolean") throw new ConfigError("scanGuard.enabled 必须是 true 或 false");
  if (typeof sg.minutes !== "number" || !(sg.minutes >= 1)) throw new ConfigError("scanGuard.minutes 必须是至少 1 的分钟数（搜索运行多久后打断）");
  if (!Array.isArray(sg.paths) || !sg.paths.every((p) => typeof p === "string" && p.trim())) throw new ConfigError('scanGuard.paths 必须是目录路径的数组，例如 ["D:/share"]');
  const dg = config.dangerGuard;
  if (typeof dg.enabled !== "boolean") throw new ConfigError("dangerGuard.enabled 必须是 true 或 false");
  if (!Array.isArray(dg.production) || !dg.production.every((p) => typeof p === "string" && p.trim())) throw new ConfigError('dangerGuard.production 必须是字符串数组（生产环境的主机名、地址等），例如 ["prod.example.com"]');
  if (!Array.isArray(dg.allow) || !dg.allow.every((p) => typeof p === "string" && p.trim())) throw new ConfigError('dangerGuard.allow 必须是正则表达式字符串的数组，例如 ["^ssh test-box"]');
  for (const a of dg.allow) {
    try {
      new RegExp(a);
    } catch (error) {
      throw new ConfigError(`dangerGuard.allow 里的「${a}」不是合法的正则表达式：${(error as Error).message}`);
    }
  }
  const ss = config.secretScan;
  if (typeof ss.enabled !== "boolean") throw new ConfigError("secretScan.enabled 必须是 true 或 false");
  if (!Array.isArray(ss.allow) || !ss.allow.every((p) => typeof p === "string" && p.trim())) throw new ConfigError('secretScan.allow 必须是文件路径或通配符的数组，例如 ["test/fixtures/**"]');
  const f = config.factory;
  if (typeof f.pollMinutes !== "number" || !(f.pollMinutes >= 1)) throw new ConfigError("factory.pollMinutes 必须是至少 1 的分钟数");
  if (!Number.isInteger(f.maxNewPerPoll) || f.maxNewPerPoll < 1) throw new ConfigError("factory.maxNewPerPoll 必须是正整数");
  if (!Array.isArray(f.titleTags) || f.titleTags.length === 0 || !f.titleTags.every((t) => typeof t === "string" && t.trim())) throw new ConfigError('factory.titleTags 必须是非空的字符串数组，例如 ["[AI]"]');
  const cs = config.cardSource;
  if (cs !== null) {
    if (typeof cs.system !== "string" || !cs.system.trim()) throw new ConfigError('cardSource.system 必须是对接系统的名称，例如 "ALM"');
    for (const k of ["subsystems", "titleKeywords"] as const) {
      if (!Array.isArray(cs[k]) || !cs[k].every((v) => typeof v === "string" && v.trim())) throw new ConfigError(`cardSource.${k} 必须是字符串数组`);
    }
  }
  if (config.requiredVersion !== null && typeof config.requiredVersion !== "string") {
    throw new ConfigError('requiredVersion 必须是版本范围字符串，例如 ">=1.2.0 <2"');
  }
  if (!isRecord(config.update)) throw new ConfigError("update 必须是对象");
  if (!["auto", "notify", "off"].includes(config.update.mode)) throw new ConfigError('update.mode 只能是 "auto"、"notify" 或 "off"');
  if (!["latest", "beta"].includes(config.update.channel)) throw new ConfigError('update.channel 只能是 "latest" 或 "beta"');
  if (typeof config.update.delayHours !== "number" || config.update.delayHours < 0) throw new ConfigError("update.delayHours 必须是不小于 0 的数");
  if (config.platformServices !== "auto" && config.platformServices !== "off") throw new ConfigError('platformServices 只能是 "auto" 或 "off"');
  if (config.user !== null && (typeof config.user !== "string" || !config.user.trim())) throw new ConfigError("user 必须是使用者的名字，或者不写");
  if (isRecord(config.platform)) {
    for (const [key, value] of Object.entries(config.platform)) {
      if (key !== "adapter" && !isRecord(value)) throw new ConfigError(`platform.${key} 必须是对象：适配器 ${key} 自己的设置`);
      if (key !== "adapter" && isRecord(value) && "agents" in value) {
        if (!isRecord(value.agents)) throw new ConfigError(`platform.${key}.agents 必须是对象`);
        const isActive = key === config.platform.adapter;
        for (const role of ["builder", "reviewer", "fallback"] as const) {
          if (value.agents[role] !== undefined && value.agents[role] !== null) {
            validateProvider(`platform.${key}.agents.${role}`, value.agents[role], { allowPlaceholder: !isActive });
          }
        }
      }
    }
  }
  if (!isRecord(config.platform) || typeof config.platform.adapter !== "string" || !/^[a-z][a-z0-9-]*$/.test(config.platform.adapter)) {
    throw new ConfigError(`platform.adapter 必须是适配器名称，例如 { "adapter": "${DEFAULT_CONFIG.platform.adapter}" }`);
  }
  if (config.browserVerify !== "auto" && config.browserVerify !== "off") throw new ConfigError('browserVerify 只能是 "auto" 或 "off"');
  if (!["standard", "always", "off"].includes(config.specReview)) throw new ConfigError('specReview 只能是 "standard"、"always" 或 "off"');
  const proposals = config.designProposals;
  if (typeof proposals.enabled !== "boolean") throw new ConfigError("designProposals.enabled 必须是 true 或 false");
  if (!Array.isArray(proposals.profiles) || !proposals.profiles.every((p) => PROFILE_NAMES.includes(p))) {
    throw new ConfigError('designProposals.profiles 只能包含 "quick" 和 "standard"');
  }
  if (!Array.isArray(proposals.members)) throw new ConfigError("designProposals.members 必须是数组");
  proposals.members.forEach((member, i) => validateProvider(`designProposals.members[${i}]`, member));
  if (typeof config.quotaWarnPercent !== "number" || config.quotaWarnPercent < 0 || config.quotaWarnPercent > 100) {
    throw new ConfigError("quotaWarnPercent 必须是 0 到 100 之间的数（0 表示不提醒）");
  }
  for (const key of ["maxConcurrentPipelines", "waitingReminderHours", "autoResumeMinutes", "autoResumeMax", "watchdogMinutes"] as const) {
    if (typeof config[key] !== "number" || config[key] < 0) throw new ConfigError(`${key} 必须是不小于 0 的数（0 表示关闭）`);
  }
  validatePhases(config.phases);
  validateChecks(config);
  validatePolicy(config.policy);
  const extCheck = validateExtensions(config.extensions);
  if (extCheck.errors.length > 0) throw new ConfigError(extCheck.errors.join("；"));
  const streamlineErrors = validateStreamline(config.streamline);
  if (streamlineErrors.length > 0) throw new ConfigError(streamlineErrors.join("；"));
  const serverErrors = validateMcpServers(config.mcpServers);
  if (serverErrors.length > 0) throw new ConfigError(serverErrors.join("；"));
  for (const key of ["waitChunkSeconds", "permissionPollSeconds", "serviceReadySeconds", "queuePollSeconds"] as const) {
    if (typeof config[key] !== "number" || config[key] <= 0) throw new ConfigError(`${key} 必须是正数`);
  }
}

function validatePolicy(policy: unknown): void {
  if (!isRecord(policy)) throw new ConfigError("policy 必须是对象");
  if ((policy.mode as string) === "enforce") {
    throw new ConfigError('0.4 版本的 policy.mode 仅支持 "off" 或 "report"（只报告模式），"enforce" 拦截模式将在后续版本评估支持');
  }
  if (policy.mode !== "off" && policy.mode !== "report") {
    throw new ConfigError('policy.mode 只能是 "off" 或 "report"');
  }
  if (!Array.isArray(policy.requireHumanReview) || !policy.requireHumanReview.every((p) => PROFILE_NAMES.includes(p as ProfileName))) {
    throw new ConfigError('policy.requireHumanReview 只能包含 "quick" 和 "standard"');
  }
  if (typeof policy.requireQualityGate !== "boolean") {
    throw new ConfigError("policy.requireQualityGate 必须是 true 或 false");
  }
  if (!["off", "ui", "always"].includes(policy.requireDesignApproval as string)) {
    throw new ConfigError('policy.requireDesignApproval 只能是 "off"、"ui" 或 "always"');
  }
  if (!Array.isArray(policy.requireExtensions) || !policy.requireExtensions.every((id) => typeof id === "string" && id.trim().length > 0)) {
    throw new ConfigError("policy.requireExtensions 必须是非空字符串数组");
  }
  if (policy.allowedModels !== null && (!Array.isArray(policy.allowedModels) || !policy.allowedModels.every((m) => typeof m === "string" && m.trim().length > 0))) {
    throw new ConfigError('policy.allowedModels 必须是字符串数组或 null，例如 ["claude/*", "codex/*"]');
  }
  if (policy.maxBudgetTokens !== null && (typeof policy.maxBudgetTokens !== "number" || !Number.isFinite(policy.maxBudgetTokens) || policy.maxBudgetTokens <= 0)) {
    throw new ConfigError("policy.maxBudgetTokens 必须是正数，或 null 表示不限");
  }
  if (policy.approvals !== null && policy.approvals !== "ask" && policy.approvals !== "allow") {
    throw new ConfigError('policy.approvals 只能是 "ask"、"allow" 或 null');
  }
}

export interface LoadedConfig {
  config: PipelineConfig;
  /** Files that contributed, in the order they were applied. */
  sources: string[];
  /** Settings a team or project file tried to set but may not, e.g. "项目配置中的 daemonUrl". */
  ignored: string[];
  /** laoshi M2c: things to tell people about the files, e.g. a legacy project file left next to .laoshi.json. */
  notes: string[];
}

/** Keys a project file may not set: they run code, reach outside the repository, or define org policy. */
export const NOT_IN_PROJECT_KEYS = ["notifiers", "integrations", "push", "factory", "people", "policy", "update", "mcpServers"] as const;

/** Notifier module paths are relative to the file that names them; "~/" is the home directory. */
function resolveNotifiers(raw: Record<string, unknown>, file: string): Record<string, unknown> {
  if (!Array.isArray(raw.notifiers)) return raw;
  raw.notifiers = raw.notifiers.map((n: unknown) => {
    if (!isRecord(n) || typeof n.module !== "string") return n;
    const module = n.module.startsWith("~/") || n.module.startsWith("~\\")
      ? path.join(os.homedir(), n.module.slice(2))
      : path.resolve(path.dirname(file), n.module);
    return { ...n, module };
  });
  return raw;
}

/** Removes machine-only keys from a shared (team or project) file, recording them. */
function stripMachineKeys(
  raw: Record<string, unknown>,
  label: string,
  ignored: string[],
  extra: readonly string[] = [],
): Record<string, unknown> {
  for (const key of [...MACHINE_ONLY_KEYS, ...extra]) {
    if (key in raw) {
      ignored.push(`${label}中的 ${key}`);
      delete raw[key];
    }
  }
  return raw;
}

let platformOriginEnvs: Array<{ adapter: string; idEnv: string }> = [];

/** Registers each adapter's chat-origin environment variable so config resolution can switch platforms without importing adapters. */
export function registerPlatformOriginEnvs(entries: Array<{ adapter: string; idEnv: string }>): void {
  platformOriginEnvs = [...entries];
}

/**
 * Resolves the active adapter id for a raw or loaded config:
 * LAOSHI_PLATFORM wins, else a chat origin env whose platform section exists, else platform.adapter.
 */
export function detectActiveAdapter(config: unknown, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.LAOSHI_PLATFORM?.trim();
  if (explicit) return explicit;
  const platform = isRecord(config) && isRecord(config.platform) ? config.platform : null;
  const configured = platform && typeof platform.adapter === "string" && platform.adapter ? platform.adapter : DEFAULT_CONFIG.platform.adapter;
  for (const entry of platformOriginEnvs) {
    if (env[entry.idEnv] && isRecord(platform?.[entry.adapter])) return entry.adapter;
  }
  return configured;
}

/**
 * Layers, later wins: machine file (~/.req-kit/config.json by default) → team file named by
 * the machine file's teamConfig → the project's own file at the repository root when `repo`
 * is given. Machine-only keys (daemon address and password, teamConfig) are honoured only
 * in the machine file.
 */
export function loadConfig(configPath: string, repo?: string): LoadedConfig {
  if (!fs.existsSync(configPath)) {
    throw new ConfigError(
      `找不到配置文件 ${configPath}。请运行 laoshi install --platform <平台>，它会生成这个文件；然后用 laoshi configure 选择两个 agent。`,
    );
  }
  const rawMachine = resolveNotifiers(readJson(configPath, "配置文件"), configPath);
  let config = merge(DEFAULT_CONFIG, rawMachine);
  const rawPlatform = rawMachine.platform;
  const explicitPlatformValid =
    rawPlatform === undefined ||
    (isRecord(rawPlatform) && (rawPlatform.adapter === undefined || (typeof rawPlatform.adapter === "string" && rawPlatform.adapter !== "")));
  if (explicitPlatformValid) {
    const activeAdapter = detectActiveAdapter(rawMachine);
    config = { ...config, platform: { ...config.platform, adapter: activeAdapter } };
    const activeSection = config.platform[activeAdapter];
    if (isRecord(activeSection) && "agents" in activeSection) {
      if (!isRecord(activeSection.agents)) {
        throw new ConfigError(`platform.${activeAdapter}.agents 必须是对象`);
      }
      config = { ...config, agents: merge(DEFAULT_CONFIG, { agents: activeSection.agents }).agents };
    }
    if (isRecord(activeSection) && "stepAgents" in activeSection) {
      if (!isRecord(activeSection.stepAgents)) throw new ConfigError(`platform.${activeAdapter}.stepAgents 必须是对象`);
      config = { ...config, stepAgents: { ...config.stepAgents, ...(activeSection.stepAgents as PipelineConfig["stepAgents"]) } };
    }
  }
  const sources = [configPath];
  const ignored: string[] = [];

  if (config.teamConfig) {
    const teamFile = path.resolve(path.dirname(configPath), config.teamConfig);
    if (!fs.existsSync(teamFile)) {
      throw new ConfigError(`找不到本机配置中 teamConfig 指向的团队配置文件：${teamFile}`);
    }
    config = merge(config, resolveNotifiers(stripMachineKeys(readJson(teamFile, "团队配置文件"), "团队配置", ignored), teamFile));
    sources.push(teamFile);
  }

  const notes: string[] = [];
  if (config.teamConfig) notes.push(`团队配置（teamConfig）是 req-kit 的做法：laoshi 只有安装级和代码库级两层（ADR 0007），团队共用安装目录时，把团队配置合并进安装级配置即可`);
  if (repo) {
    const projectFile = projectConfigPath(repo);
    if (fs.existsSync(projectFile)) {
      config = merge(config, stripMachineKeys(readJson(projectFile, "项目配置文件"), "项目配置", ignored, NOT_IN_PROJECT_KEYS));
      sources.push(projectFile);
    }
    if (projectFile.endsWith(PROJECT_CONFIG_FILE) && fs.existsSync(path.join(repo, LEGACY_PROJECT_CONFIG_FILE))) {
      notes.push(`项目里同时有 ${PROJECT_CONFIG_FILE} 和旧的 ${LEGACY_PROJECT_CONFIG_FILE}：只读取 ${PROJECT_CONFIG_FILE}，旧文件中的设置没有生效`);
    }
  }
  validate(config);
  return { config, sources, ignored, notes };
}

