// labels.jsonl: every answer ever given, by people and by models. Only appended to, so a changed
// answer leaves the earlier one visible. No names: "human" is whoever is responsible for the system.

import { createHash } from "node:crypto";
import fs from "node:fs";
import type { Segment } from "./evidence.js";
import { type Answer, type Answers, classify, type Classified, QUESTION_IDS, type QuestionId } from "./questions.js";
import { files } from "./store.js";
import { type Era, reliability, type Trace } from "./trace.js";

export interface Cite {
  segment: string;
  quote: string;
}

export interface Reply {
  answer: Answer;
  cite?: Cite[];
  reason?: string;
  /** The model's answer did not hold up (no quote, or a quote that is not there), so it counts as 无法判断. */
  void?: string;
  /** Not asked: the evidence for it is missing. */
  unasked?: string;
}

export const VERDICTS = ["模型错了", "我改主意了", "问题有歧义"] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface HumanLabel {
  who: "human";
  id: string;
  at: string;
  /** blind: without seeing a model's answers; confirm: with them. */
  stage: "blind" | "confirm";
  answers: Answers;
  era: Era;
  exposedBy: string | null;
  catchAt: string | null;
  note: string;
  verdicts?: Partial<Record<QuestionId, Verdict>>;
}

export interface ModelLabel {
  who: "model";
  id: string;
  at: string;
  pass: 1 | 2;
  replies: Record<QuestionId, Reply>;
  /** Hash of the questions and instructions used. */
  prompt: string;
  /** Hash of the evidence shown; an answer to other evidence is not used. */
  evidence: string;
  /** The platform's settings used, in words. */
  model: string;
  seconds: number;
}

export type Label = HumanLabel | ModelLabel;

export const hashOf = (value: unknown): string => createHash("sha1").update(JSON.stringify(value)).digest("hex").slice(0, 12);
export const evidenceHash = (segments: Segment[]): string => hashOf(segments);

export function readLabels(dir: string): Label[] {
  const file = files(dir).labels;
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return line.trim() ? [JSON.parse(line) as Label] : [];
      } catch {
        // A line cut off by a crash; the defect is simply asked again.
        return [];
      }
    });
}

export function appendLabel(dir: string, label: Label): void {
  const file = files(dir).labels;
  // After a cut-off line the next one must still start on its own line.
  const cut = fs.existsSync(file) && fs.statSync(file).size > 0 && !fs.readFileSync(file, "utf8").endsWith("\n");
  fs.appendFileSync(file, `${cut ? "\n" : ""}${JSON.stringify(label)}\n`, { mode: 0o600 });
}

export const latestHuman = (labels: Label[], id: string, stage?: HumanLabel["stage"]): HumanLabel | undefined => labels.filter((l): l is HumanLabel => l.who === "human" && l.id === id && (!stage || l.stage === stage)).at(-1);

export interface ModelResult {
  answers: Answers;
  /** Questions the two passes answered differently. */
  split: QuestionId[];
  /** Questions with an answer that did not hold up. */
  voided: QuestionId[];
  replies: Record<QuestionId, Reply>;
}

/** The two passes of a model over this evidence as one; undefined until both are there. */
export function modelResult(labels: Label[], id: string, evidence: string, prompt?: string): ModelResult | undefined {
  const mine = labels.filter((l): l is ModelLabel => l.who === "model" && l.id === id && l.evidence === evidence && (!prompt || l.prompt === prompt));
  const last = mine.at(-1);
  if (!last) return undefined;
  const pass = (n: 1 | 2) => mine.filter((l) => l.pass === n && l.prompt === last.prompt).at(-1);
  const [a, b] = [pass(1), pass(2)];
  if (!a || !b) return undefined;
  const split = QUESTION_IDS.filter((q) => a.replies[q].answer !== b.replies[q].answer);
  const answers = Object.fromEntries(QUESTION_IDS.map((q) => [q, split.includes(q) ? "无法判断" : a.replies[q].answer])) as Answers;
  return { answers, split, voided: QUESTION_IDS.filter((q) => a.replies[q].void || b.replies[q].void), replies: a.replies };
}

/** What counts for a defect now: a person's last word, else the model's two passes. */
export interface Outcome extends Classified {
  by: "human" | "model";
  answers: Answers;
  era: Era;
  exposedBy: string | null;
  catchAt: string | null;
}

export function outcomeOf(labels: Label[], trace: Trace, evidence: string): Outcome | undefined {
  const human = latestHuman(labels, trace.id);
  if (human) return { by: "human", answers: human.answers, era: human.era, exposedBy: human.exposedBy, catchAt: human.catchAt, ...classify(human.answers, human.era) };
  const model = modelResult(labels, trace.id, evidence);
  if (!model) return undefined;
  return { by: "model", answers: model.answers, era: trace.era, exposedBy: null, catchAt: null, ...classify(model.answers, trace.era) };
}

const order = (id: string, seed: string) => createHash("sha1").update(`${seed}\n${id}`).digest("hex");

/** `n` of the ids, spread over how well they were traced; random, but the same again for the same seed. */
export function drawTrial(traces: Trace[], n: number, seed: string): string[] {
  const strata = new Map<string, string[]>();
  for (const t of traces) strata.set(reliability(t), [...(strata.get(reliability(t)) ?? []), t.id]);
  const total = traces.length;
  const want = Math.min(n, total);
  const quota = [...strata.entries()].map(([key, ids]) => ({ key, ids: ids.sort((a, b) => order(a, seed).localeCompare(order(b, seed))), take: Math.floor((want * ids.length) / total), rest: ((want * ids.length) / total) % 1 }));
  for (const q of [...quota].sort((a, b) => b.rest - a.rest)) if (quota.reduce((s, x) => s + x.take, 0) < want) q.take += 1;
  return quota.flatMap((q) => q.ids.slice(0, q.take)).sort((a, b) => order(a, seed).localeCompare(order(b, seed)));
}

export interface QueueItem {
  id: string;
  why: string;
}

/** Model answers a person should look at, most doubtful first, then a random part of the rest. */
export function confirmQueue(labels: Label[], traces: Trace[], evidence: (id: string) => string): QueueItem[] {
  const queue: Array<QueueItem & { rank: number }> = [];
  const rest: string[] = [];
  for (const t of traces) {
    const model = modelResult(labels, t.id, evidence(t.id));
    if (!model) continue;
    const human = latestHuman(labels, t.id);
    if (human?.stage === "blind") {
      const differ = QUESTION_IDS.filter((q) => !model.replies[q].unasked && human.answers[q] !== model.answers[q]);
      if (differ.length > 0) queue.push({ id: t.id, why: "与你盲标的答案不同", rank: 0 });
      continue;
    }
    const c = classify(model.answers, t.era);
    if (model.split.length > 0) queue.push({ id: t.id, why: "两遍回答不一致", rank: 1 });
    else if (model.voided.length > 0) queue.push({ id: t.id, why: "引用在材料中找不到", rank: 1 });
    else if (c.source === "无法判断" || c.pending) queue.push({ id: t.id, why: c.source === "无法判断" ? "无法判断" : "靠前的问题无法判断，来源待确认", rank: 2 });
    else if (t.era !== "近期变更") queue.push({ id: t.id, why: t.era === "历史遗留" ? "初判为历史遗留" : "引入时期无法判断", rank: 2 });
    else if (reliability(t) !== "事实") queue.push({ id: t.id, why: "提交是推测的", rank: 3 });
    else rest.push(t.id);
  }
  const sample = rest.sort((a, b) => order(a, "confirm").localeCompare(order(b, "confirm"))).slice(0, Math.max(5, Math.ceil(rest.length * 0.1)));
  return [...queue.sort((a, b) => a.rank - b.rank), ...sample.map((id) => ({ id, why: "随机抽查" }))].map(({ id, why }) => ({ id, why }));
}
