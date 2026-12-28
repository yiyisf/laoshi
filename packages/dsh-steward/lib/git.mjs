// The git half of a mission: one integration worktree, one worktree per task, merges between them.
//
// Every command here runs in the dsh host process, outside dsh's sandbox, on directories a worker
// agent could write to. So nothing a worker writes may decide what gets executed:
//   - a worktree is addressed by the git directory recorded when it was created, never through the
//     `.git` file inside it (a worker could point that file at a repository of its own);
//   - hooks are off (`core.hooksPath` may be a tracked directory such as .husky), and so is fsmonitor.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** Whether two paths name the same place; Windows does not tell upper from lower case, or / from \\. */
export function samePath(a, b) {
  const norm = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  return Boolean(a && b) && norm(a) === norm(b);
}

export class GitError extends Error {
  constructor(args, code, output) {
    super(`git ${args.find((a) => !a.startsWith("-")) ?? ""} 失败（${code}）：${output.trim().slice(-600)}`);
    this.name = "GitError";
    this.code = code;
    this.output = output;
  }
}

function cleanEnv() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", LC_ALL: "C" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY"]) delete env[key];
  return env;
}

/** @returns {Promise<{ code: number, out: string, err: string }>} */
function exec(cwd, args) {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, env: cleanEnv(), maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, out: String(stdout), err: String(stderr || (error && !stderr ? error.message : "")) });
    });
  });
}

const SAFE = ["-c", "core.fsmonitor=false", "-c", "commit.gpgsign=false", "-c", "core.quotepath=false"];

/** `tree` is a repository path, or { path, gitDir } for a worktree the steward created. */
export function createGit({ noHooksDir }) {
  fs.mkdirSync(noHooksDir, { recursive: true });

  async function raw(tree, args) {
    const cwd = typeof tree === "string" ? tree : tree.path;
    const where = typeof tree === "string" ? [] : [`--git-dir=${tree.gitDir}`, `--work-tree=${tree.path}`];
    return exec(cwd, [...where, ...SAFE, "-c", `core.hooksPath=${noHooksDir}`, ...args]);
  }
  async function git(tree, ...args) {
    const r = await raw(tree, args);
    if (r.code !== 0) throw new GitError(args, r.code, r.err || r.out);
    return r.out.trim();
  }
  /** Extra arguments that name a committer when the person's git has none. */
  async function identity(repo) {
    const has = async (key) => (await raw(repo, ["config", key])).code === 0;
    return (await has("user.name")) && (await has("user.email")) ? [] : ["-c", "user.name=DSH Steward", "-c", "user.email=steward@localhost"];
  }
  /** Keeps lent links out of a commit. Ignored ones already are, and naming an ignored path makes `git add` fail. */
  async function excludes(tree, links) {
    const kept = [];
    for (const l of links) if ((await raw(tree, ["check-ignore", "-q", "--", l])).code !== 0) kept.push(`:(exclude)${l}`);
    return kept;
  }

  const api = {
    /** null when dir is not in a git repository with at least one commit. */
    async inspect(dir) {
      const top = await exec(dir, ["rev-parse", "--show-toplevel"]);
      if (top.code !== 0) return null;
      const root = path.resolve(top.out.trim());
      const head = await exec(root, ["rev-parse", "--verify", "-q", "HEAD"]);
      if (head.code !== 0) return null;
      const branch = await exec(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
      const dirty = await git(root, "status", "--porcelain", "--untracked-files=normal");
      return { root, head: head.out.trim(), branch: branch.code === 0 ? branch.out.trim() : null, dirty: dirty ? dirty.split("\n").length : 0 };
    },

    /** A worktree at dir on a new branch (or on that branch, if an earlier run already made it). */
    async addWorktree(repo, dir, branch, from) {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      const exists = (await raw(repo, ["show-ref", "--verify", "-q", `refs/heads/${branch}`])).code === 0;
      await git(repo, "worktree", "add", ...(exists ? [dir, branch] : ["-b", branch, dir, from]));
      const gitDir = path.resolve(dir, (await exec(dir, ["rev-parse", "--absolute-git-dir"])).out.trim());
      return { path: dir, gitDir };
    },

    async removeWorktree(repo, tree, links = []) {
      // Links first, by themselves: nothing may walk through them into the person's checkout.
      for (const link of links) {
        const p = path.join(tree.path, link);
        if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(p);
      }
      await raw(repo, ["worktree", "remove", "--force", tree.path]);
      await raw(repo, ["worktree", "prune"]);
    },

    head: (tree) => git(tree, "rev-parse", "HEAD"),
    mergeBase: (tree, a, b) => git(tree, "merge-base", a, b),

    /** Commit everything in the tree. Returns false when there was nothing to commit. */
    async commitAll(tree, repo, message, links = []) {
      await git(tree, "add", "-A", "--", ".", ...(await excludes(tree, links)));
      const merging = fs.existsSync(path.join(tree.gitDir, "MERGE_HEAD"));
      if (!merging && (await raw(tree, ["diff", "--cached", "--quiet"])).code === 0) return false;
      const r = await raw(tree, [...(await identity(repo)), "commit", "-q", "--no-verify", "-m", message]);
      if (r.code !== 0) throw new GitError(["commit"], r.code, r.err || r.out);
      return true;
    },

    /** Drop whatever is not committed: what a check or a reviewer left behind. */
    async discard(tree, links = []) {
      await git(tree, "reset", "-q", "--hard");
      await git(tree, "clean", "-fdq", ...links.flatMap((l) => ["-e", `/${l}`]));
    },

    /** Merge ref into the tree's branch. On conflict the tree keeps the conflict only if `keep`. */
    async merge(tree, repo, ref, message, { keep = false } = {}) {
      const r = await raw(tree, [...(await identity(repo)), "merge", "--no-ff", "--no-verify", "-m", message, ref]);
      if (r.code === 0) return { ok: true, conflicts: [] };
      const conflicts = (await git(tree, "diff", "--name-only", "--diff-filter=U")).split("\n").filter(Boolean);
      if (!conflicts.length) throw new GitError(["merge"], r.code, r.err || r.out);
      if (!keep) await git(tree, "merge", "--abort");
      return { ok: false, conflicts };
    },

    /** Of these files, the ones that still hold conflict markers. */
    unresolved(tree, files) {
      return files.filter((f) => {
        const p = path.join(tree.path, f);
        const st = fs.lstatSync(p, { throwIfNoEntry: false });
        return st?.isFile() && /^(<{7} |>{7} )/m.test(fs.readFileSync(p, "utf8"));
      });
    },

    async diffStat(tree, from, to = "HEAD") {
      const out = await git(tree, "diff", "--numstat", `${from}..${to}`);
      const files = out ? out.split("\n").map((l) => { const [add, del, ...f] = l.split("\t"); return { file: f.join("\t"), add: Number(add) || 0, del: Number(del) || 0 }; }) : [];
      return { files, add: files.reduce((n, f) => n + f.add, 0), del: files.reduce((n, f) => n + f.del, 0) };
    },

    /** The change as text, without running any diff program the person's git may name. */
    async diffText(tree, from, to) {
      const out = await git(tree, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", from, ...(to ? [to] : []), "--");
      return { text: out.slice(0, 600_000), truncated: out.length > 600_000 };
    },

    /** Delete a branch only when git agrees it is merged into the checkout's HEAD. */
    async deleteMerged(repo, branch) {
      return (await raw(repo, ["branch", "-d", branch])).code === 0;
    },
    async isAncestor(repo, a, b) {
      return (await raw(repo, ["merge-base", "--is-ancestor", a, b])).code === 0;
    },
  };
  return api;
}
