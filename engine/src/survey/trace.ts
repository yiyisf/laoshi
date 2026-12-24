// laoshi survey trace: defect → fix commit → the commits that may have introduced it → their requirement.
// Everything here is found by the program. How each link was found is kept, because a guess must
// never read like a fact (docs/design/system-survey.md §6).

import path from "node:path";
import { isTest } from "./fit.js";
import { bulkImports, type Commit, git, mentioner, readHistory } from "./history.js";
import type { Defect, Requirement, Survey, SurveyRepo } from "./store.js";

/** given: in the table; number: its number is in the commit message; guess: similar text and time; chosen: a person picked it. */
export type FixSource = "given" | "number" | "guess" | "chosen";

export interface FixCommit {
  repo: string;
  hash: string;
  day: string;
  subject: string;
  how: FixSource;
}

export interface Introducing {
  repo: string;
  hash: string;
  day: string;
  subject: string;
  /** changed: it last wrote lines the fix changed; nearby: it last wrote the function the fix only added to. */
  how: "changed" | "nearby";
  lines: number;
  files: string[];
  /** It brought the code in from elsewhere: what came before is not visible. */
  bulk: boolean;
}

export type Era = "近期变更" | "历史遗留" | "无法判断";

export interface Trace {
  id: string;
  fixes: FixCommit[];
  /** Up to 3 commits to pick from, when nothing names the fix. The first is used until a person picks. */
  candidates: FixCommit[];
  introducing: Introducing[];
  requirements: string[];
  era: Era;
  notes: string[];
}

export type Choices = Record<string, { repo: string; hash: string } | null>;

const MAX_FILES = 20;
const SKIP = /(^|\/)(node_modules|dist|target|build|generated|vendor|docs)\/|\.(md|txt|lock|min\.js|min\.css|map|svg|png|jpg|gif|ico|pdf|xlsx?|docx?)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$|_pb2?\.\w+$|\.pb\.go$/i;
const isCode = (f: string) => !SKIP.test(f) && !isTest(f);
/** Blank, a brace on its own, a comment, an import: whoever wrote it did not cause a defect with it. */
const isTrivial = (line: string) => /^\s*([{}()[\];,]*|\/\/.*|\/?\*.*|#(?!include|\{).*|--.*|<!--.*-->|import\s.*|package\s.*|using\s[\w.]+;)\s*$/.test(line);

interface Hunk {
  file: string;
  /** Old lines changed or deleted that matter, by number. */
  old: number[];
  /** Where nothing that matters was changed, only added: the old line there. */
  after: number | null;
}

/** The hunks of a zero-context diff, by old file; new files have no old side. */
export function parseHunks(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  let file = "";
  let hunk: (Hunk & { line: number; adds: boolean }) | null = null;
  const close = () => {
    if (hunk && file && (hunk.old.length > 0 || hunk.adds)) hunks.push({ file, old: hunk.old, after: hunk.old.length > 0 ? null : hunk.after });
    hunk = null;
  };
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      close();
      file = "";
    } else if (!hunk && line.startsWith("--- ")) file = line.startsWith("--- a/") ? line.slice(6).replace(/\t$/, "") : "";
    else if (line.startsWith("@@ ")) {
      close();
      const m = /^@@ -(\d+)/.exec(line)!;
      hunk = { file, old: [], after: Number(m[1]), line: Number(m[1]), adds: false };
    } else if (hunk && line.startsWith("-")) {
      if (!isTrivial(line.slice(1))) hunk.old.push(hunk.line);
      hunk.line += 1;
    } else if (hunk && line.startsWith("+") && !isTrivial(line.slice(1))) hunk.adds = true;
  }
  close();
  return hunks;
}

const indentOf = (line: string) => /^[ \t]*/.exec(line)![0].replace(/\t/g, "    ").length;
const NOT_FUNCTION = /^\s*(if|else|for|foreach|while|switch|case|catch|try|finally|do|return|throw|synchronized|with|elif|except|new|await|@)\b|^\s*[@.)}\]]|;\s*$/;

/** The function around old line `after`, by indentation; without one, a few lines around it. 1-based, inclusive. */
export function enclosing(lines: string[], after: number): [number, number] {
  const near = [after, after - 1, after + 1].find((n) => (lines[n - 1] ?? "").trim() !== "") ?? after;
  let level = indentOf(lines[near - 1] ?? "");
  // Added right behind an opening line: that line may be the function itself.
  if (/[{:]\s*$/.test(lines[near - 1] ?? "")) level += 1;
  for (let n = near; n >= 1; n--) {
    const line = lines[n - 1];
    if (line.trim() === "" || indentOf(line) >= level) continue;
    level = indentOf(line);
    if (/\(/.test(line) && !NOT_FUNCTION.test(line)) {
      let end = n + 1;
      while (end <= lines.length && (lines[end - 1].trim() === "" || indentOf(lines[end - 1]) > level)) end += 1;
      return [n, Math.min(end, lines.length)];
    }
    if (level === 0) break;
  }
  return [Math.max(1, after - 5), Math.min(lines.length, after + 5)];
}

/** Lines per commit in a range of a file as it was at `base`. */
function blame(root: string, base: string, file: string, ranges: Array<[number, number]>, ignore: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  if (ranges.length === 0) return counts;
  // git recognises moved code only in pieces long enough, so the lines around are blamed too and not counted.
  const length = (git(root, ["show", `${base}:${file}`], { allowFail: true }) ?? "").replace(/\n$/, "").split("\n").length;
  const wide: Array<[number, number]> = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = wide.at(-1);
    if (last && a - 10 <= last[1] + 1) last[1] = Math.max(last[1], Math.min(length, b + 10));
    else wide.push([Math.max(1, a - 10), Math.min(length, b + 10)]);
  }
  const wanted = (n: number) => ranges.some(([a, b]) => n >= a && n <= b);
  const args = ["blame", "-w", "-M", "-C", "--line-porcelain", ...ignore.flatMap((c) => ["--ignore-rev", c]), ...wide.flatMap(([a, b]) => ["-L", `${a},${b}`]), base, "--", file];
  let hash = "";
  let at = 0;
  for (const line of (git(root, args, { allowFail: true }) ?? "").split("\n")) {
    const m = /^([0-9a-f]{40}) \d+ (\d+)/.exec(line);
    if (m) [hash, at] = [m[1], Number(m[2])];
    else if (line.startsWith("\t") && wanted(at) && !isTrivial(line.slice(1))) counts.set(hash, (counts.get(hash) ?? 0) + 1);
  }
  return counts;
}

const toRanges = (ns: number[]): Array<[number, number]> => {
  const out: Array<[number, number]> = [];
  for (const n of ns) {
    const last = out.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out;
};

/** Words of a text for matching: pairs of Chinese characters, and the parts of names (OrderService → order, service). */
export function terms(text: string): Set<string> {
  const out = new Set<string>();
  for (const run of text.match(/\p{Script=Han}+/gu) ?? []) for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  for (const word of text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").match(/[A-Za-z]{3,}/g) ?? []) out.add(word.toLowerCase());
  return out;
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const subjectOf = (c: Commit) => c.message.split("\n")[0].slice(0, 120);

export interface RepoHistory {
  repo: SurveyRepo;
  history: Commit[];
  byHash: Map<string, Commit>;
  bulk: Set<string>;
}

export function loadHistories(survey: Survey): RepoHistory[] {
  return survey.repos.map((repo) => {
    const history = readHistory(repo.root);
    if (history.length === 0) throw new Error(`${repo.root} 读不到提交历史，请先运行 laoshi survey check`);
    const current = (git(repo.root, ["ls-files"]) ?? "").split("\n").length;
    return { repo, history, byHash: new Map(history.map((c) => [c.hash, c])), bulk: bulkImports(history, current) };
  });
}

/** Commits in the time after a defect was found that read like its fix, best first. */
function guessFixes(defect: Defect, histories: RepoHistory[]): FixCommit[] {
  const to = addDays(defect.closed ?? addDays(defect.found, 60), 3);
  const near = histories.flatMap((h) => h.history.filter((c) => c.parents.length === 1 && c.day >= defect.found && c.day <= to && c.files.some(isCode)).map((c) => ({ h, c, terms: terms(`${c.message} ${c.files.map((f) => path.posix.basename(f)).join(" ")}`) })));
  const df = new Map<string, number>();
  for (const n of near) for (const t of n.terms) df.set(t, (df.get(t) ?? 0) + 1);
  const title = terms(`${defect.title} ${defect.module ?? ""}`);
  const body = terms(`${defect.description.slice(0, 1000)} ${defect.resolution ?? ""}`);
  const weight = (t: string) => Math.log(1 + near.length / df.get(t)!);
  return near
    .map((n) => {
      let score = 0;
      let shared = 0;
      for (const t of n.terms) {
        if (title.has(t)) {
          score += 2 * weight(t);
          shared += 1;
        } else if (body.has(t)) score += 0.5 * weight(t);
      }
      if (shared > 0 && /fix|bug|修复|缺陷|修正|解决/i.test(n.c.message)) score *= 1.3;
      return { n, score: shared >= 2 ? score : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.n.c.day.localeCompare(b.n.c.day))
    .slice(0, 3)
    .map(({ n }) => ({ repo: n.h.repo.name, hash: n.c.hash, day: n.c.day, subject: subjectOf(n.c), how: "guess" as const }));
}

function findFixes(defect: Defect, histories: RepoHistory[], choice: Choices[string] | undefined, notes: string[]): { fixes: FixCommit[]; candidates: FixCommit[] } {
  const fix = (h: RepoHistory, c: Commit, how: FixSource): FixCommit => ({ repo: h.repo.name, hash: c.hash, day: c.day, subject: subjectOf(c), how });
  if (choice === null) notes.push("守护人确认：没有找到修复提交");
  if (choice) {
    const h = histories.find((x) => x.repo.name === choice.repo);
    const c = h?.byHash.get(choice.hash);
    if (h && c) return { fixes: [fix(h, c, "chosen")], candidates: guessFixes(defect, histories) };
  }
  const given = defect.commits.flatMap((ref) => {
    const found = histories.flatMap((h) => {
      if (!ref.startsWith("!")) return h.history.filter((c) => c.hash.startsWith(ref)).slice(0, 1).map((c) => fix(h, c, "given"));
      const mr = new RegExp(`(!|\\(#|pull request #)${ref.slice(1)}(?!\\d)`, "i");
      return h.history.filter((c) => mr.test(c.message)).slice(0, 1).map((c) => fix(h, c, "given"));
    });
    if (found.length === 0) notes.push(`表格中的提交 ${ref} 在仓库中找不到`);
    return found;
  });
  if (given.length > 0) return { fixes: given, candidates: [] };
  if (!defect.generated) {
    const named = mentioner(defect.id);
    // A day of slack: the table and the commit may be in different time zones.
    const hits = histories.flatMap((h) => h.history.filter((c) => c.day >= addDays(defect.found, -1) && named(c.message)).map((c) => ({ h, c })));
    const own = hits.filter((x) => x.c.parents.length < 2 && x.c.files.some(isCode));
    const used = own.length > 0 ? own : hits.filter((x) => x.c.parents.length > 1).slice(-1);
    if (used.length > 0) return { fixes: used.map((x) => fix(x.h, x.c, "number")).reverse(), candidates: [] };
  }
  const candidates = guessFixes(defect, histories);
  if (choice === null) return { fixes: [], candidates };
  if (candidates.length > 0) notes.push("修复提交是按时间和文字推测的，需要守护人选定");
  else notes.push("没有找到修复提交");
  return { fixes: candidates.slice(0, 1), candidates };
}

/** The commits that last wrote what a fix changed. */
function introducedBy(fix: FixCommit, h: RepoHistory, defect: Defect, ignore: string[], notes: string[]): Introducing[] {
  const commit = h.byHash.get(fix.hash)!;
  const base = commit.parents[0];
  if (!base) return [];
  const diff = git(h.repo.root, ["diff", "-U0", "-w", "--ignore-blank-lines", "-M", "--no-color", "--no-ext-diff", "--no-textconv", base, fix.hash], { allowFail: true }) ?? "";
  const touched = new Set([...diff.matchAll(/^\+\+\+ b\/(.+?)\t?$/gm)].map((m) => m[1]).filter(isCode));
  if (touched.size > MAX_FILES) {
    notes.push(`修复提交 ${fix.hash.slice(0, 8)} 改了 ${touched.size} 个代码文件，不自动追溯引入提交`);
    return [];
  }
  const hunks = parseHunks(diff).filter((x) => isCode(x.file));
  const collect = (how: Introducing["how"], rangesOf: (file: string) => Array<[number, number]>) => {
    const found = new Map<string, Introducing>();
    for (const file of new Set(hunks.map((x) => x.file))) {
      for (const [hash, lines] of blame(h.repo.root, base, file, rangesOf(file), ignore)) {
        const c = h.byHash.get(hash);
        // What was committed after the defect was found did not cause it.
        if (!c || c.day > defect.found) continue;
        const i = found.get(hash) ?? { repo: h.repo.name, hash, day: c.day, subject: subjectOf(c), how, lines: 0, files: [], bulk: h.bulk.has(hash) };
        i.lines += lines;
        i.files.push(file);
        found.set(hash, i);
      }
    }
    return [...found.values()];
  };
  const changed = collect("changed", (file) => toRanges(hunks.filter((x) => x.file === file).flatMap((x) => x.old)));
  if (changed.length > 0) return changed.sort((a, b) => b.lines - a.lines || b.day.localeCompare(a.day));
  const source = new Map<string, string[]>();
  const nearby = collect("nearby", (file) => {
    if (!source.has(file)) source.set(file, (git(h.repo.root, ["show", `${base}:${file}`], { allowFail: true }) ?? "").split("\n"));
    const lines = source.get(file)!;
    return hunks.filter((x) => x.file === file && x.after !== null).map((x) => enclosing(lines, x.after!));
  });
  if (hunks.length === 0) notes.push(`修复提交 ${fix.hash.slice(0, 8)} 没有改动已有代码（只有新文件、测试、文档或格式）`);
  else if (nearby.length > 0) notes.push("修复只新增了代码：引入提交取自所在函数最近的修改，把握较小；这类缺陷常见于漏了情形");
  return nearby.sort((a, b) => b.day.localeCompare(a.day) || b.lines - a.lines);
}

/** First guess of 引入时期; a person confirms it. Moved code looks newer than it is. */
export function eraOf(introducing: Introducing[], found: string, legacyDays: number): Era {
  const main = introducing[0];
  if (!main) return "无法判断";
  const legacy = (i: Introducing) => i.bulk || daysBetween(i.day, found) > legacyDays;
  // The last change of a function is not what forgot a case; only when all of it is old is that clear.
  if (main.how === "nearby") return introducing.every(legacy) ? "历史遗留" : "无法判断";
  return legacy(main) ? "历史遗留" : "近期变更";
}

export function traceDefect(defect: Defect, survey: Survey, histories: RepoHistory[], requirements: Requirement[], choices: Choices): Trace {
  const notes: string[] = [];
  const { fixes, candidates } = findFixes(defect, histories, choices[defect.id], notes);
  const merged = new Map<string, Introducing>();
  for (const fix of fixes) {
    const h = histories.find((x) => x.repo.name === fix.repo)!;
    const ignore = survey.ignoreCommits.filter((c) => [...h.byHash.keys()].some((x) => x.startsWith(c)));
    for (const i of introducedBy(fix, h, defect, ignore, notes)) {
      // An earlier attempt at the same fix did not introduce the defect.
      if (fixes.some((f) => f.hash === i.hash)) continue;
      const seen = merged.get(i.hash);
      if (seen) {
        seen.lines += i.lines;
        seen.files = [...new Set([...seen.files, ...i.files])];
      } else merged.set(i.hash, i);
    }
  }
  let introducing = [...merged.values()];
  if (introducing.some((i) => i.how === "changed")) introducing = introducing.filter((i) => i.how === "changed").sort((a, b) => b.lines - a.lines);
  introducing = introducing.slice(0, 3);
  if (introducing[0]?.bulk) notes.push("追溯停在一次性导入的提交，更早的历史看不到");

  const known = new Map(requirements.map((r) => [r.id.toLowerCase(), r.id]));
  const linked = new Set<string>();
  for (const id of defect.requirements) {
    const hit = known.get(id.toLowerCase());
    if (hit) linked.add(hit);
    else notes.push(`没有需求 ${id} 的原文`);
  }
  for (const i of introducing) {
    const c = histories.find((x) => x.repo.name === i.repo)!.byHash.get(i.hash)!;
    if (i.bulk) continue;
    for (const r of requirements) if (mentioner(r.id)(c.message) || c.files.some((f) => f.startsWith(`docs/features/${r.id}/`))) linked.add(r.id);
  }
  if (linked.size === 0) notes.push("没有需求原文");
  if (defect.images > 0) notes.push(`有 ${defect.images} 张图片未读取`);
  return { id: defect.id, fixes, candidates, introducing, requirements: [...linked].slice(0, 2), era: eraOf(introducing, defect.found, survey.legacyDays), notes: [...new Set(notes)] };
}

/** How well a defect was traced, for sampling and for what a person looks at first. */
export function reliability(t: Trace): "事实" | "较弱" | "没有" {
  if (t.fixes.length === 0) return "没有";
  return t.fixes.every((f) => f.how !== "guess") && t.introducing[0]?.how === "changed" ? "事实" : "较弱";
}
