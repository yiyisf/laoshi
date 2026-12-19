import { execFileSync } from "node:child_process";
import path from "node:path";

export interface GitInfo {
  isRepo: boolean;
  /** Current branch; null when not a repository or HEAD is detached. */
  branch: string | null;
  detached: boolean;
  /** Branches that must never receive the pipeline's commits. */
  protectedBranches: string[];
}

function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function gitInfo(repo: string): GitInfo {
  if (git(repo, ["rev-parse", "--is-inside-work-tree"]) !== "true") {
    return { isRepo: false, branch: null, detached: false, protectedBranches: [] };
  }
  // symbolic-ref works before the first commit, unlike rev-parse --abbrev-ref HEAD.
  const branch = git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const protectedBranches = new Set(["main", "master"]);
  const originHead = git(repo, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (originHead) protectedBranches.add(originHead.replace(/^origin\//, ""));
  return { isRepo: true, branch, detached: branch === null, protectedBranches: [...protectedBranches] };
}

/** O-G3: whether the team config is tracked in git, changed locally, and its last commit. */
export function teamConfigHistory(file: string): { file: string; state: "tracked" | "modified" | "untracked"; last: string | null } {
  const dir = path.dirname(file);
  const run = (args: string[]) => {
    try {
      return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return null;
    }
  };
  const last = run(["log", "-1", "--format=%an，%ad", "--date=short", "--", path.basename(file)]);
  if (!last) return { file, state: "untracked", last: null };
  const dirty = run(["status", "--porcelain", "--", path.basename(file)]);
  return { file, state: dirty ? "modified" : "tracked", last };
}

