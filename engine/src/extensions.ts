// Controlled flow extensions (M3): preserves the core pipeline skeleton and stages,
// while letting install-level or project-level config attach custom extra steps before or
// after fixed lifecycle hooks. Supports three task kinds:
//   - "ai": runs a step agent with a skill file and/or prompt text
//   - "script": runs a shell command (never PowerShell on Windows) and logs its output
//   - "human" (O-F2): the run stops until a person confirms (`req approve`), like the design
//     confirmation point
// O-F1: an "ai" or "script" extension with `review: true` is a check: its problems go to a fix
// step (the code review's fix, up to `maxRounds`), then it runs again. O-F3: `when` limits it to
// requirements whose changed (or planned) files match, or that change the UI. O-F4: `before`.
// Core steps can never be removed or replaced, and quality gates and honest reporting still apply.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ProfileName, RequirementType } from "./config.js";

export const EXTENSION_HOOKS = [
  "design",
  "design_review",
  "implement",
  "code_review",
  "handoff",
  "verify",
  "report",
] as const;

export type ExtensionHook = (typeof EXTENSION_HOOKS)[number];

/** O-F4: hooks an extension can run before (design_review has no "before": it follows design directly). */
export const BEFORE_HOOKS = ["design", "implement", "code_review", "handoff", "verify", "report"] as const satisfies readonly ExtensionHook[];

/** O-F1: where a check can send its problems to a fix step: there is code to fix and the fix can be reviewed. */
export const REVIEW_AFTER_HOOKS = ["implement", "code_review"] as const satisfies readonly ExtensionHook[];
export const REVIEW_BEFORE_HOOKS = ["code_review", "handoff"] as const satisfies readonly ExtensionHook[];

/** O-F3: run only when the changed (or, before implementation, the planned) files match, or the UI changes. */
export interface ExtensionWhen {
  /** Globs relative to the repository, e.g. "db/migrations/**" or "**\/*.sql"; any match is enough. */
  paths?: string[];
  /** true: only when the design says the UI changes; false: only when it does not. */
  uiChange?: boolean;
}

export type ExtensionRequirementType = RequirementType | "feature";

export interface ExtensionBase {
  /** Unique identifier (lowercase ASCII, digits, - or _), e.g. "test-cases" or "archive-build". */
  id: string;
  /** Human-readable title shown in logs and status. */
  title: string;
  /** Fixed core stage after which this extension runs (exactly one of after / before). */
  after?: ExtensionHook;
  /** O-F4: fixed core stage before which this extension runs. */
  before?: ExtensionHook;
  /** O-F3: conditions; runs every time when omitted. */
  when?: ExtensionWhen;
  /** Optional profile filter; runs on all profiles when omitted. */
  profiles?: ProfileName[];
  /** Optional requirement type filter ("feature" matches standard requirements); runs on all types when omitted. */
  types?: ExtensionRequirementType[];
  /** "fail" (default) stops the pipeline on failure; "warn" logs a warning and continues. */
  onFailure?: "warn" | "fail";
}

/** O-F1: a check whose problems go to a fix step, then it runs again. */
interface Reviewable {
  review?: boolean;
  /** Check, fix, check again: at most this many fixes (default 2). */
  maxRounds?: number;
}

export interface AiExtensionStep extends ExtensionBase, Reviewable {
  kind: "ai";
  role?: "builder" | "reviewer";
  /** Path to a skill directory (containing SKILL.md) or markdown file, relative to repo or absolute. */
  skill?: string;
  /** Prompt instructions appended after the skill (at least one of skill or prompt is required). */
  prompt?: string;
  timeoutMinutes?: number;
}

export interface ScriptExtensionStep extends ExtensionBase, Reviewable {
  kind: "script";
  /** Shell command to execute. */
  command: string;
  /** Working directory relative to repo root (defaults to repo root). */
  cwd?: string;
  timeoutSeconds?: number;
}

/** O-F2: a person confirms before the run goes on (e.g. a UI designer, a DBA). */
export interface HumanExtensionStep extends ExtensionBase {
  kind: "human";
  /** What the person checks and where, shown in the notification and the "waiting for you" list. */
  instructions?: string;
  /** Who should confirm (a role or a name), shown with the instructions. */
  who?: string;
}

export type ExtensionStep = AiExtensionStep | ScriptExtensionStep | HumanExtensionStep;

/** "after design" / "before implement", for logs and the flow preview. */
export function placementOf(step: Pick<ExtensionBase, "after" | "before">): { position: "before" | "after"; hook: ExtensionHook } {
  return step.before ? { position: "before", hook: step.before } : { position: "after", hook: step.after as ExtensionHook };
}

/** Glob ("**", "*", "?") to a regular expression over "/"-separated relative paths. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  const g = glob.replace(/\\/g, "/").replace(/^\.\//, "");
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        i++;
        if (g[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  // A directory name matches everything under it.
  return new RegExp(`^${re}(?:/.*)?$`);
}

/** Whether `when` holds for these files and UI flag; unknown facts (null) never hold. */
export function whenHolds(when: ExtensionWhen | undefined, facts: { files: string[] | null; uiChange: boolean | null }): { holds: boolean; why: string } {
  if (!when) return { holds: true, why: "" };
  if (when.uiChange !== undefined) {
    if (facts.uiChange === null) return { holds: false, why: "方案没有说明是否改界面" };
    if (facts.uiChange !== when.uiChange) return { holds: false, why: when.uiChange ? "这次不改界面" : "这次改了界面" };
  }
  if (when.paths && when.paths.length > 0) {
    if (!facts.files || facts.files.length === 0) return { holds: false, why: "没有改动或计划改动的文件可以比对" };
    const res = when.paths.map(globToRegExp);
    const hit = facts.files.find((f) => res.some((r) => r.test(f.replace(/\\/g, "/"))));
    if (!hit) return { holds: false, why: `改动的文件都不匹配 ${when.paths.join("、")}` };
    return { holds: true, why: `${hit} 匹配` };
  }
  return { holds: true, why: "" };
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,48}$/;
const PROFILES: readonly string[] = ["quick", "standard"];
const TYPES: readonly string[] = ["feature", "defect", "refactor", "assessment"];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Resolves a skill path (file or directory containing SKILL.md). */
export function resolveSkillFile(skillPath: string, repoDir?: string): string {
  const base = path.isAbsolute(skillPath) ? skillPath : path.resolve(repoDir ?? process.cwd(), skillPath);
  if (fs.existsSync(base) && fs.statSync(base).isDirectory()) {
    return path.join(base, "SKILL.md");
  }
  return base;
}

/** Validates raw `extensions` config array, returning normalized entries and any validation errors. */
export function validateExtensions(raw: unknown, repoDir?: string): { extensions: ExtensionStep[]; errors: string[] } {
  if (raw === undefined || raw === null) return { extensions: [], errors: [] };
  if (!Array.isArray(raw)) return { extensions: [], errors: ["extensions 必须是数组"] };

  const extensions: ExtensionStep[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  raw.forEach((item, i) => {
    const prefix = `extensions[${i}]`;
    if (!isRecord(item)) {
      errors.push(`${prefix} 必须是对象`);
      return;
    }
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!ID_RE.test(id)) errors.push(`${prefix}.id 必须是小写字母/数字开头，仅含 a-z、0-9、-、_`);
    else if (seen.has(id)) errors.push(`${prefix}.id 重复：${id}`);
    else seen.add(id);

    const title = typeof item.title === "string" ? item.title.trim() : "";
    if (!title) errors.push(`${prefix}.title 不能为空`);

    const after = typeof item.after === "string" ? item.after.trim() : "";
    const before = typeof item.before === "string" ? item.before.trim() : "";
    if (after && before) errors.push(`${prefix} 只能写 after 或 before 中的一个`);
    else if (before) {
      if (!(BEFORE_HOOKS as readonly string[]).includes(before)) errors.push(`${prefix}.before 必须是 ${BEFORE_HOOKS.join("、")} 之一`);
    } else if (!(EXTENSION_HOOKS as readonly string[]).includes(after)) {
      errors.push(`${prefix}.after 必须是 ${EXTENSION_HOOKS.join("、")} 之一`);
    }
    const placement = before ? { before: before as ExtensionHook } : { after: after as ExtensionHook };

    const kind = item.kind;
    if (kind !== "ai" && kind !== "script" && kind !== "human") {
      errors.push(`${prefix}.kind 必须是 "ai"、"script" 或 "human"`);
      return;
    }

    let when: ExtensionWhen | undefined;
    if (item.when !== undefined) {
      if (!isRecord(item.when)) errors.push(`${prefix}.when 必须是对象，例如 { "paths": ["db/migrations/**"] }`);
      else {
        const w: ExtensionWhen = {};
        if (item.when.paths !== undefined) {
          if (!Array.isArray(item.when.paths) || item.when.paths.length === 0 || !item.when.paths.every((x) => typeof x === "string" && x.trim())) {
            errors.push(`${prefix}.when.paths 必须是非空的路径模式数组`);
          } else w.paths = (item.when.paths as string[]).map((x) => x.trim());
        }
        if (item.when.uiChange !== undefined) {
          if (typeof item.when.uiChange !== "boolean") errors.push(`${prefix}.when.uiChange 必须是 true 或 false`);
          else w.uiChange = item.when.uiChange;
        }
        const unknown = Object.keys(item.when).filter((k) => k !== "paths" && k !== "uiChange");
        if (unknown.length > 0) errors.push(`${prefix}.when 不认识：${unknown.join("、")}（可用 paths、uiChange）`);
        if (w.paths || w.uiChange !== undefined) when = w;
      }
    }

    let reviewable: Reviewable = {};
    if (item.review !== undefined || item.maxRounds !== undefined) {
      if (kind === "human") errors.push(`${prefix}：human 类型不能设置 review / maxRounds`);
      else if (item.review !== undefined && typeof item.review !== "boolean") errors.push(`${prefix}.review 必须是 true 或 false`);
      else if (item.review === true) {
        const ok = before ? (REVIEW_BEFORE_HOOKS as readonly string[]).includes(before) : (REVIEW_AFTER_HOOKS as readonly string[]).includes(after);
        if (!ok) {
          errors.push(
            `${prefix}：review 检查只能放在有代码可修的位置：after ${REVIEW_AFTER_HOOKS.join("、")}，或 before ${REVIEW_BEFORE_HOOKS.join("、")}`,
          );
        }
        const maxRounds = item.maxRounds !== undefined ? Number(item.maxRounds) : 2;
        if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 5) errors.push(`${prefix}.maxRounds 必须是 1～5 的整数`);
        reviewable = { review: true, maxRounds };
      } else if (item.maxRounds !== undefined) errors.push(`${prefix}.maxRounds 只在 review 为 true 时有效`);
    }

    const onFailure = item.onFailure ?? "fail";
    if (onFailure !== "fail" && onFailure !== "warn") {
      errors.push(`${prefix}.onFailure 必须是 "fail" 或 "warn"`);
    }

    let profiles: ProfileName[] | undefined;
    if (item.profiles !== undefined) {
      if (!Array.isArray(item.profiles) || !item.profiles.every((p) => typeof p === "string" && PROFILES.includes(p))) {
        errors.push(`${prefix}.profiles 只能包含 ${PROFILES.join("、")}`);
      } else {
        profiles = item.profiles as ProfileName[];
      }
    }

    let types: ExtensionRequirementType[] | undefined;
    if (item.types !== undefined) {
      if (!Array.isArray(item.types) || !item.types.every((t) => typeof t === "string" && TYPES.includes(t))) {
        errors.push(`${prefix}.types 只能包含 ${TYPES.join("、")}`);
      } else {
        types = item.types as ExtensionRequirementType[];
      }
    }

    if (kind === "human") {
      const instructions = typeof item.instructions === "string" && item.instructions.trim() ? item.instructions.trim() : undefined;
      const who = typeof item.who === "string" && item.who.trim() ? item.who.trim() : undefined;
      extensions.push({
        id,
        title,
        ...placement,
        kind: "human",
        ...(instructions ? { instructions } : {}),
        ...(who ? { who } : {}),
        ...(profiles ? { profiles } : {}),
        ...(types ? { types } : {}),
        ...(when ? { when } : {}),
        onFailure: onFailure === "warn" ? "warn" : "fail",
      });
    } else if (kind === "ai") {
      const role = item.role ?? "builder";
      if (role !== "builder" && role !== "reviewer") errors.push(`${prefix}.role 必须是 "builder" 或 "reviewer"`);
      const skill = typeof item.skill === "string" && item.skill.trim() ? item.skill.trim() : undefined;
      const prompt = typeof item.prompt === "string" && item.prompt.trim() ? item.prompt.trim() : undefined;
      if (!skill && !prompt) errors.push(`${prefix}（ai 类型）至少需要配置 skill 或 prompt`);
      if (skill && repoDir) {
        const resolved = resolveSkillFile(skill, repoDir);
        if (!fs.existsSync(resolved)) errors.push(`${prefix}.skill 指向的文件不存在：${resolved}`);
      }
      const timeoutMinutes = item.timeoutMinutes !== undefined ? Number(item.timeoutMinutes) : undefined;
      if (timeoutMinutes !== undefined && (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0)) {
        errors.push(`${prefix}.timeoutMinutes 必须是正数`);
      }
      extensions.push({
        id,
        title,
        ...placement,
        kind: "ai",
        role: role === "reviewer" ? "reviewer" : "builder",
        ...(skill ? { skill } : {}),
        ...(prompt ? { prompt } : {}),
        ...(profiles ? { profiles } : {}),
        ...(types ? { types } : {}),
        ...(timeoutMinutes ? { timeoutMinutes } : {}),
        ...(when ? { when } : {}),
        ...reviewable,
        onFailure: onFailure === "warn" ? "warn" : "fail",
      });
    } else {
      const command = typeof item.command === "string" ? item.command.trim() : "";
      if (!command) errors.push(`${prefix}.command 不能为空`);
      const cwd = typeof item.cwd === "string" && item.cwd.trim() ? item.cwd.trim() : undefined;
      const timeoutSeconds = item.timeoutSeconds !== undefined ? Number(item.timeoutSeconds) : 180;
      if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
        errors.push(`${prefix}.timeoutSeconds 必须是正数`);
      }
      extensions.push({
        id,
        title,
        ...placement,
        kind: "script",
        command,
        ...(cwd ? { cwd } : {}),
        ...(profiles ? { profiles } : {}),
        ...(types ? { types } : {}),
        timeoutSeconds,
        ...(when ? { when } : {}),
        ...reviewable,
        onFailure: onFailure === "warn" ? "warn" : "fail",
      });
    }
  });

  return { extensions, errors };
}

/** Merges install-level and project-level extensions by id (project overrides same id, appends new). */
export function mergeExtensions(base: ExtensionStep[], override: ExtensionStep[]): ExtensionStep[] {
  const byId = new Map<string, ExtensionStep>();
  for (const step of base) byId.set(step.id, step);
  for (const step of override) byId.set(step.id, step);
  return [...byId.values()];
}

/** Selects extensions applicable to a specific hook (after it, or with `before`, before it), profile, and requirement type. */
export function selectExtensions(
  extensions: ExtensionStep[],
  ctx: ({ after: ExtensionHook; before?: undefined } | { before: ExtensionHook; after?: undefined }) & { profile: ProfileName; type?: ExtensionRequirementType | null },
): ExtensionStep[] {
  const effectiveType: ExtensionRequirementType = ctx.type ?? "feature";
  return extensions.filter((step) => {
    if (ctx.before !== undefined ? step.before !== ctx.before : step.before !== undefined || step.after !== ctx.after) return false;
    if (step.profiles && step.profiles.length > 0 && !step.profiles.includes(ctx.profile)) return false;
    if (step.types && step.types.length > 0 && !step.types.includes(effectiveType)) return false;
    return true;
  });
}

export interface ScriptExtensionResult {
  ok: boolean;
  exitCode: number | null;
  output: string;
  logFile: string;
}

/** Executes a script extension step and saves its output to `.pipeline/extensions/<id>.log`. */
export function runScriptExtension(
  step: ScriptExtensionStep,
  input: { repo: string; featureDir: string; env?: NodeJS.ProcessEnv },
): ScriptExtensionResult {
  const cwd = step.cwd ? path.resolve(input.repo, step.cwd) : input.repo;
  const env: NodeJS.ProcessEnv = {
    ...(input.env ?? process.env),
    LAOSHI_REPO: input.repo,
    LAOSHI_FEATURE_DIR: input.featureDir,
    LAOSHI_EXTENSION_ID: step.id,
    LAOSHI_HOOK: placementOf(step).hook,
    LAOSHI_HOOK_POSITION: placementOf(step).position,
  };
  const timeout = (step.timeoutSeconds ?? 180) * 1000;
  // shell: true runs cmd.exe /d /s /c with verbatim arguments on Windows (never PowerShell) and /bin/sh -c on POSIX.
  const r = spawnSync(step.command, { cwd, env, encoding: "utf8", timeout, shell: true, windowsHide: true });

  const output = [r.stdout ?? "", r.stderr ?? "", r.error ? `ERROR: ${r.error.message}` : ""].filter(Boolean).join("\n").trim();
  const logFile = path.join(input.repo, input.featureDir, ".pipeline", "extensions", `${step.id}.log`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(
    logFile,
    [`# ${step.title} (${step.id})`, `hook: ${placementOf(step).position} ${placementOf(step).hook}`, `command: ${step.command}`, `cwd: ${cwd}`, `exitCode: ${r.status ?? "null"}`, "", output, ""].join("\n"),
    "utf8",
  );
  return { ok: r.status === 0 && !r.error, exitCode: r.status, output, logFile };
}

/** Builds the complete prompt for an AI/skill extension step. */
export function buildAiExtensionPrompt(step: AiExtensionStep, input: { repo: string; featureDir: string; resultFile?: string; round?: number }): string {
  const where = placementOf(step);
  const parts: string[] = [
    `# 扩展步骤：${step.title}（${step.id}）`,
    "",
    "<pipeline-context>",
    `- 仓库目录：${input.repo}`,
    `- 功能目录：${input.featureDir}`,
    `- 触发阶段：${where.hook} ${where.position === "before" ? "之前" : "之后"}`,
    ...(step.review && input.round ? [`- 检查轮次：第 ${input.round} 次（最多修复 ${step.maxRounds ?? 2} 次）`] : []),
    "</pipeline-context>",
    "",
  ];
  if (step.skill) {
    const file = resolveSkillFile(step.skill, input.repo);
    if (fs.existsSync(file)) {
      parts.push("## 关联 Skill 说明", "", fs.readFileSync(file, "utf8").trim(), "");
    } else {
      parts.push(`（提示：未能读取 skill 文件 ${file}，请按下方任务说明执行。）`, "");
    }
  }
  if (step.prompt) {
    parts.push("## 任务说明", "", step.prompt.trim(), "");
  }
  if (step.review && input.resultFile) {
    parts.push(
      "## 检查结果",
      "",
      "这是一项检查：只检查、不修改产品代码和测试代码，修复由流水线的修复步骤完成。",
      `完成后把结论写入结果文件 \`${input.resultFile}\`（JSON）：`,
      "",
      "```json",
      '{ "verdict": "changes_required", "findings": [{ "title": "一句话说清问题", "file": "src/x.ts", "line": 12, "suggestion": "一句话说修复方向" }] }',
      "```",
      "",
      "- `verdict`：`pass`（没有必须修复的问题）或 `changes_required`。",
      "- `findings`：每个必须修复的问题一条；只报告你确认过的问题，没有问题时写空数组。",
      "",
    );
  }
  parts.push("完成后请直接总结产出与结论；不要修改无关文件。");
  return parts.join("\n");
}
