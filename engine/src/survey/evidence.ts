// The evidence pack of one defect: numbered segments that answers quote from. Secrets and personal
// numbers are masked as far as patterns can, author names are left out; it stays sensitive data.

import { redactText } from "../diagnose.js";
import { git } from "./history.js";
import type { Defect, Requirement } from "./store.js";
import type { FixCommit, Introducing, RepoHistory, Trace } from "./trace.js";

export interface Segment {
  key: string;
  title: string;
  text: string;
}

export function mask(text: string): string {
  return redactText(text)
    .replace(/(?<![0-9A-Za-z])\d{17}[\dXx](?![0-9A-Za-z])/g, "（证件号）")
    .replace(/(?<![0-9A-Za-z])1[3-9]\d{9}(?![0-9A-Za-z])/g, "（手机号）")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "（邮箱）");
}

/** At most `max` lines of at most 400 characters, saying what was left out. */
export function cap(text: string, max: number): string {
  const lines = text.split("\n").map((l) => (l.length > 400 ? `${l.slice(0, 400)}…（此行过长，已截断）` : l));
  return lines.length <= max ? lines.join("\n") : `${lines.slice(0, max).join("\n")}\n（此处省略 ${lines.length - max} 行）`;
}

/** A commit message without the lines that name people. */
const messageOf = (m: string) => m.split("\n").filter((l) => !/^\s*([\w-]+-by|author|reviewer|作者|评审人)\s*[:：]/i.test(l)).join("\n").trim();

function commitText(c: FixCommit | Introducing, h: RepoHistory, files: string[] | null, max: number): string {
  const commit = h.byHash.get(c.hash)!;
  const base = commit.parents[0];
  const flags = ["--no-color", "--no-ext-diff", "--no-textconv", "-w", "-M"];
  // Merges are shown against the branch they went into; a first commit against nothing.
  const range = base ? ["diff", ...flags, base, c.hash] : ["show", ...flags, "--format=", c.hash];
  const changed = (git(h.repo.root, [...range, "--name-only"], { allowFail: true }) ?? "").split("\n").filter(Boolean);
  const diff = (git(h.repo.root, [...range, ...(files ? ["--", ...files] : [])], { allowFail: true }) ?? "")
    .split("\n")
    .filter((l) => !/^(index |similarity index|diff --git|new file mode|deleted file mode)/.test(l))
    .join("\n")
    .trim();
  return [`提交 ${c.hash.slice(0, 10)}，${c.day}${h.repo.name ? `，仓库 ${h.repo.name}` : ""}`, cap(messageOf(commit.message), 20), "", `改动的文件（${changed.length} 个）：`, cap(changed.join("\n"), 15), "", cap(diff, max)].join("\n");
}

export function buildEvidence(defect: Defect, trace: Trace, histories: RepoHistory[], requirements: Requirement[]): Segment[] {
  const at = (repo: string) => histories.find((h) => h.repo.name === repo)!;
  const out: Segment[] = [
    {
      key: "D1",
      title: "缺陷标题与描述",
      text: cap([defect.title, `发现时间：${defect.found}${defect.module ? `；模块：${defect.module}` : ""}${defect.severity ? `；严重程度：${defect.severity}` : ""}`, "", defect.description || "（描述为空）"].join("\n"), 80),
    },
  ];
  if (defect.resolution) out.push({ key: "D2", title: "解决说明", text: cap(defect.resolution, 40) });
  for (const [i, f] of trace.fixes.slice(0, 3).entries()) {
    out.push({ key: `F${i + 1}`, title: f.how === "guess" ? "可能的修复提交（按时间和文字推测）" : "修复提交", text: commitText(f, at(f.repo), null, i === 0 ? 150 : 60) });
  }
  for (const [i, c] of trace.introducing.entries()) {
    const title = c.bulk ? "一次性导入的提交（更早的历史看不到）" : c.how === "nearby" ? "可能的引入提交（修复所在函数的近期修改，把握较小）" : "可能的引入提交";
    out.push({ key: `I${i + 1}`, title, text: commitText(c, at(c.repo), c.files.slice(0, 5), c.bulk ? 30 : i === 0 ? 120 : 50) });
  }
  for (const [i, id] of trace.requirements.entries()) {
    const r = requirements.find((x) => x.id === id);
    if (r) out.push({ key: `R${i + 1}`, title: `需求原文 ${r.id}`, text: cap(r.title && !r.text.includes(r.title) ? `${r.title}\n\n${r.text}` : r.text, 200) });
  }
  return out.map((s) => ({ ...s, text: mask(s.text) }));
}

export function evidenceMarkdown(id: string, segments: Segment[], notes: string[]): string {
  return [`# ${id}`, "", ...segments.flatMap((s) => [`## [${s.key}] ${s.title}`, "", s.text, ""]), ...(notes.length > 0 ? ["## [缺失]", "", ...notes.map((n) => `- ${n}`), ""] : [])].join("\n");
}
