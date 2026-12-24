// Where a survey (系统盘点) keeps its data: <install root>/survey/<codebase>/. It holds defect texts
// and code excerpts of a business system, so nothing here is committed, exported by `laoshi stats`
// or packed by `laoshi diagnose`; `laoshi survey clean` deletes it. See docs/design/system-survey.md.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { codebaseOf } from "../identity.js";
import { kitHome } from "../locations.js";

export interface SurveyRepo {
  name: string;
  root: string;
}

export interface Survey {
  schema: 1;
  repos: SurveyRepo[];
  /** Defects of this survey, and how they were chosen from the table. */
  sample?: { file: string; rows: number; eligible: number; selected: number; from: string; to: string; scope: string };
  /** A cause committed more than this many days before the defect was found is 历史遗留. */
  legacyDays: number;
  /** Commits to look through when blaming (mass reformatting), full or short hashes. */
  ignoreCommits: string[];
  /** Blind trial batches, oldest first. */
  trials?: string[][];
  tracedAt?: string;
}

export interface Defect {
  id: string;
  /** The table had no number for it; `id` was made up here. */
  generated: boolean;
  title: string;
  description: string;
  /** YYYY-MM-DD. */
  found: string;
  closed: string | null;
  /** Commit hashes, or merge requests as "!45". */
  commits: string[];
  requirements: string[];
  severity: string | null;
  module: string | null;
  resolution: string | null;
  images: number;
}

export interface Requirement {
  id: string;
  title: string;
  text: string;
}

export const LEGACY_DAYS = 365;

const slug = (s: string) => s.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "") || "repo";

export function openRepos(dirs: string[]): SurveyRepo[] {
  const seen = new Map<string, SurveyRepo>();
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) throw new Error(`没有这个目录：${dir}`);
    const { root } = codebaseOf(dir);
    if (seen.has(root)) continue;
    let name = path.basename(root);
    for (let n = 2; [...seen.values()].some((r) => r.name === name); n++) name = `${path.basename(root)}-${n}`;
    seen.set(root, { name, root });
  }
  return [...seen.values()];
}

/** The survey directory of a codebase (the first repository names it). */
export function surveyDir(root: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(kitHome(env), "survey", `${slug(path.basename(root))}-${createHash("sha1").update(root).digest("hex").slice(0, 8)}`);
}

export function writeFile(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export const writeJson = (file: string, value: unknown): void => writeFile(file, `${JSON.stringify(value, null, 2)}\n`);

export function readJson<T>(file: string): T | null {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (error) {
    throw new Error(`${file} 读不出来（${(error as Error).message}）`);
  }
}

export const files = (dir: string) => ({
  survey: path.join(dir, "survey.json"),
  fit: path.join(dir, "fit.md"),
  defects: path.join(dir, "source", "defects.json"),
  requirements: path.join(dir, "source", "requirements.json"),
  traces: path.join(dir, "traces.json"),
  /** Fix commits a person picked: { "<id>": { repo, hash } | null }. */
  choices: path.join(dir, "choices.json"),
  evidence: path.join(dir, "evidence"),
  labels: path.join(dir, "labels.jsonl"),
  work: path.join(dir, "work"),
  report: path.join(dir, "report.md"),
  share: path.join(dir, "summary-share.md"),
  table: path.join(dir, "defects.tsv"),
});

export function readSurvey(dir: string): Survey {
  const s = readJson<Survey>(files(dir).survey);
  if (!s) throw new Error("这个代码库还没有导入缺陷，请先运行：laoshi survey import <缺陷.csv>");
  return s;
}

/** A file name for a defect number, which may hold characters Windows does not allow. */
export const fileName = (id: string): string => {
  const safe = slug(id);
  return safe === id ? id : `${safe}-${createHash("sha1").update(id).digest("hex").slice(0, 6)}`;
};
