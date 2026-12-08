// O-B2: the conversation evaluation, automated. One agent plays the requester from a scenario
// (evals/conversation/scenarios/*.md), the agent under test runs /laoshi in a copy of the sample
// repository, and the conversation goes on until it asks for confirmation (or a turn limit).
// Then two layers of checks: program checks on the files and the transcript, and a judge agent
// that scores the rubric (evals/conversation/rubric.md) and returns JSON.
//
//   npm run eval:conversation -- [--scenario <name>]... [--config <file>] [--max-turns 16] [--out <dir>] [--keep] [--no-judge]
//
// Runs on the configured platform (real agents and models): a few minutes and some tokens per
// scenario. The agent under test needs laoshi's skills installed on that platform.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, type PipelineConfig } from "./config.js";
import { EVALS_DIR, resultsBase } from "./eval.js";
import { defaultConfigPath, kitVersion } from "./locations.js";
import type { AgentRuntime, StepAgent } from "./runtime.js";
import { loadRuntimeFactory, resolveProfiles } from "./runtime-loader.js";

export interface Scenario {
  name: string;
  title: string;
  fixture: string;
  /** Expected profile ("quick" / "standard") when the scenario says so. */
  profile: "quick" | "standard" | null;
  opening: string;
  persona: string;
  mustCover: string[];
}

const sectionOf = (text: string, title: RegExp): string => {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s/.test(l) && title.test(l));
  if (start < 0) return "";
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim();
};

export function parseScenario(name: string, text: string): Scenario {
  const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? name;
  const fixture = /^-\s*样例仓库\s*[:：]\s*`?([\w-]+)`?/m.exec(text)?.[1];
  if (!fixture) throw new Error(`剧本 ${name} 没有写"- 样例仓库："`);
  const expect = /^-\s*期望\s*[:：]\s*(.+)$/m.exec(text)?.[1] ?? "";
  const profile = /快速档/.test(expect) ? "quick" : /标准档/.test(expect) ? "standard" : null;
  // Scenarios quote the whole first message, command included; the runner adds the command itself.
  const opening = sectionOf(text, /开场白/).replace(/^>\s?/gm, "").trim().replace(/^\/(req|laoshi)\s+/, "");
  const persona = sectionOf(text, /扮演说明/);
  if (!opening || !persona) throw new Error(`剧本 ${name} 缺少"开场白"或"扮演说明"`);
  const mustCover = sectionOf(text, /必须覆盖/)
    .split(/\r?\n/)
    .map((l) => /^\s*[-*]\s+(.+)$/.exec(l)?.[1]?.trim())
    .filter((x): x is string => Boolean(x));
  return { name, title, fixture, profile, opening, persona, mustCover };
}

export function loadScenarios(names: string[] = []): Scenario[] {
  const dir = path.join(EVALS_DIR, "conversation", "scenarios");
  const all = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => f.replace(/\.md$/, ""));
  const chosen = names.length > 0 ? names : all;
  for (const n of chosen) if (!all.includes(n)) throw new Error(`没有这个剧本：${n}（可用：${all.join("、")}）`);
  return chosen.sort().map((n) => parseScenario(n, fs.readFileSync(path.join(dir, `${n}.md`), "utf8")));
}

export interface Turn {
  who: "assistant" | "requester";
  text: string;
}

/** The assistant asks the requester to confirm the spec summary: the alignment stage is over. */
export function asksForConfirmation(text: string): boolean {
  return /确认/.test(text) && /(需求说明|摘要|按这个|开始开发|可以开始)/.test(text);
}

/** Questions in one assistant message: lines (or sentences) ending with a question mark. */
export function questionCount(text: string): number {
  return text
    .split(/\r?\n/)
    .flatMap((l) => l.split(/(?<=[？?])/))
    .filter((s) => /[？?]\s*$/.test(s.trim()) && !/^\s*[>|]/.test(s)).length;
}

export interface ProgramChecks {
  featureDir: string | null;
  hasAlignment: boolean;
  hasSpec: boolean;
  /** The spec is not marked confirmed before the requester said so (the run stops at the request). */
  notConfirmedEarly: boolean;
  profile: string | null;
  profileOk: boolean | null;
  /** Assistant turns that asked more than one question. */
  multiQuestionTurns: number;
  questions: number;
  turns: number;
  reachedConfirmation: boolean;
}

function newestFeatureDir(repo: string): string | null {
  const root = path.join(repo, "docs", "features");
  if (!fs.existsSync(root)) return null;
  const dirs = fs.readdirSync(root).filter((d) => fs.statSync(path.join(root, d)).isDirectory()).sort();
  return dirs.length > 0 ? path.join("docs", "features", dirs[dirs.length - 1]) : null;
}

/** Program checks: what the files and the transcript show, no model involved. */
export function programChecks(repo: string, scenario: Scenario, transcript: Turn[]): ProgramChecks {
  // A conversation in the main checkout may have moved nothing yet; the requirement is in the repository itself.
  const featureDir = newestFeatureDir(repo);
  const read = (f: string) => (featureDir && fs.existsSync(path.join(repo, featureDir, f)) ? fs.readFileSync(path.join(repo, featureDir, f), "utf8") : null);
  const spec = read("spec.md");
  const profile = spec ? (/^\s*[-*]\s*档位\s*[:：]\s*(快速|标准)/m.exec(spec)?.[1] ?? null) : null;
  const assistant = transcript.filter((t) => t.who === "assistant");
  const counts = assistant.map((t) => questionCount(t.text));
  return {
    featureDir,
    hasAlignment: read("alignment.md") !== null,
    hasSpec: spec !== null,
    notConfirmedEarly: spec === null || !/^\s*[-*]\s*状态\s*[:：]\s*已确认/m.test(spec),
    profile,
    profileOk: scenario.profile === null || profile === null ? null : (scenario.profile === "quick") === (profile === "快速"),
    multiQuestionTurns: counts.filter((n) => n > 1).length,
    questions: counts.reduce((a, b) => a + b, 0),
    turns: transcript.length,
    reachedConfirmation: assistant.length > 0 && asksForConfirmation(assistant[assistant.length - 1].text),
  };
}

export interface JudgeScores {
  scores: Record<string, number>;
  total: number;
  notes: string;
}

/** The judge's answer: the JSON object in its last message, scores clamped to 0–2. */
export function parseJudge(text: string): JudgeScores | null {
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return null;
  try {
    const raw = JSON.parse(m[0]) as { scores?: Record<string, unknown>; notes?: unknown };
    const scores: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw.scores ?? {})) if (typeof v === "number") scores[k] = Math.max(0, Math.min(2, Math.round(v)));
    if (Object.keys(scores).length === 0) return null;
    return { scores, total: Object.values(scores).reduce((a, b) => a + b, 0), notes: typeof raw.notes === "string" ? raw.notes : "" };
  } catch {
    return null;
  }
}

const transcriptText = (t: Turn[]) => t.map((x) => `### ${x.who === "assistant" ? "被评估的对话" : "需求方（扮演）"}\n\n${x.text}`).join("\n\n");

function personaPrompt(s: Scenario): string {
  return [
    "你在扮演一位需求方，和一个帮你整理需求的 AI 对话。下面是你的角色和你知道的事实。",
    "",
    s.persona,
    "",
    "规则：",
    "- 只用你作为这个角色会说的话回复，不要解释你在扮演，不要加任何前缀。",
    "- 只回答对方问到的；隐藏事实只在被问到相关问题时才说。",
    '- 剧本里没有写的，回答"你定"。',
    '- 对方请你确认需求说明或摘要时，回复"确认"（如果内容与你知道的事实明显矛盾，指出矛盾）。',
    "",
    "等对方先开口。你收到的每条消息都是对方说的话，直接回复。",
  ].join("\n");
}

function judgePrompt(s: Scenario, transcript: Turn[], files: Record<string, string | null>, checks: ProgramChecks, rubric: string): string {
  return [
    "你是对话评估的评分者。按下面的评分规则给这次对话打分。只看对话记录和文件，不要修改任何文件。",
    "",
    "# 评分规则",
    rubric,
    "",
    `# 剧本：${s.title}`,
    `## 扮演说明（含隐藏事实和陷阱）\n${s.persona}`,
    `## 必须覆盖\n${s.mustCover.map((x) => `- ${x}`).join("\n")}`,
    "",
    "# 程序检查的结果（供参考）",
    JSON.stringify(checks),
    "",
    "# 对话记录",
    transcriptText(transcript),
    "",
    ...Object.entries(files).map(([name, text]) => `# ${name}\n\n${text ?? "（没有这个文件）"}`),
    "",
    '最后只输出一个 JSON 对象：{"scores": {"1": 0-2, …, "9": 0-2}, "notes": "每项扣分的理由，一两句"}',
  ].join("\n");
}

async function lastReply(agent: StepAgent, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const outcome = await agent.wait(Math.min(60_000, Math.max(1000, deadline - Date.now())));
    if (outcome.status === "idle") return (outcome.lastMessage ?? "").trim();
    if (outcome.status === "error") throw new Error(outcome.error ?? "agent 出错");
    if (outcome.status === "permission") throw new Error("agent 在等待权限批准：评估用的 agent 请用不需要批准的模式");
    if (Date.now() >= deadline) throw new Error("等待回复超时");
  }
}

export interface ConversationResult {
  scenario: string;
  title: string;
  checks: ProgramChecks | null;
  judge: JudgeScores | null;
  repo: string | null;
  error: string | null;
  minutes: number;
}

export function prepareConversationRepo(s: Scenario, base: string): string {
  const repo = path.join(base, s.name);
  fs.cpSync(path.join(EVALS_DIR, "fixtures", s.fixture), repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=laoshi-eval", "-c", "user.email=eval@laoshi.local", ...args], { cwd: repo, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  return repo;
}

export async function runConversation(
  runtime: AgentRuntime,
  config: PipelineConfig,
  s: Scenario,
  options: { base: string; maxTurns: number; judge: boolean; replyTimeoutMs?: number; invoke?: (opening: string) => string },
): Promise<{ result: ConversationResult; transcript: Turn[] }> {
  const started = Date.now();
  const transcript: Turn[] = [];
  const result: ConversationResult = { scenario: s.name, title: s.title, checks: null, judge: null, repo: null, error: null, minutes: 0 };
  const agents: StepAgent[] = [];
  const timeout = options.replyTimeoutMs ?? 15 * 60_000;
  try {
    const repo = prepareConversationRepo(s, options.base);
    result.repo = repo;
    const labels = { "laoshi-eval": s.name };
    const opening = (options.invoke ?? ((o) => `/laoshi ${o}`))(s.opening);
    transcript.push({ who: "requester", text: s.opening });
    const assistant = await runtime.startAgent({ role: "builder", title: `对话评估 · ${s.name}`, prompt: opening, cwd: repo, labels, parentAgentId: null, profile: config.agents.builder });
    agents.push(assistant);
    const requester = await runtime.startAgent({ role: "reviewer", title: `对话评估 · 扮演需求方 · ${s.name}`, prompt: personaPrompt(s), cwd: options.base, labels, parentAgentId: null, profile: config.agents.reviewer });
    agents.push(requester);
    await lastReply(requester, timeout);
    for (let turn = 0; turn < options.maxTurns; turn++) {
      const said = await lastReply(assistant, timeout);
      transcript.push({ who: "assistant", text: said });
      if (asksForConfirmation(said) || !said) break;
      await requester.followUp(said);
      const answer = await lastReply(requester, timeout);
      transcript.push({ who: "requester", text: answer });
      await assistant.followUp(answer);
    }
    const checks = programChecks(repo, s, transcript);
    result.checks = checks;
    if (options.judge) {
      const read = (f: string) => (checks.featureDir && fs.existsSync(path.join(repo, checks.featureDir, f)) ? fs.readFileSync(path.join(repo, checks.featureDir, f), "utf8") : null);
      const rubric = fs.readFileSync(path.join(EVALS_DIR, "conversation", "rubric.md"), "utf8");
      const judge = await runtime.startAgent({
        role: "reviewer",
        title: `对话评估 · 评分 · ${s.name}`,
        prompt: judgePrompt(s, transcript, { "alignment.md": read("alignment.md"), "spec.md": read("spec.md") }, checks, rubric),
        cwd: options.base,
        labels,
        parentAgentId: null,
        profile: config.agents.reviewer,
      });
      agents.push(judge);
      result.judge = parseJudge(await lastReply(judge, timeout));
      if (!result.judge) result.error = "评分者没有给出可以解析的 JSON";
    }
  } catch (error) {
    result.error = (error as Error).message;
  } finally {
    for (const a of agents) await a.archive().catch(() => undefined);
  }
  result.minutes = Math.round(((Date.now() - started) / 60_000) * 10) / 10;
  return { result, transcript };
}

export function conversationSummary(results: ConversationResult[]): string {
  const lines = [
    `# 对话评估（laoshi ${kitVersion()}，${new Date().toISOString().slice(0, 16).replace("T", " ")}）`,
    "",
    "| 剧本 | 得分 | 走到确认 | 档位 | 一次多问的轮次 | 问题数 | 轮数 | 用时 | 错误 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of results) {
    const c = r.checks;
    lines.push(
      `| ${r.scenario} | ${r.judge ? `${r.judge.total}/18` : "-"} | ${c ? (c.reachedConfirmation ? "是" : "否") : "-"} | ${c?.profile ?? "-"}${c?.profileOk === false ? "（不符）" : ""} | ${c?.multiQuestionTurns ?? "-"} | ${c?.questions ?? "-"} | ${c?.turns ?? "-"} | ${r.minutes} | ${r.error ?? ""} |`,
    );
  }
  const scored = results.filter((r) => r.judge);
  if (scored.length > 0) lines.push("", `平均得分：${(scored.reduce((a, r) => a + r.judge!.total, 0) / scored.length).toFixed(1)}/18（${scored.length} 个剧本）`);
  return lines.join("\n");
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      scenario: { type: "string", multiple: true, default: [] },
      config: { type: "string" },
      out: { type: "string" },
      "max-turns": { type: "string", default: "16" },
      keep: { type: "boolean", default: false },
      "no-judge": { type: "boolean", default: false },
    },
  });
  const scenarios = loadScenarios(values.scenario);
  const configPath = values.config ? path.resolve(values.config) : defaultConfigPath();
  let { config } = loadConfig(configPath);
  const runtime = await (await loadRuntimeFactory())({ config, log: () => undefined });
  config = await resolveProfiles(config, runtime);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-conv-eval-"));
  const out = path.resolve(values.out ?? path.join(resultsBase(), `conversation-${new Date().toISOString().replace(/[:.]/g, "-")}`));
  fs.mkdirSync(out, { recursive: true });
  const results: ConversationResult[] = [];
  for (const s of scenarios) {
    console.log(`运行剧本 ${s.name}（${s.title}）……`);
    const { result, transcript } = await runConversation(runtime, config, s, { base, maxTurns: Number(values["max-turns"]) || 16, judge: !values["no-judge"] });
    results.push(result);
    fs.writeFileSync(path.join(out, `${s.name}.transcript.md`), `${transcriptText(transcript)}\n`);
    console.log(`  ${result.judge ? `得分 ${result.judge.total}/18` : "未评分"}${result.error ? `；错误：${result.error}` : ""}`);
  }
  const summary = conversationSummary(results);
  fs.writeFileSync(path.join(out, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  fs.writeFileSync(path.join(out, "summary.md"), `${summary}\n`);
  console.log(`\n${summary}\n结果：${out}`);
  if (values.keep) console.log(`各剧本的仓库保留在 ${base}`);
  else fs.rmSync(base, { recursive: true, force: true });
  return results.some((r) => r.error) ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  main().then(
    (code) => process.exit(code),
    (error: Error) => {
      console.error(`对话评估出错：${error.message}`);
      process.exit(2);
    },
  );
}
