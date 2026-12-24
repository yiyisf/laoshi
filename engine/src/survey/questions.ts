// The six questions about a defect, and the source (来源) the program computes from the answers.
// People and models only answer; neither picks a source, so changing the order here re-classifies
// everything without asking again (docs/design/system-survey.md §7).

import type { Segment } from "./evidence.js";
import type { Era } from "./trace.js";

export type QuestionId = "Q0" | "Q1" | "Q2" | "Q3" | "Q4" | "Q5";
export type Answer = "是" | "否" | "无法判断";
export const ANSWERS: Answer[] = ["是", "否", "无法判断"];

export interface Question {
  id: QuestionId;
  text: string;
  hint: string;
}

export const QUESTIONS: Question[] = [
  { id: "Q0", text: "这是本系统的代码、配置或发布造成的吗？", hint: "咨询、误操作、外部系统的问题选“否”。" },
  { id: "Q1", text: "是由配置、部署或环境差异造成，而不是代码逻辑吗？", hint: "例如参数配错、漏执行脚本、测试环境与生产不同。" },
  { id: "Q2", text: "坏掉的功能，不在引入改动原本要改的范围内吗？", hint: "例如改了订单列表，售后页却看不到订单，选“是”。" },
  { id: "Q3", text: "只在特定的数据、并发、权限或时间条件下才出现吗？", hint: "例如同时下单、历史数据、某类账号、跨天。" },
  { id: "Q4", text: "当时的需求没有写明这种情形应该怎样吗？", hint: "需求里找不到相应说明选“是”。" },
  { id: "Q5", text: "需求写明了，但实现与它不符吗？", hint: "需求写了一种做法，代码做成了另一种，选“是”。" },
];
export const QUESTION_IDS = QUESTIONS.map((q) => q.id);

export type Answers = Record<QuestionId, Answer>;

export const SOURCES = ["需求遗漏", "影响旧功能", "特殊条件", "实现错误", "环境或发布", "历史逻辑缺陷", "无法判断", "非本系统缺陷"] as const;
export type Source = (typeof SOURCES)[number];

export const ERAS: Era[] = ["近期变更", "历史遗留", "无法判断"];
export const EXPOSURES = ["新变更触发", "数据或用量变化", "新的使用方式", "一直存在、现在才发现", "不清楚"] as const;
export const CATCH_AT = ["说清", "看影响", "开发与证明", "上线与观察", "梳理现有规则"] as const;

/** Where a defect of this source is first caught, unless a person says otherwise. */
export const DEFAULT_CATCH: Record<Source, string> = {
  需求遗漏: "说清",
  影响旧功能: "看影响",
  特殊条件: "开发与证明",
  实现错误: "开发与证明",
  环境或发布: "上线与观察",
  历史逻辑缺陷: "梳理现有规则",
  无法判断: "",
  非本系统缺陷: "",
};

const ORDER: Array<[QuestionId, Source, string]> = [
  ["Q1", "环境或发布", "环境或发布"],
  ["Q2", "影响旧功能", "影响旧功能"],
  ["Q3", "特殊条件", "特殊条件"],
  ["Q4", "需求遗漏", "需求未写明"],
  ["Q5", "实现错误", "与需求不符"],
];

export interface Classified {
  source: Source;
  /** The other questions answered 是, as short words. */
  also: string[];
  /** A question before the deciding one could not be answered, so the source may be another one. */
  pending: boolean;
}

export function classify(answers: Answers, era: Era): Classified {
  if (answers.Q0 === "否") return { source: "非本系统缺陷", also: [], pending: false };
  const at = ORDER.findIndex(([q]) => answers[q] === "是");
  const before = at < 0 ? ORDER : ORDER.slice(0, at);
  const pending = answers.Q0 === "无法判断" || before.some(([q]) => answers[q] === "无法判断");
  if (at >= 0) return { source: ORDER[at][1], also: ORDER.slice(at + 1).filter(([q]) => answers[q] === "是").map((x) => x[2]), pending };
  return { source: era === "历史遗留" ? "历史逻辑缺陷" : "无法判断", also: [], pending };
}

/** Questions the evidence cannot answer, with the reason; they are never put to a model. */
export function unanswerable(segments: Segment[]): Partial<Record<QuestionId, string>> {
  const has = (prefix: string) => segments.some((s) => s.key.startsWith(prefix));
  return {
    ...(has("I") ? {} : { Q2: "没有找到引入提交" }),
    ...(has("R") ? {} : { Q4: "没有需求原文", Q5: "没有需求原文" }),
  };
}

export const isAnswer = (v: unknown): v is Answer => ANSWERS.includes(v as Answer);
