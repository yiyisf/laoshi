// O-B1: the conversation's facts and gates, decided by the program instead of by the chat model
// reading long branching instructions (ADR 0006 on the chat side).
//
//   start-pipeline --chat-next [--feature <dir>] [--json]
//       where the conversation stands: how this workspace will be used, the project's set-up,
//       the default execution mode, and (with --feature) the requirement's stage and next step
//   start-pipeline --chat-check interview|spec --feature <dir> [--profile quick|standard] [--json]
//       whether a stage is done: the example map in alignment.md (O-B3) or the spec's structure;
//       exits 1 with the problems when it is not
//
// The playbooks call these and act on the output; the wording of each answer is for the model.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseCriteria } from "./checklist.js";
import { loadConfig, type PhaseMode, type PipelineConfig, type ProfileName } from "./config.js";
import { recordInstructions, resolveSkillFile, selectExtensions } from "./extensions.js";
import { gitInfo } from "./git.js";
import { isSpecConfirmed, specProfile, specType } from "./preflight.js";
import { PROJECT_DIR } from "./prompts.js";
import { requirementKey } from "./records.js";
import { chatReceiptPath, readChatReceipt } from "./stage-records.js";

export type WorkspaceMode = "auto-worktree" | "in-worktree" | "no-git";

export interface ChatFacts {
  workspace: {
    mode: WorkspaceMode;
    branch: string | null;
    onDefaultBranch: boolean;
    /** What to do, in one sentence for the model. */
    advice: string;
  };
  project: { setUp: boolean; advice: string | null };
  phasesMode: PhaseMode;
  feature: FeatureStage | null;
  /** What the team's flow extensions (`during: "align"`) ask of the chat for this requirement; empty without --feature. */
  duties: AlignDuty[];
}

export interface AlignDuty {
  id: string;
  title: string;
  /** Files and words that say what to do. */
  skill: string | null;
  prompt: string | null;
  /** It registers something in a company platform: the platform's number is the proof. */
  record: boolean;
  recordKey: string | null;
  /** Where the chat writes what it did, relative to the repository. */
  receipt: string;
  status: "todo" | "done" | "failed";
  detail: string | null;
}

export interface FeatureStage {
  dir: string;
  stage: "not-created" | "listen" | "interview" | "spec" | "confirm" | "start" | "started";
  profile: ProfileName | null;
  type: string | null;
  /** The playbook step to do next ("听需求并复述", "访谈", …). */
  next: string;
  problems: string[];
}

function gitDirs(repo: string): { gitDir: string; commonDir: string } | null {
  try {
    const [gitDir, commonDir] = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .trim()
      .split(/\r?\n/);
    return gitDir && commonDir ? { gitDir, commonDir } : null;
  } catch {
    return null;
  }
}

export function workspaceFacts(repo: string): ChatFacts["workspace"] {
  const info = gitInfo(repo);
  const dirs = info.isRepo ? gitDirs(repo) : null;
  if (!info.isRepo || !dirs) {
    return { mode: "no-git", branch: null, onDefaultBranch: false, advice: "不是 git 仓库：直接继续，跳过所有分支和工作区相关的操作，启动用普通的\"启动\"命令。" };
  }
  const onDefaultBranch = info.branch !== null && info.protectedBranches.includes(info.branch);
  if (path.resolve(dirs.gitDir) !== path.resolve(dirs.commonDir)) {
    return {
      mode: "in-worktree",
      branch: info.branch,
      onDefaultBranch,
      advice: `已经在独立的 worktree 工作区中（分支 ${info.branch ?? "无"}）：直接继续，使用当前分支，不要再新建分支；启动用普通的"启动"命令。`,
    };
  }
  return {
    mode: "auto-worktree",
    branch: info.branch,
    onDefaultBranch,
    advice:
      '在项目主目录中：默认"开发时自动新建工作区"——需求说明先写在这里、不提交，确认摘要里写一句"将在新的工作区中开发"，启动用"启动（自动新建工作区）"命令。用户主动说要"就在这里开发"时，复述之后新建并切换到 feature/<功能目录名> 分支，启动用普通的"启动"命令。',
  };
}

const read = (file: string): string | null => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

// ---------- O-B3: the example map in alignment.md ----------

export interface ExampleMap {
  rules: Array<{ id: string; text: string; examples: number; counterExamples: number }>;
  questions: Array<{ text: string; settled: boolean }>;
}

/**
 * The "## 例子地图" section of alignment.md:
 *   ### R-1 <rule>
 *   - 例子：<situation> → <result>
 *   - 反例：<situation> → <result>
 *   ### 疑问
 *   - Q-1 <question>（已解决：… / 记为假设：… / 交给需求方：…）
 */
export function parseExampleMap(alignment: string): ExampleMap | null {
  const lines = alignment.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+例子地图/.test(l));
  if (start < 0) return null;
  const map: ExampleMap = { rules: [], questions: [] };
  let inQuestions = false;
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    const rule = /^###\s+(R-\d+)\s*[:：]?\s*(.*)$/.exec(line);
    if (rule) {
      inQuestions = false;
      map.rules.push({ id: rule[1], text: rule[2].trim(), examples: 0, counterExamples: 0 });
      continue;
    }
    if (/^###\s+疑问/.test(line)) {
      inQuestions = true;
      continue;
    }
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line)?.[1]?.trim();
    if (!bullet) continue;
    if (inQuestions) {
      if (/^(无|没有)[。.]?$/.test(bullet)) continue;
      map.questions.push({ text: bullet, settled: /已解决|记为假设|交给需求方|本次不做/.test(bullet) });
    } else if (map.rules.length > 0) {
      const current = map.rules[map.rules.length - 1];
      if (/^反例\s*[:：]/.test(bullet)) current.counterExamples++;
      else if (/^例子\s*[:：]/.test(bullet)) current.examples++;
    }
  }
  return map;
}

/** Whether the interview can end: every rule has examples (and, for the standard profile, a counter-example), no open question. */
export function checkInterview(alignment: string | null, profile: ProfileName): string[] {
  if (alignment === null) return ["还没有 alignment.md：边谈边记，每定下一件事就追加一条"];
  const map = parseExampleMap(alignment);
  if (!map) return ['alignment.md 中还没有"## 例子地图"一节：按 requirement-interview 中"例子地图"的格式，把规则、例子和疑问整理进去'];
  const problems: string[] = [];
  if (map.rules.length === 0) problems.push('"例子地图"中还没有规则（### R-1 …）');
  for (const r of map.rules) {
    if (r.examples === 0) problems.push(`${r.id}「${r.text}」还没有例子：问一个具体的情况和应有的结果`);
    if (profile === "standard" && r.counterExamples === 0) problems.push(`${r.id}「${r.text}」还没有反例：问一个不适用这条规则、或应当被拒绝的情况`);
  }
  for (const q of map.questions.filter((x) => !x.settled)) {
    problems.push(`疑问还没有结论：${q.text}（问清楚，或标明"记为假设：…""交给需求方：…""本次不做"）`);
  }
  return problems;
}

/** Whether the spec has the shape the pipeline needs: header lines, numbered requirements, each with criteria. */
export function checkSpec(spec: string | null, alignment: string | null): string[] {
  if (spec === null) return ["还没有 spec.md"];
  const problems: string[] = [];
  if (!/^\s*[-*]\s*档位\s*[:：]/m.test(spec)) problems.push('需求说明头部缺少"- 档位：快速 / 标准"');
  if (!/^\s*[-*]\s*状态\s*[:：]/m.test(spec)) problems.push('需求说明头部缺少"- 状态：草稿"');
  const frs = [...spec.matchAll(/^#{2,4}\s+FR-(\d+)\b/gm)].map((m) => m[1]);
  if (frs.length === 0) problems.push("没有编号的功能需求（### FR-1 …）");
  const criteria = parseCriteria(spec);
  if (criteria.length === 0) problems.push("没有编号的验收标准（**AC-1.1** …）");
  for (const fr of frs) {
    if (!criteria.some((c) => c.id.startsWith(`AC-${fr}.`))) problems.push(`FR-${fr} 没有验收标准（AC-${fr}.1 …）`);
  }
  // O-B3: every rule of the example map should end up in the spec.
  const map = alignment ? parseExampleMap(alignment) : null;
  if (map && map.rules.length > 0 && criteria.length > 0 && criteria.length < map.rules.length) {
    problems.push(`例子地图中有 ${map.rules.length} 条规则，但只有 ${criteria.length} 条验收标准：核对每条规则都有对应的验收标准`);
  }
  return problems;
}

function featureStage(repo: string, featureDir: string, profileHint: ProfileName | null): FeatureStage {
  const abs = path.join(repo, featureDir);
  const base = { dir: featureDir, profile: profileHint, type: null as string | null, problems: [] as string[] };
  if (!fs.existsSync(abs)) return { ...base, stage: "not-created", next: "听需求并复述（复述确认后再建功能目录并登记需求）" };
  const alignment = read(path.join(abs, "alignment.md"));
  const spec = read(path.join(abs, "spec.md"));
  if (fs.existsSync(path.join(abs, ".pipeline", "state.json"))) {
    return { ...base, profile: spec ? specProfile(spec) : profileHint, type: spec ? specType(spec) : null, stage: "started", next: '已经开始开发：按"查看进度"处理（status.md）' };
  }
  if (spec && isSpecConfirmed(spec)) {
    return { ...base, profile: specProfile(spec), type: specType(spec), stage: "start", next: "启动开发（需求说明已确认）" };
  }
  if (spec) {
    const profile = specProfile(spec) ?? profileHint;
    const problems = checkSpec(spec, alignment);
    return { ...base, profile, type: specType(spec), stage: problems.length > 0 ? "spec" : "confirm", next: problems.length > 0 ? "写需求说明并自查（先处理下面的问题）" : "独立审阅，然后请需求方确认", problems };
  }
  if (alignment) {
    const profile = profileHint ?? "standard";
    const problems = checkInterview(alignment, profile);
    return { ...base, stage: "interview", next: problems.length > 0 ? "访谈（还没有结束，见下面的问题）" : "写需求说明并自查", problems };
  }
  return { ...base, stage: "listen", next: "听需求并复述，然后判断类型和规模、开始访谈" };
}

function alignDuties(repo: string, stage: FeatureStage, config: PipelineConfig): AlignDuty[] {
  if (stage.stage === "started") return [];
  const type = stage.type as Parameters<typeof selectExtensions>[1]["type"];
  return selectExtensions(config.extensions, { during: "align", profile: stage.profile ?? config.defaultProfile, type }).flatMap((e) => {
    if (e.kind !== "ai") return [];
    const r = readChatReceipt(repo, stage.dir, e);
    return [
      {
        id: e.id,
        title: e.title,
        skill: e.skill ? resolveSkillFile(e.skill, repo) : null,
        prompt: e.prompt ?? null,
        record: Boolean(e.record),
        recordKey: e.record ? `${requirementKey(repo, stage.dir)}-${e.id}` : null,
        receipt: chatReceiptPath(stage.dir, e.id),
        status: r === null ? ("todo" as const) : r.error ? ("failed" as const) : ("done" as const),
        detail: r === null ? null : (r.error ?? r.receipt?.ref ?? r.done),
      },
    ];
  });
}

export function chatNext(input: { repo: string; featureDir: string | null; configPath: string; profile: ProfileName | null }): ChatFacts {
  let phasesMode: PhaseMode = "continuous";
  let config: PipelineConfig | null = null;
  try {
    config = loadConfig(input.configPath, input.repo).config;
    phasesMode = config.phases.mode;
  } catch {
    // No usable config yet: the default; the start command reports the problem itself.
  }
  const feature = input.featureDir ? featureStage(input.repo, input.featureDir, input.profile) : null;
  const setUp = fs.existsSync(path.join(input.repo, PROJECT_DIR, "verify.md"));
  return {
    workspace: workspaceFacts(input.repo),
    project: { setUp, advice: setUp ? null : "项目还没有接入（没有 .requirement-pipeline/verify.md）：开始前提醒一句，建议请开发或测试同事运行一次 /laoshi-setup；不接入也可以继续。" },
    phasesMode,
    feature,
    duties: feature && config ? alignDuties(input.repo, feature, config) : [],
  };
}

const MODE_TEXT: Record<PhaseMode, string> = { continuous: "连续", gated: "分阶段", "develop-only": "只做研发" };

export function chatNextText(facts: ChatFacts): string {
  const lines = [`工作区：${facts.workspace.advice}`];
  if (facts.project.advice) lines.push(`项目：${facts.project.advice}`);
  lines.push(`执行方式默认：${MODE_TEXT[facts.phasesMode]}（标准档；快速档一律连续）`);
  const f = facts.feature;
  if (f) {
    lines.push(`需求 ${f.dir}：阶段 ${f.stage}${f.profile ? `，档位 ${f.profile === "quick" ? "快速" : "标准"}` : ""}${f.type ? `，类型 ${f.type}` : ""}`, `下一步：${f.next}`);
    for (const p of f.problems) lines.push(`- ${p}`);
  }
  if (facts.duties.length > 0) lines.push("", "对齐期间要做的事（团队配置的流程扩展，在请需求方确认之前做完）：");
  for (const d of facts.duties) {
    if (d.status !== "todo") {
      lines.push(d.status === "done" ? `- 「${d.title}」已完成${d.detail ? `：${d.detail}` : ""}` : `- 「${d.title}」没有做成：${d.detail}。能解决就再做一次；解决不了不影响开始，流水线会补做`);
      continue;
    }
    lines.push(`- 「${d.title}」还没有做：${[d.skill ? `按 ${d.skill} 的说明做` : null, d.prompt].filter(Boolean).join("；")}`);
    if (d.recordKey) lines.push(`  登记标识（平台支持的话一起提交，重复提交时不变）：${d.recordKey}`);
    lines.push(d.record ? recordInstructions(d.receipt).replace(/^/gm, "  ") : `  做完后写 \`${d.receipt}\`：{ "done": "一句话说明做了什么" }；没有做成写 { "error": "原因" }`);
  }
  return lines.join("\n");
}
