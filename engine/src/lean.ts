// Steps the engine can do itself or leave out, and what it checks about the result (ADR 0012).
// Pure functions on the documents the steps wrote; pipeline.ts decides where they apply.
//
// Each shortcut falls back to the agent step as soon as a fact is missing: a document without the
// expected section, a plan without a file list. Nothing here guesses.

import { parseCriteria, pipelineResult, section } from "./checklist.js";
import { matchesPath } from "./gate.js";

export interface StreamlineSettings {
  /** The handoff note is put together by the engine when testing follows right away. */
  handoff: boolean;
  /** No service start step when the platform's services are up and healthy. */
  serviceStart: boolean;
  /** No separate design review for a low-risk change of the quick profile. Off until a team turns it on. */
  designReview: boolean;
  /** Low risk: at most this many files besides tests … */
  maxFiles: number;
  /** … and none of these (globs, compared without case). */
  riskPaths: string[];
}

export const DEFAULT_STREAMLINE: StreamlineSettings = {
  handoff: true,
  serviceStart: true,
  designReview: false,
  maxFiles: 3,
  riskPaths: [
    "**/*migration*/**",
    "**/*.sql",
    "**/*auth*",
    "**/*auth*/**",
    "**/*permission*",
    "**/*permission*/**",
    "**/*security*",
    "**/*security*/**",
    "**/*payment*",
    "**/*payment*/**",
    "**/*billing*",
    "**/*billing*/**",
    "**/package.json",
    "**/pom.xml",
    "**/build.gradle*",
    "**/go.mod",
    "**/requirements*.txt",
    "**/pyproject.toml",
    "**/dockerfile*",
    "**/*.yml",
    "**/*.yaml",
  ],
};

export function validateStreamline(value: unknown): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return ["streamline 必须是对象"];
  const v = value as Record<string, unknown>;
  const errors: string[] = [];
  const unknown = Object.keys(v).filter((k) => !(k in DEFAULT_STREAMLINE));
  if (unknown.length > 0) errors.push(`streamline 不认识：${unknown.join("、")}（可用 ${Object.keys(DEFAULT_STREAMLINE).join("、")}）`);
  for (const k of ["handoff", "serviceStart", "designReview"]) if (typeof v[k] !== "boolean") errors.push(`streamline.${k} 必须是 true 或 false`);
  if (!Number.isInteger(v.maxFiles) || (v.maxFiles as number) < 1) errors.push("streamline.maxFiles 必须是正整数");
  if (!Array.isArray(v.riskPaths) || !v.riskPaths.every((p) => typeof p === "string" && p.trim())) errors.push("streamline.riskPaths 必须是路径模式的数组");
  return errors;
}

const TEST_FILE = /(^|\/)(tests?|__tests__|spec|e2e)\/|[._-](test|spec)\.[^/]+$|(^|\/)test_[^/]+$|Tests?\.[a-z]+$/;
const isTest = (f: string) => TEST_FILE.test(f);

/** Why these files are more than a low-risk change; null when they are not. */
export function riskOf(files: string[], settings: Pick<StreamlineSettings, "maxFiles" | "riskPaths">): string | null {
  const code = files.map((f) => f.replace(/\\/g, "/")).filter((f) => !isTest(f));
  if (code.length > settings.maxFiles) return `涉及 ${code.length} 个文件（上限 ${settings.maxFiles}）`;
  const hit = code.find((f) => settings.riskPaths.some((p) => matchesPath(f.toLowerCase(), p.toLowerCase())));
  return hit ? `涉及 ${hit}` : null;
}

const text = (lines: string[]) => lines.join("\n").trim();
/** The section says there is nothing, and only that: "没有处理并发" is not nothing. */
const isNone = (t: string) => /^(?:[-*]\s*)?(无|没有|暂无)(阻塞(性)?问题|未完成(的)?(事项|项)?|已知问题|遗留问题|假设)?[。.]?$/.test(t);

/** Whether the design of a quick requirement can go to implementation without its own review: null when it can, else why not. */
export function needsDesignReview(design: string, files: string[], settings: StreamlineSettings): string | null {
  if (files.length === 0) return "方案没有列出要改的文件";
  // A directory in the plan says nothing about how much changes in it.
  const vague = files.find((f) => /[/*]$/.test(f) || !/\.[^/]+$|(^|\/)(Dockerfile|Makefile)$/.test(f));
  if (vague) return `方案只写到目录：${vague}`;
  const risk = riskOf(files, settings);
  if (risk) return risk;
  const open = text(section(design, /阻塞问题/));
  if (!open) return "方案没有写明有没有阻塞问题";
  if (!isNone(open)) return "方案有阻塞问题";
  const assumptions = text(section(design, /假设/));
  if (/数据|权限/.test(assumptions) && !isNone(assumptions)) return "方案的假设影响数据或权限";
  return null;
}

/** Every section of a document whose heading matches (a sliced implementation repeats them), headings inside made plain. */
function sections(doc: string, title: RegExp): string {
  const out: string[] = [];
  let rest = doc;
  for (;;) {
    const found = section(rest, title);
    const lines = rest.split(/\r?\n/);
    const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && title.test(l));
    if (start < 0) return out.join("\n\n");
    const t = text(found);
    if (t) out.push(t.replace(/^#{1,6}\s+(.*)$/gm, "**$1**"));
    rest = lines.slice(start + 1 + found.length).join("\n");
  }
}

export interface HandoffFacts {
  title: string;
  branch: string | null;
  base: string | null;
  head: string | null;
  design: string;
  implementation: string;
  /** Lines of the quality gate and the acceptance test check. */
  checks: string[];
  review: { rounds: number; verdict: string | null; unreviewed: Finding[]; suggestions: Finding[] };
  hasVerifyGuide: boolean;
}

export interface Finding {
  id?: string;
  severity?: string;
  file?: string;
  line?: number;
  title?: string;
}

export const findingText = (f: Finding) => `${f.id ?? "意见"}（${f.severity ?? "未写级别"}）${f.title ?? ""}${f.file ? `（${f.file}${f.line ? `:${f.line}` : ""}）` : ""}`;

/** handoff.md from what the design, the implementation and the review wrote down; null when one of them lacks what it needs. */
export function handoffFrom(f: HandoffFacts): string | null {
  const change = sections(f.design, /影响摘要/);
  const run = sections(f.design, /运行方式/);
  const tests = sections(f.implementation, /验收标准与测试对照/);
  const results = sections(f.implementation, /测试与检查结果/);
  const left = sections(f.implementation, /未完成事项|已知问题/);
  if (!change || !run || !tests || !results || !left) return null;
  const risks = sections(f.design, /影响范围与风险/);
  const known = [isNone(left) ? "" : left, ...(f.review.suggestions.length > 0 ? ["评审提出的非必须意见（是否处理见 code-review.md 的处理记录）：", ...f.review.suggestions.map((x) => `- ${findingText(x)}`)] : [])].filter(Boolean).join("\n");
  return [
    `# 提测说明：${f.title}`,
    "",
    "由流水线根据方案、实现记录和评审结果整理，供紧接着的功能验证使用。",
    "",
    "## 1. 这次改了什么",
    "",
    change,
    "",
    `- 分支：${f.branch ?? "（无）"}`,
    `- 提交范围：${f.base?.slice(0, 12) ?? "未知"}..${f.head?.slice(0, 12) ?? "未知"}`,
    "",
    "## 2. 怎么跑起来",
    "",
    run,
    "",
    "## 3. 自测结果",
    "",
    results,
    "",
    ...f.checks.map((l) => `- ${l}`),
    `- 代码评审：${f.review.rounds} 轮，最后一轮结论为${f.review.verdict === "pass" ? "通过" : "需要修改（之后已修复，没有再评审）"}`,
    "",
    tests,
    "",
    "## 4. 建议重点测试",
    "",
    ...(f.review.unreviewed.length > 0 ? ["最后一轮评审提出、修复后没有再评审的意见：", "", ...f.review.unreviewed.map((x) => `- ${findingText(x)}`), ""] : []),
    risks || "没有单独列出。",
    "",
    "## 5. 已知问题和未完成项",
    "",
    known || "无",
    "",
    "## 6. 测试需要的准备",
    "",
    f.hasVerifyGuide ? "按 `.requirement-pipeline/verify.md` 准备。" : "没有单独整理，见上面的“怎么跑起来”。",
    "",
  ].join("\n");
}

export type AcVerdict = "pass" | "fail" | "unverified";

/** The verdicts in verification.md's tables: a row starts with the criterion and then says the verdict; the last row counts. */
export function acVerdicts(verification: string): Map<string, AcVerdict> {
  const out = new Map<string, AcVerdict>();
  for (const line of verification.split(/\r?\n/)) {
    if (!/^\s*\|/.test(line)) continue;
    const cells = line.trim().replace(/^\|/, "").split("|").map((c) => c.replace(/[*_`~]/g, "").trim());
    const ids = cells[0].match(/AC-\d+(?:\.\d+)*/g);
    if (!ids) continue;
    for (const cell of cells.slice(1)) {
      const verdict = /^[✗❌]?\s*(不通过|未通过|失败)/.test(cell) || /^[✗❌]/.test(cell) ? "fail" : /^(无法验证|未验证|没有验证|待重新部署|待人工)/.test(cell) ? "unverified" : /^[✓✅]?\s*通过|^[✓✅]/.test(cell) ? "pass" : null;
      if (!verdict) continue;
      for (const id of ids) out.set(id, verdict);
      break;
    }
  }
  return out;
}

export interface AcCheck {
  missing: string[];
  failed: string[];
  unverified: string[];
}

/** The spec's criteria against verification.md. A criterion put off ("以后再说") does not count. */
export function checkCriteria(spec: string, verification: string): AcCheck {
  const verdicts = acVerdicts(verification);
  const ids = parseCriteria(spec).filter((c) => c.required).map((c) => c.id);
  return {
    missing: ids.filter((id) => !verdicts.has(id) && pipelineResult(id, verification).result === "unknown"),
    failed: ids.filter((id) => verdicts.get(id) === "fail"),
    unverified: ids.filter((id) => verdicts.get(id) === "unverified"),
  };
}

/** What the verification's agent is asked to add, once; null when its result and its table agree and every criterion has a verdict. */
export function verificationProblem(check: AcCheck, passed: boolean): string | null {
  const problems: string[] = [];
  if (check.missing.length > 0) problems.push(`这些验收标准在 verification.md 的结果表中没有结论：${check.missing.join("、")}。逐条补做验证并写上结论（通过 / 不通过 / 无法验证）和证据；做不了的写"无法验证"和原因，不要写成通过`);
  const open = [...check.failed.map((id) => `${id} 不通过`), ...check.unverified.map((id) => `${id} 无法验证`)];
  if (passed && open.length > 0) problems.push(`结果文件写的是全部通过，但结果表中 ${open.join("、")}。核对后改正其中不对的一个；表中每条验收标准的最后一行应当是最新的结论`);
  return problems.length > 0 ? problems.join("\n") : null;
}

/** Facts that rule out "已完成，可以验收", from the engine's own records. */
export function openIssues(input: { gateFailures: string[]; criteria: AcCheck | null; verify: string | null }): string[] {
  const out: string[] = [];
  if (input.gateFailures.length > 0) out.push(`质量门仍有检查失败：${input.gateFailures.join("、")}`);
  if (input.verify === "defects_found" || input.verify === "defects_remaining") out.push("最后一次验证仍有没修好的缺陷");
  if (input.verify === "blocked") out.push("关键的验收标准因环境原因没能验证");
  const c = input.criteria;
  if (c?.failed.length) out.push(`验收标准不通过：${c.failed.join("、")}`);
  if (c?.unverified.length) out.push(`验收标准无法验证：${c.unverified.join("、")}`);
  if (c?.missing.length) out.push(`验收标准没有验证结论：${c.missing.join("、")}`);
  return out;
}
