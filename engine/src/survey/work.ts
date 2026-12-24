// The state of a survey on disk: defects, their traces and evidence, a person's choice of fix commit.

import fs from "node:fs";
import path from "node:path";
import { buildEvidence, evidenceMarkdown, type Segment } from "./evidence.js";
import { type Defect, fileName, files, readJson, readSurvey, type Requirement, writeFile, writeJson } from "./store.js";
import { type Choices, type RepoHistory, type Trace, traceDefect } from "./trace.js";

const evidenceFile = (dir: string, id: string, ext: string) => path.join(files(dir).evidence, `${fileName(id)}.${ext}`);

function traceOne(dir: string, defect: Defect, histories: RepoHistory[]): Trace {
  const requirements = readJson<Requirement[]>(files(dir).requirements) ?? [];
  const trace = traceDefect(defect, readSurvey(dir), histories, requirements, readJson<Choices>(files(dir).choices) ?? {});
  const segments = buildEvidence(defect, trace, histories, requirements);
  // The .json is what the pages and prompts read; the .md is the same for people.
  writeJson(evidenceFile(dir, defect.id, "json"), segments);
  writeFile(evidenceFile(dir, defect.id, "md"), evidenceMarkdown(defect.id, segments, trace.notes));
  return trace;
}

export function traceAll(dir: string, defects: Defect[], histories: RepoHistory[], progress: (done: number) => void = () => undefined): Trace[] {
  fs.rmSync(files(dir).evidence, { recursive: true, force: true });
  const traces = defects.map((d, i) => {
    if (i > 0 && i % 10 === 0) progress(i);
    return traceOne(dir, d, histories);
  });
  writeJson(files(dir).traces, traces);
  return traces;
}

export function readTraces(dir: string): Trace[] {
  const traces = readJson<Trace[]>(files(dir).traces);
  if (!traces) throw new Error("还没有追溯提交，请先运行：laoshi survey trace");
  return traces;
}

export const readDefectList = (dir: string): Defect[] => readJson<Defect[]>(files(dir).defects) ?? [];

export const readEvidence = (dir: string, id: string): Segment[] => readJson<Segment[]>(evidenceFile(dir, id, "json")) ?? [];

/** A person picked the fix commit (null: none of them); traces this defect again. */
export function chooseFix(dir: string, id: string, choice: { repo: string; hash: string } | null, histories: RepoHistory[]): Trace {
  const defect = readDefectList(dir).find((d) => d.id === id);
  if (!defect) throw new Error(`没有缺陷 ${id}`);
  if (choice && !histories.find((h) => h.repo.name === choice.repo)?.byHash.has(choice.hash)) throw new Error("仓库中没有这个提交");
  writeJson(files(dir).choices, { ...(readJson<Choices>(files(dir).choices) ?? {}), [id]: choice });
  const trace = traceOne(dir, defect, histories);
  writeJson(files(dir).traces, readTraces(dir).map((t) => (t.id === id ? trace : t)));
  return trace;
}
