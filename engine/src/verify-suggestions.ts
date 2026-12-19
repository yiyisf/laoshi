// O-B8: keeping .requirement-pipeline/verify.md current. The service start and verification steps
// write "建议写入 verify.md 的内容" when the project's verification instructions were missing or
// wrong; this collects the ones written after verify.md last changed, so doctor can say so.

import fs from "node:fs";
import path from "node:path";
import { section } from "./checklist.js";
import { listFeatures } from "./features.js";
import { PROJECT_DIR } from "./prompts.js";

export interface VerifySuggestion {
  feature: string;
  file: string;
  lines: string[];
}

const mtime = (file: string): number | null => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
};

/** Suggestions in one feature directory's documents newer than `since` (verify.md's time; null: any). */
export function suggestionsIn(featureAbs: string, since: number | null): VerifySuggestion[] {
  const out: VerifySuggestion[] = [];
  for (const file of ["service-start.md", "verification.md"]) {
    const full = path.join(featureAbs, file);
    const time = mtime(full);
    if (time === null || (since !== null && time <= since)) continue;
    const lines = section(fs.readFileSync(full, "utf8"), /建议写入 verify\.md/)
      .map((l) => l.trim())
      .filter((l) => l && !/^(无|没有)[。.]?$/.test(l.replace(/^[-*]\s*/, "")));
    if (lines.length > 0) out.push({ feature: path.basename(featureAbs), file, lines });
  }
  return out;
}

/** O-B8: the suggestions of all requirements in the repository written after verify.md last changed. */
export function pendingVerifySuggestions(repo: string): VerifySuggestion[] {
  const since = mtime(path.join(repo, PROJECT_DIR, "verify.md"));
  const out: VerifySuggestion[] = [];
  let features: ReturnType<typeof listFeatures> = [];
  try {
    features = listFeatures(repo);
  } catch {
    return [];
  }
  for (const f of features) out.push(...suggestionsIn(path.join(f.worktree, f.featureDir), since));
  return out;
}
