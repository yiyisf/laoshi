// laoshi survey report: defects.tsv (conclusions only), report.md, and summary-share.md, which has
// numbers and no names of modules, defects or systems.

import { evidenceHash, type Label, latestHuman, modelResult, type Outcome, outcomeOf } from "./labels.js";
import { DEFAULT_CATCH, QUESTION_IDS, SOURCES } from "./questions.js";
import type { Segment } from "./evidence.js";
import type { Defect, Survey } from "./store.js";
import { reliability, type Trace } from "./trace.js";

export interface Row {
  defect: Defect;
  trace: Trace;
  outcome: Outcome | undefined;
}

export function rowsOf(defects: Defect[], traces: Trace[], labels: Label[], evidence: (id: string) => Segment[]): Row[] {
  return defects.flatMap((defect) => {
    const trace = traces.find((t) => t.id === defect.id);
    return trace ? [{ defect, trace, outcome: outcomeOf(labels, trace, evidenceHash(evidence(defect.id))) }] : [];
  });
}

/** The first step that could have caught it. */
export const catchOf = (o: Outcome): string => o.catchAt ?? DEFAULT_CATCH[o.source];

export const COLUMNS = ["id", "found", "module", "source", "also", "era", "exposed_by", "catch_at", "fix", "introduced", "trust"];

export function defectsTable(rows: Row[]): string {
  const cell = (v: string) => v.replace(/[\t\r\n]+/g, " ").trim();
  return `${[
    COLUMNS,
    ...rows
      .filter((r) => r.outcome)
      .map(({ defect, trace, outcome }) => {
        const o = outcome!;
        const ours = o.source !== "非本系统缺陷";
        return [defect.id, defect.found.slice(0, 7), defect.module ?? "", o.source, o.also.join("；"), ours ? o.era : "", o.exposedBy ?? "", catchOf(o), trace.fixes.map((f) => f.hash.slice(0, 10)).join(" "), trace.introducing[0]?.hash.slice(0, 10) ?? "", o.by === "human" ? "已确认" : "推断"];
      }),
  ]
    .map((r) => r.map(cell).join("\t"))
    .join("\n")}\n`;
}

const count = <T,>(items: T[], keyOf: (x: T) => string) => {
  const m = new Map<string, number>();
  for (const x of items) m.set(keyOf(x), (m.get(keyOf(x)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const table = (header: string[], rows: string[][]) => (rows.length === 0 ? ["（没有）"] : [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)]);

/** Whether a defect belongs to a recent change: written by one, or old code that a new change set off. */
const recent = (o: Outcome) => o.era === "近期变更" || (o.era === "历史遗留" && o.exposedBy === "新变更触发");

export const NOTE = "只有缺陷数，没有同期的变更总数，所以这些数字不是“缺陷率”，不能用来比较好坏。";

interface Parts {
  done: Row[];
  ours: Row[];
  known: Row[];
}
function parts(rows: Row[]): Parts {
  const done = rows.filter((r) => r.outcome);
  const ours = done.filter((r) => r.outcome!.source !== "非本系统缺陷");
  return { done, ours, known: ours.filter((r) => r.outcome!.source !== "无法判断") };
}

function sources(ours: Row[]): string[] {
  const groups: Array<[string, Row[]]> = [
    ["近期变更", ours.filter((r) => recent(r.outcome!))],
    ["历史遗留", ours.filter((r) => r.outcome!.era === "历史遗留" && !recent(r.outcome!))],
    ["引入时期不明", ours.filter((r) => r.outcome!.era === "无法判断")],
  ];
  const n = (rows: Row[], s: string) => rows.filter((r) => r.outcome!.source === s).length;
  const used = SOURCES.filter((s) => n(ours, s) > 0).sort((a, b) => n(ours, b) - n(ours, a));
  return table(["来源", ...groups.map(([g]) => g), "合计"], [...used.map((s) => [s, ...groups.map(([, rows]) => String(n(rows, s))), `${n(ours, s)}/${ours.length}`]), ["合计", ...groups.map(([, rows]) => String(rows.length)), String(ours.length)]]);
}

function whyUnknown(ours: Row[]): string[][] {
  const unknown = ours.filter((r) => r.outcome!.source === "无法判断");
  const reason = (r: Row) => (r.trace.fixes.length === 0 ? "没有找到修复提交" : r.trace.requirements.length === 0 ? "没有需求原文" : r.trace.introducing.length === 0 ? "没有找到引入提交" : "材料齐全，仍无法判断");
  return count(unknown, reason).map(([k, n]) => [k, `${n}/${unknown.length}`]);
}

const quality = (rows: Row[], labels: Label[], evidence: (id: string) => Segment[]): string[][] => {
  const { done, ours } = parts(rows);
  const total = rows.length;
  const models = done.flatMap((r) => {
    const m = modelResult(labels, r.defect.id, evidenceHash(evidence(r.defect.id)));
    return m ? [{ id: r.defect.id, m }] : [];
  });
  const reviewed = models.flatMap(({ id, m }) => {
    const h = latestHuman(labels, id);
    return h ? [{ h, m }] : [];
  });
  const changed = reviewed.filter(({ h, m }) => QUESTION_IDS.some((q) => h.answers[q] !== m.answers[q])).length;
  return [
    ["已有结论", `${done.length}/${total}`],
    ["其中由人确认", `${done.filter((r) => r.outcome!.by === "human").length}/${done.length}`],
    ["来源无法判断", `${ours.filter((r) => r.outcome!.source === "无法判断").length}/${ours.length}`],
    ["靠前的问题无法判断，来源可能是另一种", `${ours.filter((r) => r.outcome!.pending && r.outcome!.source !== "无法判断").length}/${ours.length}`],
    ["没有找到修复提交", `${rows.filter((r) => r.trace.fixes.length === 0).length}/${total}`],
    ["修复或引入提交把握较小", `${rows.filter((r) => reliability(r.trace) === "较弱").length}/${total}`],
    ["没有需求原文", `${rows.filter((r) => r.trace.requirements.length === 0).length}/${total}`],
    ...(models.length > 0
      ? [
          ["模型两遍答案完全一致", `${models.filter((x) => x.m.split.length === 0).length}/${models.length}`],
          ["人看过的模型答案中，有改动的", `${changed}/${reviewed.length}`],
        ]
      : []),
  ];
};

const legacyNote = "历史遗留是系统的存量问题，单独列出；老代码被新变更触发的，计入近期变更。";

export function reportMarkdown(survey: Survey, rows: Row[], labels: Label[], evidence: (id: string) => Segment[], today: string): string {
  const { done, ours, known } = parts(rows);
  const s = survey.sample;
  const legacy = ours.filter((r) => r.outcome!.era === "历史遗留");
  const unwritten = ours.filter((r) => r.outcome!.answers.Q4 === "是");
  return [
    "# 系统盘点：缺陷从哪里来",
    "",
    `${today}，${survey.repos.map((r) => r.name).join("、")}。含有系统信息，只留在本机。`,
    "",
    "## 样本",
    "",
    ...(s ? [`- ${s.file} 共 ${s.rows} 行；范围：${s.scope}，${s.eligible} 条，取最近的 ${s.selected} 条（${s.from} 至 ${s.to}）`] : []),
    `- 已有结论 ${done.length} 条，其中 ${done.length - ours.length} 条不是本系统的缺陷，不计入下面的来源`,
    `- ${NOTE}`,
    "",
    "## 来源",
    "",
    ...sources(ours),
    "",
    legacyNote,
    ...(unwritten.length > 0 ? ["", `另外，需求没有写明的共 ${unwritten.length}/${ours.length} 条（包括主要来源是其他几类的）。`] : []),
    "",
    "## 最早在哪一步可以拦住",
    "",
    ...table(["步骤", "缺陷"], count(known, (r) => catchOf(r.outcome!) || "没有填写").map(([k, n]) => [k, `${n}/${known.length}`])),
    "",
    "## 各模块",
    "",
    ...table(["模块", "缺陷", "来源"], count(ours, (r) => r.defect.module ?? "（没有填写）").map(([m, n]) => [m, `${n}/${ours.length}`, count(ours.filter((r) => (r.defect.module ?? "（没有填写）") === m), (r) => r.outcome!.source).map(([k, x]) => `${k} ${x}`).join("、")])),
    ...(legacy.length > 0 ? ["", "## 历史遗留为什么现在才出现", "", ...table(["原因", "缺陷"], count(legacy, (r) => r.outcome!.exposedBy ?? "没有填写").map(([k, n]) => [k, `${n}/${legacy.length}`]))] : []),
    "",
    "## 为什么无法判断",
    "",
    ...table(["原因", "缺陷"], whyUnknown(ours)),
    "",
    "## 资料与可信度",
    "",
    ...table(["项目", "数量"], quality(rows, labels, evidence)),
    "",
  ].join("\n");
}

/** Numbers only, for passing on by hand where the company allows it. */
export function shareMarkdown(rows: Row[], labels: Label[], evidence: (id: string) => Segment[]): string {
  const { ours, known } = parts(rows);
  return [
    "# 缺陷来源汇总（只含数字）",
    "",
    "不含系统名、模块名、缺陷编号和原文。工具不会发送它；能否转述，按公司规定。",
    "",
    `样本 ${rows.length} 条，属于本系统的 ${ours.length} 条。${NOTE}`,
    "",
    ...sources(ours),
    "",
    legacyNote,
    "",
    ...table(["最早可拦截的步骤", "缺陷"], count(known, (r) => catchOf(r.outcome!) || "没有填写").map(([k, n]) => [k, `${n}/${known.length}`])),
    "",
    ...table(["资料与可信度", "数量"], quality(rows, labels, evidence)),
    "",
  ].join("\n");
}
