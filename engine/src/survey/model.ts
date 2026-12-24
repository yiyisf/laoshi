// laoshi survey label --model: a model answers the same six questions as a person, twice, each time
// in a new conversation and the second time in another order. It gets the evidence in its prompt and
// an empty directory of its own: neither the repository nor the survey data (which holds a person's
// blind answers) is named to it.
//
// A platform that fails (timeout, lost connection) leaves no answer behind, so the pass is simply
// run again; only what the model itself could not answer is recorded as 无法判断.

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type AgentProfile, loadConfig } from "../config.js";
import { defaultConfigPath, localPromptsDir, PRINCIPLES_INDEX, PROMPTS_DIR } from "../locations.js";
import { readToolPrompt } from "../prompts.js";
import type { AgentRuntime, StepAgent } from "../runtime.js";
import { describeProfile, loadRuntimeFactory, resolveProfiles, wordsFor } from "../runtime-loader.js";
import { locateQuote } from "./cite.js";
import type { Segment } from "./evidence.js";
import { appendLabel, type Cite, evidenceHash, hashOf, type ModelLabel, readLabels, type Reply } from "./labels.js";
import { isAnswer, QUESTION_IDS, type QuestionId, unanswerable } from "./questions.js";

const RETRIES = 2;
const QUESTION_TIMEOUT_MS = 5 * 60_000;
/** Failures in a row after which the rest would fail as well. */
const GIVE_UP_AFTER = 3;

export interface LabelPrompt {
  intro: string;
  questions: Record<QuestionId, string>;
  retry: string;
  version: string;
}

/** engine/prompts/survey/label.md, or the machine's own version of it (prompts.local/survey/label.md). */
export function labelPrompt(): LabelPrompt {
  const text = readToolPrompt({ promptsDir: PROMPTS_DIR, localPromptsDir: localPromptsDir(), principlesFile: PRINCIPLES_INDEX, repo: "", words: wordsFor() }, "survey/label.md");
  const sections = new Map(
    text
      .split(/^## /m)
      .slice(1)
      .map((s) => [s.slice(0, s.indexOf("\n")).trim(), s.slice(s.indexOf("\n")).trim()]),
  );
  const need = (name: string) => {
    const s = sections.get(name);
    if (!s) throw new Error(`问法文件 survey/label.md 中缺少“## ${name}”一节`);
    return s;
  };
  return { intro: need("说明"), questions: Object.fromEntries(QUESTION_IDS.map((q) => [q, need(q)])) as Record<QuestionId, string>, retry: need("格式不对"), version: hashOf(text) };
}

/** A model's answer checked by the program: the reply, or what is wrong with its form. */
export function checkReply(raw: string, segments: Segment[]): { reply: Reply } | { problem: string } {
  const body = /\{[\s\S]*\}/.exec(raw)?.[0];
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(body ?? "") as Record<string, unknown>;
  } catch {
    return { problem: "不是一个完整的 JSON 对象" };
  }
  if (!isAnswer(value.answer)) return { problem: 'answer 只能是"是""否"或"无法判断"' };
  const reason = typeof value.reason === "string" ? value.reason.trim().slice(0, 500) : "";
  const cite = (Array.isArray(value.cite) ? value.cite : [])
    .filter((c): c is Cite => typeof c?.segment === "string" && typeof c?.quote === "string")
    .map((c) => ({ segment: c.segment.replace(/[[\]\s]/g, ""), quote: c.quote }));
  const reply: Reply = { answer: value.answer, ...(cite.length > 0 ? { cite } : {}), ...(reason ? { reason } : {}) };
  if (value.answer === "无法判断") return { reply };
  const missing = cite.length === 0 ? "没有引用材料" : cite.some((c) => !locateQuote(segments.find((s) => s.key === c.segment)?.text ?? "", c.quote)) ? "引用在材料中找不到" : null;
  return { reply: missing ? { ...reply, answer: "无法判断", void: missing } : reply };
}

/** The order of the questions: as they are, or shuffled the same way every time for a defect. */
export function questionOrder(id: string, pass: 1 | 2): QuestionId[] {
  if (pass === 1) return QUESTION_IDS;
  const key = (q: string) => createHash("sha1").update(`${id}\n${q}`).digest("hex");
  const shuffled = [...QUESTION_IDS].sort((a, b) => key(a).localeCompare(key(b)));
  return shuffled.join() === QUESTION_IDS.join() ? shuffled.reverse() : shuffled;
}

const materials = (segments: Segment[]) => segments.map((s) => `<material id="${s.key}" title="${s.title}">\n${s.text}\n</material>`).join("\n\n");

/** One conversation about one defect. Throws when the platform fails. */
export async function askDefect(runtime: AgentRuntime, profile: AgentProfile | undefined, prompt: LabelPrompt, id: string, segments: Segment[], pass: 1 | 2, timeoutMs = QUESTION_TIMEOUT_MS): Promise<Record<QuestionId, Reply>> {
  const skip = unanswerable(segments);
  const replies: Partial<Record<QuestionId, Reply>> = {};
  for (const q of QUESTION_IDS) if (skip[q]) replies[q] = { answer: "无法判断", unasked: skip[q] };
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-survey-")));
  let agent: StepAgent | undefined;
  const turn = async (text: string): Promise<string> => {
    if (agent) await agent.followUp(text);
    else agent = await runtime.startAgent({ role: "reviewer", title: `系统盘点 ${id}（第 ${pass} 遍）`, prompt: text, cwd, labels: { "laoshi-survey": String(pass) }, parentAgentId: null, profile });
    const outcome = await agent.wait(timeoutMs);
    if (outcome.status === "timeout") throw new Error(`${Math.round(timeoutMs / 60_000)} 分钟内没有回答`);
    if (outcome.status === "permission") throw new Error(`模型在等待授权：${outcome.pendingPermissions[0]?.title ?? "未知操作"}`);
    if (outcome.status === "error") throw new Error(outcome.error ?? "平台报告出错");
    return outcome.lastMessage ?? "";
  };
  try {
    for (const q of questionOrder(id, pass)) {
      if (replies[q]) continue;
      const file = path.join(cwd, `${q}.json`);
      const ask = `# 问题\n\n${prompt.questions[q]}\n\n把回答写到：${file}`;
      let message = await turn(agent ? ask : `${prompt.intro}\n\n# 材料\n\n${materials(segments)}\n\n${ask}`);
      for (let n = 0; ; n++) {
        // Some models answer in the conversation instead of the file.
        const checked = checkReply(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : message, segments);
        if ("reply" in checked) {
          replies[q] = checked.reply;
          break;
        }
        if (n === RETRIES) {
          replies[q] = { answer: "无法判断", void: `没有按格式回答：${checked.problem}` };
          break;
        }
        fs.rmSync(file, { force: true });
        message = await turn(`${prompt.retry.replace("{{problem}}", checked.problem)}\n\n文件：${file}`);
      }
    }
  } finally {
    await agent?.archive().catch(() => undefined);
    try {
      fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Windows keeps a directory while a process still works in it; only the answers are in there.
    }
  }
  return replies as Record<QuestionId, Reply>;
}

export interface ModelSession {
  runtime: AgentRuntime;
  profile: AgentProfile;
  /** The configured settings in words, kept with the answers. */
  model: string;
}

export async function openModel(root: string): Promise<ModelSession> {
  let config = loadConfig(defaultConfigPath(), root).config;
  const runtime = await (await loadRuntimeFactory())({ config, log: () => undefined });
  try {
    config = await resolveProfiles(config, runtime);
  } catch (error) {
    await runtime.close().catch(() => undefined);
    throw error;
  }
  return { runtime, profile: config.agents.reviewer, model: describeProfile(config, config.agents.reviewer) };
}

export interface RunResult {
  done: number;
  skipped: number;
  failed: Array<{ id: string; pass: number; message: string }>;
  gaveUp: boolean;
}

/** Both passes over each defect, saving each one as it finishes; passes already there are skipped. */
export async function labelWithModel(dir: string, session: ModelSession, ids: string[], evidence: (id: string) => Segment[], progress: (text: string) => void, timeoutMs?: number): Promise<RunResult> {
  const prompt = labelPrompt();
  const have = new Set(readLabels(dir).flatMap((l) => (l.who === "model" ? [`${l.id}\n${l.pass}\n${l.prompt}\n${l.evidence}`] : [])));
  const result: RunResult = { done: 0, skipped: 0, failed: [], gaveUp: false };
  let inARow = 0;
  for (const [i, id] of ids.entries()) {
    const segments = evidence(id);
    const hash = evidenceHash(segments);
    for (const pass of [1, 2] as const) {
      if (have.has(`${id}\n${pass}\n${prompt.version}\n${hash}`)) {
        result.skipped += 1;
        continue;
      }
      const started = Date.now();
      try {
        const replies = await askDefect(session.runtime, session.profile, prompt, id, segments, pass, timeoutMs);
        const seconds = Math.round((Date.now() - started) / 1000);
        const label: ModelLabel = { who: "model", id, at: new Date().toISOString(), pass, replies, prompt: prompt.version, evidence: hash, model: session.model, seconds };
        appendLabel(dir, label);
        result.done += 1;
        inARow = 0;
        progress(`  ${i + 1}/${ids.length} ${id} 第 ${pass} 遍完成（${seconds} 秒）`);
      } catch (error) {
        const message = (error as Error).message;
        result.failed.push({ id, pass, message });
        progress(`  ${i + 1}/${ids.length} ${id} 第 ${pass} 遍作废，需重跑：${message}`);
        inARow += 1;
        if (inARow >= GIVE_UP_AFTER) return { ...result, gaveUp: true };
      }
    }
  }
  return result;
}

/** A made-up defect, for checking that the model and the platform can do this at all. */
export const SAMPLE: Segment[] = [
  { key: "D1", title: "缺陷标题与描述", text: "取消订单后优惠券没有退回\n\n用户取消订单后，用掉的优惠券仍显示已使用。每次取消都会出现。" },
  { key: "F1", title: "修复提交", text: "提交 0000000001，2026-05-02\n取消订单时退回优惠券\n\n+        coupon.restore(order.couponId());" },
  { key: "I1", title: "可能的引入提交", text: "提交 0000000000，2026-04-01\n订单取消功能\n\n+    public void cancel(long id) {\n+        order.setStatus(CANCELLED);\n+    }" },
  { key: "R1", title: "需求原文", text: "用户取消订单后，状态变为已取消，已使用的优惠券退回用户账户。" },
];
