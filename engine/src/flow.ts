// O-F5: laoshi flow show — the steps a requirement of a given type and profile will go through
// with this machine's and this project's configuration, extensions included, before anything runs.
//
//   laoshi flow show [--type feature|defect|refactor|assessment] [--profile quick|standard]
//                    [--mode continuous|gated|develop-only] [--repo <dir>] [--config <file>] [--json]
//
// It describes pipeline.ts's order; test/flow.test.ts keeps the two in step for the hooks.

import path from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, PHASE_MODE_LABELS, type PhaseMode, PROFILE_LABELS, type PipelineConfig, type ProfileName, REQUIREMENT_TYPE_LABELS, type RequirementType } from "./config.js";
import { type ExtensionHook, type ExtensionStep, selectExtensions } from "./extensions.js";
import { defaultConfigPath } from "./locations.js";

export interface FlowNode {
  kind: "core" | "extension" | "gate" | "note";
  id: string;
  title: string;
  /** Loops, conditions, what happens on failure, in words. */
  detail?: string;
}

function extensionNode(e: ExtensionStep): FlowNode {
  const bits: string[] = [];
  if (e.kind === "human") bits.push(`人工确认${e.who ? `（${e.who}）` : ""}，用 req approve 继续`);
  else if (e.kind !== "mcp" && e.review) bits.push(`检查：发现问题交给修复步骤，最多修复 ${e.maxRounds ?? 2} 轮`);
  else bits.push(e.during ? "由对话在对齐时做，没做的由流水线补做" : e.kind === "script" ? "脚本" : e.kind === "mcp" ? `MCP 工具 ${e.server} / ${e.tool}` : `AI（${e.role ?? "builder"}）`);
  if (e.kind !== "human" && e.record) bits.push("登记到公司平台，记下编号");
  if (e.when?.paths) bits.push(`仅当改动匹配 ${e.when.paths.join("、")}`);
  if (e.when?.uiChange !== undefined) bits.push(e.when.uiChange ? "仅当改界面" : "仅当不改界面");
  if (e.kind !== "human") bits.push(e.onFailure === "later" ? "失败时继续，后面的阶段再补" : e.onFailure === "warn" ? "失败时记录并继续" : "失败时停止");
  return { kind: "extension", id: e.id, title: e.title, detail: bits.join("；") };
}

export function describeFlow(config: PipelineConfig, input: { type: RequirementType | null; profile: ProfileName; mode?: PhaseMode }): FlowNode[] {
  const nodes: FlowNode[] = [];
  const ext = (position: "before" | "after", hook: ExtensionHook) => {
    const picked = selectExtensions(config.extensions ?? [], { ...(position === "before" ? { before: hook } : { after: hook }), profile: input.profile, type: input.type });
    nodes.push(...picked.map(extensionNode));
  };
  const core = (id: string, title: string, detail?: string) => nodes.push({ kind: "core", id, title, ...(detail ? { detail } : {}) });
  const rounds = config.profiles[input.profile].rounds;
  const lean = config.streamline;
  const panel = (step: "design_review" | "code_review") =>
    config.reviewPanel.enabled && config.reviewPanel.steps.includes(step) && config.reviewPanel.profiles.includes(input.profile) ? "；第 1 轮由评审小组并行评审" : "";

  nodes.push(...selectExtensions(config.extensions ?? [], { during: "align", profile: input.profile, type: input.type }).map(extensionNode));
  ext("after", "align");
  ext("before", "design");
  const proposals = config.designProposals.enabled && config.designProposals.profiles.includes(input.profile) && input.type !== "assessment";
  core("design", input.type === "assessment" ? "评估调研" : "方案设计", proposals ? "先并行出几份方案提案，再比较定稿" : undefined);
  ext("after", "design");
  core("design_review", "方案审核 ⇄ 方案修订", `最多 ${rounds.designReview} 轮${panel("design_review")}${lean.designReview && input.profile === "quick" && input.type !== "assessment" ? `；低风险小改动（不超过 ${lean.maxFiles} 个文件、不碰高风险路径）不单独审核，由代码评审一并检查` : ""}`);
  ext("after", "design_review");
  if (input.type === "assessment") {
    ext("before", "report");
    core("report", "评估报告");
    ext("after", "report");
    return nodes;
  }
  const approval = config.designApproval;
  if (approval.mode !== "off" && approval.profiles.includes(input.profile)) {
    nodes.push({ kind: "gate", id: "design_approval", title: "方案确认点", detail: approval.mode === "always" ? "需求方确认后才写代码" : "改界面时，需求方确认后才写代码" });
  }
  ext("before", "implement");
  core("implement", "代码实现", config.slices.profiles.includes(input.profile) && config.slices.max >= 2 ? `方案分片时逐片实现（最多 ${config.slices.max} 片）` : undefined);
  ext("after", "implement");
  ext("before", "code_review");
  core("code_review", "代码评审 ⇄ 评审问题修复", `最多 ${rounds.codeReview} 轮${panel("code_review")}${config.checks.length > 0 ? `；每次改代码后运行质量门（${config.checks.map((c) => c.name).join("、")}）` : ""}`);
  ext("after", "code_review");
  ext("before", "handoff");
  const mode = input.profile === "quick" ? "continuous" : (input.mode ?? config.phases.mode);
  core("handoff", "提测说明", lean.handoff && mode === "continuous" ? "由程序根据方案、实现记录和评审结果整理；记录不全时由 agent 写" : undefined);
  ext("after", "handoff");
  if (mode === "develop-only") {
    ext("before", "report");
    core("report", "研发报告");
    ext("after", "report");
    return nodes;
  }
  if (mode === "gated") nodes.push({ kind: "gate", id: "phase_gate", title: "研发完成，等待提测", detail: "由人决定什么时候开始测试验证" });
  const settings = config.profiles[input.profile];
  const serviceStart = config.phases.verify.environment === "deployed" ? false : (config.phases.verify.serviceStart ?? settings.serviceStart);
  if (serviceStart) core("service_start", "服务启动验证", `方案判断有常驻服务时${lean.serviceStart ? "；服务由平台启动并通过健康检查的，不再单独验证" : ""}`);
  ext("before", "verify");
  core("verify", "功能验证", `发现缺陷时：${config.phases.verify.defects === "fix" ? `缺陷修复 ⇄ 复验，最多 ${rounds.defectFix} 轮` : config.phases.verify.defects === "handback" ? "交回研发重新开发" : "只记录"}`);
  ext("after", "verify");
  ext("before", "report");
  core("report", "完成报告");
  ext("after", "report");
  return nodes;
}

export function flowText(nodes: FlowNode[], heading: string): string {
  const mark = { core: "●", extension: "◆", gate: "⏸", note: "·" } as const;
  return [heading, "", ...nodes.map((n, i) => `${String(i + 1).padStart(2)}. ${mark[n.kind]} ${n.title}${n.kind === "extension" ? `（扩展 ${n.id}）` : ""}${n.detail ? `\n      ${n.detail}` : ""}`), "", "● 核心步骤（不能删除或替换）  ◆ 配置的扩展  ⏸ 停下等人"].join("\n");
}

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      type: { type: "string", default: "feature" },
      profile: { type: "string" },
      mode: { type: "string" },
      repo: { type: "string" },
      config: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  if (positionals[0] && positionals[0] !== "show") {
    console.error("用法：laoshi flow show [--type feature|defect|refactor|assessment] [--profile quick|standard] [--mode continuous|gated|develop-only] [--repo <目录>] [--json]");
    return 1;
  }
  const type = values.type === "feature" ? null : (values.type as RequirementType);
  if (type && !(type in REQUIREMENT_TYPE_LABELS)) {
    console.error(`--type 只能是 feature、defect、refactor 或 assessment（收到 ${values.type}）`);
    return 1;
  }
  const repo = path.resolve(values.repo ?? process.cwd());
  const { config } = loadConfig(values.config ? path.resolve(values.config) : defaultConfigPath(), repo);
  const profile = (values.profile ?? config.defaultProfile) as ProfileName;
  if (!(profile in config.profiles)) {
    console.error(`--profile 只能是 quick 或 standard（收到 ${values.profile}）`);
    return 1;
  }
  if (values.mode && !(values.mode in PHASE_MODE_LABELS)) {
    console.error(`--mode 只能是 continuous、gated 或 develop-only（收到 ${values.mode}）`);
    return 1;
  }
  const nodes = describeFlow(config, { type, profile, mode: values.mode as PhaseMode | undefined });
  if (values.json) console.log(JSON.stringify({ type: values.type, profile, nodes }));
  else {
    const mode = profile === "quick" ? "continuous" : ((values.mode as PhaseMode | undefined) ?? config.phases.mode);
    console.log(flowText(nodes, `${type ? REQUIREMENT_TYPE_LABELS[type] : "新需求"} · ${PROFILE_LABELS[profile]}档 · ${type === "assessment" ? "只调研" : PHASE_MODE_LABELS[mode]}（${repo}）`));
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
