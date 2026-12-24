// The commit history of a repository, read once: what `laoshi survey` counts and matches against.

import { spawnSync } from "node:child_process";

export function git(root: string, args: string[], options: { allowFail?: boolean } = {}): string | null {
  const r = spawnSync("git", ["-c", "core.quotepath=false", "-c", "color.ui=false", ...args], { cwd: root, encoding: "utf8", maxBuffer: 1 << 30, windowsHide: true });
  if (r.status === 0 && !r.error) return r.stdout;
  if (options.allowFail) return null;
  throw new Error(`git ${args[0]} 失败：${(r.stderr || r.error?.message || "").trim().split("\n")[0]}`);
}

export interface Commit {
  hash: string;
  parents: string[];
  /** YYYY-MM-DD, when it was committed. */
  day: string;
  message: string;
  files: string[];
  /** How many of the files are new in it. */
  added: number;
}

/** Commits reachable from HEAD, newest first; merges have no files. */
export function readHistory(root: string): Commit[] {
  const out = git(root, ["log", "--name-status", "--format=%x1e%H%x1f%P%x1f%cs%x1f%B%x1f"], { allowFail: true });
  if (out === null) return [];
  return out
    .split("\x1e")
    .slice(1)
    .map((record) => {
      const [hash, parents, day, message, names = ""] = record.split("\x1f");
      // "M\tfile", "A\tfile", "R100\told\tnew"
      const changes = names.split("\n").filter((l) => l.includes("\t")).map((l) => l.split("\t"));
      return { hash, parents: parents.split(" ").filter(Boolean), day, message: message.trim(), files: changes.map((c) => c.at(-1)!), added: changes.filter((c) => c[0] === "A").length };
    });
}

/**
 * Commits that brought in many files at once: code moved from another system or repository. Blame
 * stops there, and what is older cannot be told apart, so a cause found in one counts as 历史遗留.
 */
export function bulkImports(history: Commit[], currentFiles: number): Set<string> {
  const threshold = Math.max(50, Math.min(200, Math.round(currentFiles * 0.3)));
  return new Set(history.filter((c) => c.added >= threshold).map((c) => c.hash));
}

/** Commits that changed very many existing files: often reformatting, which hides who wrote a line. */
export function massChanges(history: Commit[]): Commit[] {
  return history.filter((c) => c.files.length - c.added >= 200);
}

/** Finds a tracker number in texts: not as part of a longer one, and short plain numbers only after a "#", "bug" or the like. */
export function mentioner(id: string): (text: string) => boolean {
  const esc = id.replace(/^#/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!/^#?\d+$/.test(id)) {
    const whole = new RegExp(`(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])`, "i");
    return (text) => whole.test(text);
  }
  const marked = new RegExp(`(?:#|bug|fix|issue|缺陷|问题|需求|story|task)[\\s\\-_#:：]*${esc}(?!\\d)`, "i");
  const plain = id.replace("#", "").length >= 5 ? new RegExp(`(?<![\\w.])${esc}(?![\\w.])`) : null;
  return (text) => marked.test(text) || (plain?.test(text) ?? false);
}

export const mentions = (text: string, id: string): boolean => mentioner(id)(text);

/** Tracker number formats that may appear in commit messages, for the fit check. */
const FORMATS: Array<{ name: string; re: RegExp }> = [
  { name: "ABC-123", re: /(?<![A-Za-z0-9])[A-Z][A-Z0-9]{1,9}-\d+(?![A-Za-z0-9])/ },
  { name: "#123", re: /(?<![\w&])#\d+/ },
  { name: "bug 123", re: /(?:bug|缺陷|问题单|禅道|需求|story|task)[\s\-_#:：]*\d{2,}/i },
];

export function numberFormats(history: Commit[]): Array<{ name: string; hits: number; example: string }> {
  return FORMATS.map(({ name, re }) => {
    const hit = history.filter((c) => re.test(c.message));
    return { name, hits: hit.length, example: hit[0]?.message.split("\n")[0].slice(0, 60) ?? "" };
  })
    .filter((f) => f.hits > 0)
    .sort((a, b) => b.hits - a.hits);
}
