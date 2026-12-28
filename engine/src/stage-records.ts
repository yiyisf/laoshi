// Stage records: what a stage of the flow left behind in a company platform (a compliance or
// process system), as the extensions with `record` report it: which stage of which requirement,
// at which commit, and the platform's own number for it. ADR 0011; contracts/stage-record.md.
//
// A record is only ever what the platform answered. Without a number from the platform the stage
// counts as not recorded, and the report says so.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type ExtensionStep, type McpExtensionStep, placementOf, readRecordFile, type RecordSpec, runScriptExtension, type ScriptExtensionStep } from "./extensions.js";
import { headCommit } from "./gate.js";
import { codebaseOf, userOf } from "./identity.js";
import { type McpServerConfig, withMcp } from "./mcp-client.js";
import { requirementKey } from "./records.js";
import type { PipelineState } from "./state.js";

export interface StageRecord {
  /** The extension that made it. */
  id: string;
  title: string;
  /** Where in the flow, e.g. "after verify". */
  stage: string;
  /** The same for every try of this record: what the platform can recognize a repeated call by. */
  key: string;
  attempt: number;
  specVersion: number | null;
  /** The commit the stage ended at. */
  commit: string | null;
  /** "pending": the platform could not be reached or gave no number; sent again later. */
  status: "recorded" | "pending";
  /** The platform's number for it; null while pending. */
  ref: string | null;
  url: string | null;
  summary: string | null;
  at: string;
  tries: number;
  error: string | null;
  /** Taken from the chat's receipt (records/<id>.json): its content's hash, so an old one is not taken for a changed requirement. */
  receipt?: string;
}

export const RECORDS_FILE = "stage-records.md";

export const STAGE_LABELS: Record<string, string> = {
  align: "需求对齐",
  design: "方案设计",
  design_review: "方案审核",
  implement: "代码实现",
  code_review: "代码评审",
  handoff: "提测说明",
  verify: "功能验证",
  report: "完成报告",
};

export function stageLabel(stage: string): string {
  const [position, hook] = stage.split(" ");
  const name = STAGE_LABELS[hook] ?? hook;
  return position === "during" ? `${name}期间` : `${name}${position === "before" ? "之前" : "之后"}`;
}

const read = (file: string): string | null => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** The last result of a step in this attempt, over its rounds, and how many there were. */
function lastOf(results: PipelineState["results"], step: string): { rounds: number; result: Record<string, unknown> } | null {
  const rounds = Object.entries(results)
    .map(([k, r]) => ({ round: k === step ? 1 : Number(new RegExp(`^${step}-r(\\d+)$`).exec(k)?.[1] ?? 0), result: r }))
    .filter((x) => x.round > 0)
    .sort((a, b) => a.round - b.round);
  const last = rounds.at(-1);
  return last ? { rounds: last.round, result: last.result } : null;
}

/** What the platform calls can use: contracts/stage-record.md. Facts from the state file and git, nothing a model wrote about itself. */
export function stageContext(input: { repo: string; featureDir: string; state: PipelineState; ext: ExtensionStep; key: string; now?: Date }): Record<string, unknown> {
  const { repo, featureDir, state, ext } = input;
  const dir = path.join(repo, featureDir);
  const spec = read(path.join(dir, "spec.md")) ?? "";
  const source = state.worktree?.sourceRepo ?? repo;
  const review = lastOf(state.results, "design_review");
  const code = lastOf(state.results, "code_review");
  const verified = lastOf(state.results, "reverify") ?? lastOf(state.results, "verify");
  const gate = (state.gate?.runs ?? []).filter((r) => r.attempt === state.attempt).at(-1) ?? null;
  const findings = (code?.result.findings as Array<{ severity?: string }> | undefined) ?? [];
  const { position, hook } = placementOf(ext);
  return {
    schema: 1,
    key: input.key,
    at: (input.now ?? new Date()).toISOString(),
    stage: hook,
    stageName: stageLabel(`${position} ${hook}`),
    position,
    extension: { id: ext.id, title: ext.title },
    requirement: {
      key: requirementKey(source, featureDir),
      name: path.posix.basename(featureDir.split(path.sep).join("/")),
      title: (/^#\s+(.+)$/m.exec(spec)?.[1] ?? path.basename(featureDir)).trim(),
      type: state.type ?? "feature",
      profile: state.profile,
      specVersion: specVersionOf(spec),
      attempt: state.attempt,
      featureDir: featureDir.split(path.sep).join("/"),
      repo,
      project: path.basename(source),
    },
    user: state.startedBy ?? userOf(),
    code: { branch: state.branch, baseCommit: state.codeBase?.commit ?? null, commit: headCommit(repo), remote: codebaseOf(source).remote },
    results: {
      designReview: review ? { verdict: review.result.verdict ?? null, rounds: review.rounds } : null,
      designReviewSkipped: state.results.design_review_skipped?.reason ?? null,
      codeReview: code ? { verdict: code.result.verdict ?? null, rounds: code.rounds, findings: findings.length } : null,
      qualityGate: gate ? { passed: gate.passed, newFailures: gate.newFailures, checks: gate.checks.map((c) => ({ name: c.name, result: c.result })) } : null,
      verify: verified ? { result: verified.result.result ?? null, rounds: lastOf(state.results, "reverify")?.rounds ?? 0 } : null,
      report: state.results.report ? { outcome: state.results.report.outcome ?? null } : null,
    },
    documents: Object.fromEntries(
      ["alignment.md", "spec.md", "design.md", "design-review.md", "implementation.md", "code-review.md", "handoff.md", "verification.md", "report.md"]
        .filter((f) => fs.existsSync(path.join(dir, f)))
        .map((f) => [f.replace(/\.md$/, "").replace(/-(\w)/g, (_, c: string) => c.toUpperCase()), path.join(dir, f)]),
    ),
    cards: Object.fromEntries(Object.entries(state.external ?? {}).map(([name, c]) => [name, { id: c.id, url: c.url }])),
    // What earlier stages recorded, so a later one can add to the same ticket.
    records: Object.fromEntries((state.records ?? []).filter((r) => r.status === "recorded").map((r) => [r.id, { id: r.ref, url: r.url }])),
  };
}

export function specVersionOf(spec: string): number | null {
  const n = Number(/^\s*-\s*版本\s*[:：]\s*(\d+)/m.exec(spec)?.[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * The same for the same thing to record: the alignment by the requirement's text (a run that starts
 * over with an unchanged requirement does not record it twice), other stages by the attempt.
 */
export function recordKey(state: PipelineState, repo: string, featureDir: string, ext: ExtensionStep): string {
  const requirement = requirementKey(state.worktree?.sourceRepo ?? repo, featureDir);
  return `${requirement}-${ext.id}-${placementOf(ext).hook === "align" ? `s${state.specHash.slice(0, 10)}` : `a${state.attempt}`}`;
}

/** The value at a dot path such as "data.id" or "items.0.id"; undefined when there is none. */
export function at(value: unknown, dotted: string): unknown {
  return dotted.split(".").reduce<unknown>((v, k) => (v !== null && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), value);
}

const MAX_FILE = 200_000;

/** Fills `{requirement.title}`, `{records.<id>.id}` and `{file:spec.md}` in; an argument that is one placeholder keeps the value's type. */
export function fillArguments(value: unknown, context: Record<string, unknown>, featureAbs: string): unknown {
  const one = (name: string): unknown => {
    if (name.startsWith("file:")) {
      const file = path.resolve(featureAbs, name.slice(5));
      if (path.relative(featureAbs, file).startsWith("..")) throw new Error(`{${name}} 只能是功能目录中的文件`);
      const text = read(file);
      if (text === null) throw new Error(`{${name}}：功能目录中没有这个文件`);
      return text.length > MAX_FILE ? `${text.slice(0, MAX_FILE)}\n……（全文 ${text.length} 字，已截断）` : text;
    }
    const v = at(context, name);
    if (v === undefined) throw new Error(`{${name}} 没有值（可用的见 .pipeline/extensions 下的上下文文件）`);
    return v;
  };
  if (typeof value === "string") {
    const whole = /^\{(file:[^{}]+|[A-Za-z][\w.\-一-鿿]*)\}$/.exec(value);
    if (whole) return one(whole[1]);
    return value.replace(/\{(file:[^{}]+|[A-Za-z][\w.\-一-鿿]*)\}/g, (_, name: string) => {
      const v = one(name);
      return v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    });
  }
  if (Array.isArray(value)) return value.map((v) => fillArguments(v, context, featureAbs));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillArguments(v, context, featureAbs)]));
  return value;
}

/** The JSON a tool printed: all of its output, or the last line that is an object. */
function jsonOf(text: string): unknown {
  const tries = [text, ...text.trim().split(/\r?\n/).reverse()];
  for (const t of tries) {
    try {
      const v = JSON.parse(t) as unknown;
      if (v !== null && typeof v === "object") return v;
    } catch {
      // Not this one.
    }
  }
  return null;
}

export interface Receipt {
  ref: string;
  url: string | null;
  summary: string | null;
}

/** The platform's number (and link) in what it answered. */
export function receiptOf(spec: RecordSpec, output: { text: string; data?: unknown }): Receipt | { error: string } {
  const json = output.data ?? jsonOf(output.text);
  const pick = (p: string | undefined, fallback: string): string | null => {
    const v = json === null ? undefined : at(json, p ?? fallback);
    return typeof v === "number" || (typeof v === "string" && v.trim()) ? String(v).trim() : null;
  };
  const ref = spec.pattern ? ((m) => (m ? (m.groups?.id ?? m[1] ?? m[0]).trim() : null))(new RegExp(spec.pattern).exec(output.text)) : pick(spec.id, "id");
  if (!ref) {
    const shown = output.text.replace(/\s+/g, " ").trim().slice(0, 200);
    return { error: `平台的回应里没有登记编号（${spec.pattern ? `按 record.pattern` : `按 record.id「${spec.id ?? "id"}」`}）${shown ? `：${shown}` : ""}` };
  }
  return { ref, url: pick(spec.url, "url"), summary: pick(spec.summary, "summary") };
}

export interface CallOutcome {
  ok: boolean;
  error: string | null;
  exitCode?: number | null;
  receipt: Receipt | null;
  logFile: string;
}

/** The context of a try, kept so that a later try sends what was true when the stage ended. */
export function contextFile(repo: string, featureDir: string, ext: ExtensionStep, key: string): string {
  return path.join(repo, featureDir, ".pipeline", "extensions", `${ext.id}.${key.split("-").at(-1)}.json`);
}

/** Keeps the context in its file and returns both. */
export function writeContext(input: Parameters<typeof stageContext>[0]): { context: Record<string, unknown>; file: string } {
  const context = stageContext(input);
  const file = contextFile(input.repo, input.featureDir, input.ext, input.key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(context, null, 2));
  return { context, file };
}

/** Where the chat leaves what it did for a `during: "align"` extension, relative to the repository; committed with the requirement. */
export function chatReceiptPath(featureDir: string, id: string): string {
  return `${featureDir.split(path.sep).join("/")}/records/${id}.json`;
}

export interface ChatReceipt {
  receipt: Receipt | null;
  /** For an extension that records nothing: what the chat says it did. */
  done: string | null;
  error: string | null;
  hash: string;
}

/** What the chat left for the extension; null when there is nothing usable. */
export function readChatReceipt(repo: string, featureDir: string, ext: ExtensionStep): ChatReceipt | null {
  const file = path.join(repo, chatReceiptPath(featureDir, ext.id));
  const text = read(file);
  if (text === null) return null;
  const hash = crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
  const r = readRecordFile(file);
  if (r && "error" in r) return { receipt: null, done: null, error: r.error, hash };
  if (r) return { receipt: r, done: null, error: null, hash };
  if ("record" in ext && ext.record) return null;
  const done = at(jsonOf(text), "done");
  return typeof done === "string" && done.trim() ? { receipt: null, done: done.trim().slice(0, 500), error: null, hash } : null;
}

/** Runs a script or MCP extension once, and takes the receipt from its answer when it records. */
export async function callPlatform(ext: ScriptExtensionStep | McpExtensionStep, input: { repo: string; featureDir: string; servers: Record<string, McpServerConfig>; context: Record<string, unknown>; contextFile: string; env?: NodeJS.ProcessEnv }): Promise<CallOutcome> {
  const { repo, featureDir, context } = input;
  if (ext.kind === "script") {
    const r = runScriptExtension(ext, { repo, featureDir, env: { ...(input.env ?? process.env), LAOSHI_CONTEXT_FILE: input.contextFile, LAOSHI_RECORD_KEY: String(context.key) } });
    if (!r.ok) return { ok: false, exitCode: r.exitCode, error: `脚本执行失败（退出码 ${r.exitCode ?? "未知"}），日志见 ${r.logFile}`, receipt: null, logFile: r.logFile };
    const receipt = ext.record ? receiptOf(ext.record, { text: r.stdout }) : null;
    if (receipt && "error" in receipt) return { ok: false, exitCode: 0, error: receipt.error, receipt: null, logFile: r.logFile };
    return { ok: true, exitCode: 0, error: null, receipt, logFile: r.logFile };
  }
  const logFile = path.join(repo, featureDir, ".pipeline", "extensions", `${ext.id}.log`);
  const log = (lines: string[]) => {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.writeFileSync(logFile, [`# ${ext.title} (${ext.id})`, `mcp: ${ext.server} / ${ext.tool}`, `at: ${new Date().toISOString()}`, ...lines, ""].join("\n"));
  };
  try {
    const server = input.servers[ext.server];
    if (!server) throw new Error(`mcpServers 中没有「${ext.server}」`);
    const args = fillArguments(ext.arguments ?? {}, context, path.join(repo, featureDir)) as Record<string, unknown>;
    const r = await withMcp(server, { cwd: repo, timeoutMs: (ext.timeoutSeconds ?? 60) * 1000, env: input.env }, (c) => c.call(ext.tool, args));
    log(["", r.text.slice(0, 20_000), ...(r.data ? ["", JSON.stringify(r.data, null, 2).slice(0, 20_000)] : [])]);
    const receipt = ext.record ? receiptOf(ext.record, r) : null;
    if (receipt && "error" in receipt) return { ok: false, error: receipt.error, receipt: null, logFile };
    return { ok: true, error: null, receipt, logFile };
  } catch (error) {
    const message = `调用「${ext.server}」的 ${ext.tool} 失败：${(error as Error).message}`;
    log(["", message]);
    return { ok: false, error: message, receipt: null, logFile };
  }
}

/** Puts one try's outcome into the state: one entry per key, the latest state of it. */
export function noteRecord(state: PipelineState, ext: ExtensionStep, key: string, context: Record<string, unknown>, outcome: { receipt: Receipt | null; error: string | null; hash?: string }): StageRecord {
  const { position, hook } = placementOf(ext);
  const before = (state.records ?? []).find((r) => r.key === key);
  const entry: StageRecord = {
    id: ext.id,
    title: ext.title,
    stage: `${position} ${hook}`,
    key,
    attempt: before?.attempt ?? state.attempt,
    specVersion: (at(context, "requirement.specVersion") as number | null) ?? null,
    commit: (at(context, "code.commit") as string | null) ?? null,
    status: outcome.receipt ? "recorded" : "pending",
    ref: outcome.receipt?.ref ?? null,
    url: outcome.receipt?.url ?? null,
    summary: outcome.receipt?.summary ?? null,
    at: new Date().toISOString(),
    tries: (before?.tries ?? 0) + 1,
    error: outcome.receipt ? null : (outcome.error ?? "没有登记编号"),
    ...(outcome.hash ? { receipt: outcome.hash } : {}),
  };
  state.records = [...(state.records ?? []).filter((r) => r.key !== key), entry];
  return entry;
}

/** One line per record, for the report and `laoshi sync`. */
export function describeRecords(records: StageRecord[] | null | undefined): string[] {
  return (records ?? []).map((r) =>
    r.status === "recorded"
      ? `阶段登记「${r.title}」（${stageLabel(r.stage)}，第 ${r.attempt} 次尝试）：已登记，编号 ${r.ref}${r.url ? `，${r.url}` : ""}`
      : `阶段登记「${r.title}」（${stageLabel(r.stage)}，第 ${r.attempt} 次尝试）：没有登记成功，试了 ${r.tries} 次：${r.error}`,
  );
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** stage-records.md: the records as a document that is committed with the requirement. */
export function recordsMarkdown(records: StageRecord[]): string {
  return [
    "# 阶段登记",
    "",
    "各阶段在公司平台上的登记结果，由 laoshi 根据平台的回应生成，请不要手工修改。",
    "",
    "| 阶段 | 登记事项 | 结果 | 编号 | 需求版本 | 第几次尝试 | 提交 | 时间（UTC） | 登记标识 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...records.map((r) =>
      [stageLabel(r.stage), r.title, r.status === "recorded" ? "已登记" : "未登记", r.ref ? (r.url ? `[${cell(r.ref)}](${r.url})` : cell(r.ref)) : "—", r.specVersion ?? "—", r.attempt, r.commit?.slice(0, 12) ?? "—", r.at.slice(0, 16).replace("T", " "), `\`${r.key}\``]
        .map((c, i) => (i === 3 ? String(c) : cell(String(c))))
        .join(" | ")
        .replace(/^/, "| ")
        .replace(/$/, " |"),
    ),
    "",
  ].join("\n");
}

/** Writes and commits stage-records.md. Never throws: the state file has the records. */
export function saveRecordsFile(repo: string, featureDir: string, records: StageRecord[], log: (m: string) => void): void {
  saveDocument(repo, featureDir, RECORDS_FILE, recordsMarkdown(records), "阶段登记", log);
}

/** Writes a document of the requirement and commits it, that file only. Never throws. */
export function saveDocument(repo: string, featureDir: string, file: string, text: string, what: string, log: (m: string) => void): void {
  try {
    const rel = `${featureDir.split(path.sep).join("/")}/${file}`;
    fs.writeFileSync(path.join(repo, featureDir, file), text);
    if (headCommit(repo) === null) return; // not a git repository, or no commit yet
    execFileSync("git", ["add", "--", rel], { cwd: repo, stdio: "pipe" });
    if (execFileSync("git", ["status", "--porcelain", "--", rel], { cwd: repo, encoding: "utf8" }).trim() === "") return;
    execFileSync("git", ["commit", "-q", "-m", `docs(${path.basename(featureDir)}): ${what}`, "--", rel], { cwd: repo, stdio: "pipe" });
  } catch (error) {
    log(`${what}没有写进或提交 ${file}：${(error as Error).message.split("\n")[0]}`);
  }
}

export type Perform = (ext: Exclude<ExtensionStep, { kind: "human" }>, key: string, context: Record<string, unknown>, file: string) => Promise<{ receipt: Receipt | null; error: string | null }>;

/** Sends the pending records that `pick` takes once more, each with the context its stage ended with. Returns how many went through. */
export async function resendRecords(input: { repo: string; featureDir: string; state: PipelineState; extensions: ExtensionStep[]; pick: (ext: ExtensionStep) => boolean; perform: Perform; log: (m: string) => void }): Promise<number> {
  const { repo, featureDir, state, log } = input;
  let sent = 0;
  let tried = 0;
  for (const r of (state.records ?? []).filter((x) => x.status === "pending")) {
    const ext = input.extensions.find((e) => e.id === r.id);
    if (!ext || ext.kind === "human" || !ext.record || !input.pick(ext)) continue;
    tried += 1;
    const file = contextFile(repo, featureDir, ext, r.key);
    const kept = jsonOf(read(file) ?? "") as Record<string, unknown> | null;
    const { context } = kept ? { context: kept } : writeContext({ repo, featureDir, state, ext, key: r.key });
    log(`补做阶段登记「${ext.title}」（${stageLabel(r.stage)}，已试过 ${r.tries} 次）`);
    const entry = noteRecord(state, ext, r.key, context, await input.perform(ext, r.key, context, file));
    if (entry.status === "recorded") {
      sent += 1;
      const result = state.results[`ext:${ext.id}`];
      if (result && r.attempt === state.attempt) state.results[`ext:${ext.id}`] = { ...result, ok: true, pending: false, error: null, ref: entry.ref, url: entry.url };
      log(`阶段登记「${ext.title}」已补上，编号 ${entry.ref}`);
    } else log(`阶段登记「${ext.title}」仍没有成功：${entry.error}`);
  }
  if (tried > 0) saveRecordsFile(repo, featureDir, state.records ?? [], log);
  return sent;
}
