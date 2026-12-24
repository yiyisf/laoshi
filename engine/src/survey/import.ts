// laoshi survey import: a defect table (CSV) and, optionally, the requirements of the time.

import fs from "node:fs";
import path from "node:path";
import { decodeTable, parseDay, parseTable, plainText } from "./csv.js";
import type { Defect, Requirement } from "./store.js";

export type Field = "id" | "title" | "description" | "found" | "closed" | "commits" | "requirements" | "env" | "severity" | "module" | "resolution";

export const FIELD_NAMES: Record<Field, string> = {
  id: "编号",
  title: "标题",
  description: "描述",
  found: "发现时间",
  closed: "关闭时间",
  commits: "关联提交",
  requirements: "关联需求",
  env: "发现环境",
  severity: "严重程度",
  module: "模块",
  resolution: "解决说明",
};

/** Column names seen in common trackers and hand-made tables, most specific first. */
const ALIASES: Record<Field, string[]> = {
  id: ["缺陷编号", "bug编号", "问题编号", "缺陷id", "bugid", "bug id", "编号", "单号", "key", "issue key", "id"],
  title: ["缺陷标题", "bug标题", "问题标题", "标题", "主题", "概要", "名称", "summary", "title", "subject"],
  description: ["缺陷描述", "问题描述", "重现步骤", "复现步骤", "详细描述", "描述", "description", "steps"],
  found: ["发现时间", "发现日期", "提出时间", "创建时间", "创建日期", "提交时间", "报告时间", "created", "found", "created at"],
  closed: ["关闭时间", "关闭日期", "解决时间", "解决日期", "修复时间", "resolved", "closed"],
  commits: ["关联提交", "修复提交", "提交号", "合并请求", "commit", "commits"],
  requirements: ["关联需求", "需求编号", "相关需求", "requirement", "story"],
  env: ["发现环境", "所属环境", "环境", "发现阶段", "environment", "env"],
  severity: ["严重程度", "严重级别", "严重性", "缺陷等级", "级别", "severity", "priority", "优先级"],
  module: ["所属模块", "功能模块", "模块", "component", "components", "module"],
  resolution: ["解决说明", "解决方案", "处理说明", "修复说明", "原因分析", "resolution"],
};

const norm = (s: string) => s.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/\s+/g, " ").replace(/[（(].*[)）]$/, "").trim();

/** Matches the header to the fields; `given` ("标题=概要") wins. */
export function mapColumns(header: string[], given: string[] = []): Partial<Record<Field, number>> {
  const names = header.map(norm);
  const map: Partial<Record<Field, number>> = {};
  const used = new Set<number>();
  for (const pair of given) {
    const [label, column] = pair.split(/=(.*)/s).map((x) => x?.trim() ?? "");
    const field = (Object.keys(FIELD_NAMES) as Field[]).find((f) => FIELD_NAMES[f] === label || f === label);
    if (!field) throw new Error(`--column ${pair}：没有“${label}”这一项，可以写：${Object.values(FIELD_NAMES).join("、")}`);
    const at = names.indexOf(norm(column));
    if (at < 0) throw new Error(`--column ${pair}：表格中没有“${column}”这一列。表格的列：${header.join("、")}`);
    map[field] = at;
    used.add(at);
  }
  for (const field of Object.keys(ALIASES) as Field[]) {
    if (map[field] !== undefined) continue;
    for (const alias of ALIASES[field]) {
      const at = names.findIndex((n, i) => n === alias && !used.has(i));
      if (at >= 0) {
        map[field] = at;
        used.add(at);
        break;
      }
    }
  }
  return map;
}

const PRODUCTION = /生产|线上|正式|现网|\bprod(uction)?\b|\blive\b/i;
/** "预生产", "非生产", "pre-prod" are not production. */
const NOT_PRODUCTION = /预生产|准生产|非生产|仿真|\b(pre|non)[- ]?prod/i;

export interface ImportOptions {
  columns?: string[];
  limit?: number;
  /** Keep only rows whose environment is exactly this. */
  env?: string;
  /** Do not look at the environment column. */
  allEnv?: boolean;
}

export interface DefectTable {
  encoding: string;
  header: string[];
  columns: Partial<Record<Field, number>>;
  rows: number;
  /** Rows left after the environment filter, readable dates and duplicates. */
  eligible: number;
  defects: Defect[];
  /** Which rows were considered, in words. */
  scope: string;
  problems: string[];
}

const split = (v: string) => v.split(/[\s,，;；、|]+/).map((x) => x.trim()).filter(Boolean);

/** "http://git/x/-/commit/ab12cd34" → "ab12cd34"; a merge request, by address or as "!45", → "!45"; anything else → "". */
export function commitRef(value: string): string {
  const mr = /(?:merge_requests|pull|pulls)\/(\d+)/.exec(value) ?? /^!(\d+)$/.exec(value);
  if (mr) return `!${mr[1]}`;
  return /(?:^|\/)([0-9a-f]{7,40})$/i.exec(value)?.[1].toLowerCase() ?? "";
}

export function readDefects(file: string, options: ImportOptions = {}): DefectTable {
  const { text, encoding } = decodeTable(fs.readFileSync(file));
  if (text.startsWith("PK")) throw new Error("这是 Excel 工作簿（.xlsx），请在 Excel 中另存为 CSV 再导入");
  const [header, ...rows] = parseTable(text);
  if (!header || rows.length === 0) throw new Error(`${file} 中没有数据`);
  const columns = mapColumns(header, options.columns);
  const missing = (["title", "description", "found"] as Field[]).filter((f) => columns[f] === undefined);
  if (missing.length > 0) {
    throw new Error(`没有找到这些列：${missing.map((f) => FIELD_NAMES[f]).join("、")}。\n表格的列：${header.map((h) => h.trim()).join("、")}\n用 --column 指明，例如：--column "${FIELD_NAMES[missing[0]]}=${header[0].trim()}"`);
  }
  const problems: string[] = [];
  const at = (row: string[], f: Field) => (columns[f] === undefined ? "" : (row[columns[f]!] ?? "").trim());

  let scope = "表格中没有环境列，全部按生产缺陷处理";
  let kept = rows;
  if (options.env) {
    if (columns.env === undefined) throw new Error("表格中没有环境列，不能用 --env");
    kept = rows.filter((r) => at(r, "env") === options.env);
    scope = `环境为“${options.env}”`;
  } else if (options.allEnv) scope = "全部环境";
  else if (columns.env !== undefined) {
    kept = rows.filter((r) => PRODUCTION.test(at(r, "env")) && !NOT_PRODUCTION.test(at(r, "env")));
    scope = "生产环境发现的";
  }
  if (kept.length === 0) {
    const values = [...new Set(rows.map((r) => at(r, "env")))].filter(Boolean).slice(0, 10);
    throw new Error(`按“${scope}”筛选后没有缺陷。环境列的取值有：${values.join("、") || "（空）"}。用 --env <取值> 指明哪个是生产，或用 --all-env 不筛选`);
  }

  const all: Defect[] = [];
  const ids = new Set<string>();
  let badDates = 0;
  let duplicates = 0;
  let untitled = 0;
  for (const [i, row] of kept.entries()) {
    const found = parseDay(at(row, "found"));
    const title = plainText(at(row, "title")).text;
    if (!title) {
      untitled += 1;
      continue;
    }
    if (!found) {
      badDates += 1;
      continue;
    }
    const given = at(row, "id");
    const id = given || `D${String(i + 1).padStart(4, "0")}`;
    if (ids.has(id)) {
      duplicates += 1;
      continue;
    }
    ids.add(id);
    const description = plainText(at(row, "description"));
    all.push({
      id,
      generated: !given,
      title,
      description: description.text,
      found,
      closed: parseDay(at(row, "closed")),
      commits: split(at(row, "commits")).map(commitRef).filter(Boolean),
      requirements: split(at(row, "requirements")),
      severity: at(row, "severity") || null,
      module: at(row, "module") || null,
      resolution: plainText(at(row, "resolution")).text || null,
      images: description.images,
    });
  }
  if (untitled > 0) problems.push(`${untitled} 行没有标题，没有导入`);
  if (badDates > 0) problems.push(`${badDates} 行的发现时间认不出来，没有导入（可用写法：2026-08-01、2026/8/1、2026年8月1日）`);
  if (duplicates > 0) problems.push(`${duplicates} 行编号重复，只保留第一行`);
  if (all.length === 0) throw new Error(`没有可以导入的缺陷：${problems.join("；")}`);
  // Newest first; the same day keeps the table's order.
  const newest = all.map((d, i) => ({ d, i })).sort((a, b) => b.d.found.localeCompare(a.d.found) || a.i - b.i).map((x) => x.d);
  return { encoding, header: header.map((h) => h.trim()), columns, rows: rows.length, eligible: all.length, defects: newest.slice(0, options.limit ?? 50), scope, problems };
}

const REQ_ALIASES = { id: ["需求编号", "编号", "单号", "key", "id"], title: ["需求标题", "标题", "主题", "名称", "summary", "title"], text: ["正文", "需求描述", "详细描述", "描述", "内容", "description", "text"] };

/** Requirements from a CSV (编号、标题、正文) or a directory of .md / .txt files named by their number. */
export function readRequirements(source: string): Requirement[] {
  if (fs.statSync(source).isDirectory()) {
    return fs
      .readdirSync(source, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.(md|txt)$/i.test(f))
      .sort()
      .map((f) => {
        const text = decodeTable(fs.readFileSync(path.join(source, f))).text.replace(/^\uFEFF/, "").trim();
        const stem = path.basename(f).replace(/\.(md|txt)$/i, "");
        // "REQ-12 取消订单.md" → REQ-12
        const id = /^[A-Za-z]*[-_#]?\d+/.exec(stem)?.[0] ?? stem;
        return { id, title: /^#\s+(.+)$/m.exec(text)?.[1].trim() ?? stem, text };
      })
      .filter((r) => r.text !== "");
  }
  const [header, ...rows] = parseTable(decodeTable(fs.readFileSync(source)).text);
  if (!header) throw new Error(`${source} 中没有数据`);
  const names = header.map(norm);
  const find = (aliases: string[]) => aliases.map((a) => names.indexOf(a)).find((i) => i >= 0) ?? -1;
  const at = { id: find(REQ_ALIASES.id), title: find(REQ_ALIASES.title), text: find(REQ_ALIASES.text) };
  if (at.id < 0 || at.text < 0) throw new Error(`需求表格需要“编号”和“正文”两列。表格的列：${header.join("、")}`);
  return rows
    .map((r) => ({ id: (r[at.id] ?? "").trim(), title: at.title < 0 ? "" : (r[at.title] ?? "").trim(), text: plainText(r[at.text] ?? "").text }))
    .filter((r) => r.id && r.text);
}
