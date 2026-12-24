// The blind trial: how far a model agrees with the person who answered first without seeing it.
// Twenty defects can rule a model out; they cannot prove it accurate (docs/design/system-survey.md §8).

import { type HumanLabel, type Label, latestHuman, modelResult, type Verdict, VERDICTS } from "./labels.js";
import { classify, QUESTION_IDS, type QuestionId, QUESTIONS } from "./questions.js";

export interface Comparison {
  /** Defects both have answered. */
  n: number;
  batch: number;
  sourceAgreed: number;
  /** What always naming the person's most common source would score. */
  baseline: { source: string; agreed: number };
  /** Per question actually put to the model. */
  questions: Array<{ id: QuestionId; asked: number; agreed: number; abstained: number }>;
  abstained: number;
  asked: number;
  interval: [number, number];
  verdicts: Record<Verdict, number>;
  advice: "continue" | "revise" | "manual" | "ambiguous" | "small";
}

/** Wilson score interval, 95%. */
export function wilson(k: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.96;
  const p = k / n;
  const mid = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

export function compareTrial(labels: Label[], batch: string[], evidence: (id: string) => string, prompt?: string): Comparison {
  const pairs = batch.flatMap((id) => {
    const h = latestHuman(labels, id, "blind");
    const m = modelResult(labels, id, evidence(id), prompt);
    return h && m ? [{ id, h, m }] : [];
  });
  // The era is the program's and the person's, not the model's, so both sources use the person's.
  const human = pairs.map(({ h }) => classify(h.answers, h.era).source);
  const sourceAgreed = pairs.filter(({ h, m }, i) => classify(m.answers, h.era).source === human[i]).length;
  const counts = new Map<string, number>();
  for (const s of human) counts.set(s, (counts.get(s) ?? 0) + 1);
  const [source, agreed] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  const questions = QUESTION_IDS.map((id) => {
    const asked = pairs.filter(({ m }) => !m.replies[id].unasked);
    return { id, asked: asked.length, agreed: asked.filter(({ h, m }) => h.answers[id] === m.answers[id]).length, abstained: asked.filter(({ m }) => m.answers[id] === "无法判断").length };
  });
  const verdicts = Object.fromEntries(VERDICTS.map((v) => [v, 0])) as Record<Verdict, number>;
  for (const { id } of pairs) for (const v of Object.values((latestHuman(labels, id, "confirm") as HumanLabel | undefined)?.verdicts ?? {})) verdicts[v] += 1;
  const n = pairs.length;
  const judged = VERDICTS.reduce((s, v) => s + verdicts[v], 0);
  const advice: Comparison["advice"] =
    n < 15 ? "small" : judged >= 4 && verdicts["问题有歧义"] / judged >= 1 / 3 ? "ambiguous" : sourceAgreed / n >= 0.8 && (sourceAgreed - agreed) / n >= 0.15 ? "continue" : sourceAgreed / n >= 0.6 ? "revise" : "manual";
  return { n, batch: batch.length, sourceAgreed, baseline: { source, agreed }, questions, abstained: questions.reduce((s, q) => s + q.abstained, 0), asked: questions.reduce((s, q) => s + q.asked, 0), interval: wilson(sourceAgreed, n), verdicts, advice };
}

const ADVICE: Record<Comparison["advice"], string> = {
  continue: "可以让模型回答其余缺陷：laoshi survey label --model --rest。它的回答仍要经过 laoshi survey confirm",
  revise: "修改问法，再用 --new-batch 换一批没看过的缺陷试；用同一批会高估效果。如果是因为来源太集中、比不出高低，也换一批",
  manual: "这个模型不适合做这件事，改用人工：laoshi survey label --rest",
  ambiguous: "不少分歧是因为问题本身有歧义，先把问题说清楚，人和模型都换一批重答（--new-batch），不要只调模型",
  small: "两边都答过的不到 15 条，看不出结论",
};

const pct = (x: number) => `${Math.round(x * 100)}%`;

export function comparisonText(c: Comparison): string {
  const judged = VERDICTS.filter((v) => c.verdicts[v] > 0);
  return [
    `和你的盲标比较（两边都答过 ${c.n}/${c.batch} 条）：`,
    `  来源一致：${c.sourceAgreed}/${c.n}。真实的一致率大约在 ${pct(c.interval[0])}～${pct(c.interval[1])} 之间（95% 置信区间）`,
    `  如果每条都猜最常见的“${c.baseline.source}”，也能对 ${c.baseline.agreed}/${c.n}`,
    `  模型答“无法判断”（含两遍不一致、引用作废）：${c.abstained}/${c.asked} 题`,
    "  各题一致：",
    ...c.questions.map((q) => `    ${q.asked === 0 ? "没有问到" : `${q.agreed}/${q.asked}`}  ${QUESTIONS.find((x) => x.id === q.id)!.text}`),
    ...(judged.length > 0 ? [`  你对分歧的判断：${judged.map((v) => `${v} ${c.verdicts[v]} 处`).join("，")}`] : []),
    "这个样本只能淘汰明显不行的模型，不能证明它很准。",
    `建议：${ADVICE[c.advice]}。`,
  ].join("\n");
}
