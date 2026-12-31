// The git half of a mission: one integration worktree, one worktree per task, merges between them.
//
// Every command here runs in the dsh host process, outside dsh's sandbox, on directories a worker
// agent could write to. So nothing a worker writes may decide what gets executed:
//   - a worktree is addressed by the git directory recorded when it was created, never through the
//     `.git` file inside it (a worker could point that file at a repository of its own);
//   - hooks are off (`core.hooksPath` may be a tracked directory such as .husky), and so is fsmonitor.
import { execFile, spawn } from "node:child_process";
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

/** Talking to a remote must neither hang nor open a login window. */
const REMOTE = { timeout: 90_000, env: { GCM_INTERACTIVE: "never" } };

/** @returns {Promise<{ code: number, out: string, err: string }>} */
function exec(cwd, args, { timeout = 0, env = {} } = {}) {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, env: { ...cleanEnv(), ...env }, timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, out: String(stdout), err: String(stderr || (error && !stderr ? error.message : "")) });
    });
  });
}

const SAFE = ["-c", "core.fsmonitor=false", "-c", "commit.gpgsign=false", "-c", "core.quotepath=false", "-c", "core.longpaths=true"];

/** `tree` is a repository path, or { path, gitDir } for a worktree the steward created. */
export function createGit({ noHooksDir }) {
  fs.mkdirSync(noHooksDir, { recursive: true });

  async function raw(tree, args, options) {
    const cwd = typeof tree === "string" ? tree : tree.path;
    const where = typeof tree === "string" ? [] : [`--git-dir=${tree.gitDir}`, `--work-tree=${tree.path}`];
    return exec(cwd, [...where, ...SAFE, "-c", `core.hooksPath=${noHooksDir}`, ...args], options);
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

    /** A worktree of one commit, on no branch: to run something on, then remove. */
    async addDetached(repo, dir, commit) {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      await git(repo, "worktree", "add", "--detach", dir, commit);
      return { path: dir, gitDir: path.resolve(dir, (await exec(dir, ["rev-parse", "--absolute-git-dir"])).out.trim()) };
    },

    /** Give a worktree that is on no branch one of its own, from where it stands. */
    async startBranch(tree, branch) {
      await git(tree, "checkout", "-q", "-b", branch);
    },

    /** What a commit holds at these paths: path → { id, type }. Paths it does not have are left out. */
    async objects(repo, commit, paths) {
      const found = new Map();
      for (let i = 0; i < paths.length; i += 100) {
        const r = await raw(repo, ["ls-tree", "-z", commit, "--", ...paths.slice(i, i + 100)]);
        for (const l of r.code === 0 ? r.out.split("\0").filter(Boolean) : []) {
          const [, type, id, file] = /^\d+ (\w+) (\w+)\t([\s\S]*)$/.exec(l) ?? [];
          if (file) found.set(file, { id, type });
        }
      }
      return found;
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
    async discard(tree, links = [], to = "HEAD") {
      await git(tree, "reset", "-q", "--hard", to);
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
    async diffText(tree, from, to, prefix = "") {
      const out = await git(tree, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", ...(prefix ? [`--src-prefix=a/${prefix}/`, `--dst-prefix=b/${prefix}/`] : []), from, ...(to ? [to] : []), "--");
      return { text: out.slice(0, 600_000), truncated: out.length > 600_000 };
    },

    /** Delete a branch only when git agrees it is merged into the checkout's HEAD. */
    async deleteMerged(repo, branch) {
      return (await raw(repo, ["branch", "-d", branch])).code === 0;
    },
    /** Delete a branch this program made, once `kept` holds everything on it. */
    async dropBranch(repo, branch, kept) {
      if (!kept || !(await api.isAncestor(repo, `refs/heads/${branch}`, kept))) return false;
      return (await raw(repo, ["branch", "-D", "--", branch])).code === 0;
    },
    /** Whether anything in the tree differs from its last commit. */
    async changes(tree, links = []) {
      return Boolean(await git(tree, "status", "--porcelain", "--untracked-files=normal", "--", ".", ...links.map((l) => `:(exclude)${l}`)));
    },
    /** Whether git leaves a path out of commits. */
    ignored: async (tree, file) => (await raw(tree, ["check-ignore", "-q", "--", file])).code === 0,
    /** Untracked files git leaves out, that match; directories left out as a whole (target, node_modules) are not entered. */
    async ignoredFiles(repo, globs) {
      const r = await raw(repo, ["status", "--porcelain", "-z", "--ignored=matching", "--untracked-files=normal"], { timeout: 20_000 });
      const names = r.out.split("\0").filter((l) => l.startsWith("!! ") && !l.endsWith("/")).map((l) => l.slice(3));
      return names.filter((n) => globs.some((g) => g.test(n))).slice(0, 30);
    },
    async isAncestor(repo, a, b) {
      return (await raw(repo, ["merge-base", "--is-ancestor", a, b])).code === 0;
    },

    // ---- branches here and on the remote

    /** The commit a ref names, or null. */
    async resolve(repo, ref) {
      const r = await raw(repo, ["rev-parse", "--verify", "-q", "--end-of-options", `${ref}^{commit}`]);
      return r.code === 0 ? r.out.trim() : null;
    },
    validBranch: async (repo, name) => !name.startsWith("-") && (await raw(repo, ["check-ref-format", `refs/heads/${name}`])).code === 0,
    /** The remote work is shared through: origin, or the only one there is. */
    async remoteOf(repo) {
      const names = (await git(repo, "remote")).split("\n").filter(Boolean);
      return names.includes("origin") ? "origin" : names.length === 1 ? names[0] : null;
    },
    remoteUrl: async (repo, remote) => (await raw(repo, ["remote", "get-url", remote])).out.trim().replace(/\/\/[^/@]*@/, "//"),
    /** Branch names on the remote as it is now; from the last fetch when it cannot be reached. */
    async remoteBranches(repo, remote) {
      const r = await raw(repo, ["ls-remote", "--heads", remote], REMOTE);
      if (r.code === 0) return { live: true, names: r.out.split("\n").map((l) => l.split("\trefs/heads/")[1]?.trim()).filter(Boolean) };
      const known = await git(repo, "for-each-ref", "--format=%(refname)", `refs/remotes/${remote}/`);
      const at = `refs/remotes/${remote}/`;
      return { live: false, error: r.err.trim().slice(-300), names: known.split("\n").map((l) => l.slice(at.length)).filter((n) => n && n !== "HEAD") };
    },
    localBranches: async (repo) => (await git(repo, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/")).split("\n").filter(Boolean),
    /** Update one remote-tracking branch; the person's own branches are not touched. */
    async fetch(repo, remote, branch) {
      const r = await raw(repo, ["fetch", "-q", "--no-tags", remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], REMOTE);
      return { ok: r.code === 0, error: r.err.trim().slice(-400) };
    },
    /** Never forced: a remote branch with someone else's commits refuses. `url` is the page many servers answer with. */
    async push(repo, remote, commit, branch, { dry = false } = {}) {
      const r = await raw(repo, ["push", ...(dry ? ["--dry-run"] : []), remote, `${commit}:refs/heads/${branch}`], REMOTE);
      return { ok: r.code === 0, error: r.err.trim().slice(-800), url: /https?:\/\/[^\s'"]+/.exec(r.err.split("\n").filter((l) => l.startsWith("remote:")).join("\n"))?.[0] ?? null };
    },
    /** Whether `base` already holds everything `head` changed, also after a squash or a rebase on the server. */
    async contains(repo, base, head) {
      if (await api.isAncestor(repo, head, base)) return true;
      const merged = await raw(repo, ["merge-tree", "--write-tree", base, head]); // git 2.38; older ones only see real merges
      return merged.code === 0 && merged.out.trim() === (await git(repo, "rev-parse", `${base}^{tree}`));
    },
    /** Lines of tracked files that match, as [file, line]; at most a few hundred. */
    async grep(repo, pattern, globs) {
      const r = await raw(repo, ["grep", "-I", "-E", "--no-color", "-e", pattern, "--", ...globs.map((g) => `:(glob)**/${g}`)], { timeout: 20_000 });
      return r.out.split("\n").filter(Boolean).slice(0, 400).map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]);
    },
    /** Contents of the files of a commit that `wanted` picks, as [path, text]; null when there are too many. */
    async readFiles(repo, commit, wanted, max = 12_000) {
      const names = (await git(repo, "ls-tree", "-r", "-z", "--name-only", commit)).split("\0").filter((n) => n && !n.includes("\n") && wanted(n));
      if (names.length > max) return null;
      if (!names.length) return [];
      const out = await new Promise((resolve, reject) => {
        const p = spawn("git", [...SAFE, "cat-file", "--batch"], { cwd: repo, env: cleanEnv(), windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
        const chunks = [];
        p.stdout.on("data", (c) => chunks.push(c));
        p.on("error", reject);
        p.on("close", () => resolve(Buffer.concat(chunks)));
        p.stdin.on("error", () => {});
        p.stdin.end(names.map((n) => `${commit}:${n}\n`).join(""));
      });
      const files = [];
      for (let at = 0, i = 0; i < names.length && at < out.length; i++) {
        const eol = out.indexOf(10, at);
        const size = Number(/ blob (\d+)$/.exec(out.toString("utf8", at, eol))?.[1] ?? NaN);
        if (Number.isNaN(size)) { at = eol + 1; continue; } // a link or a submodule
        if (size < 1_000_000) files.push([names[i], out.toString("utf8", eol + 1, eol + 1 + size)]);
        at = eol + 1 + size + 1;
      }
      return files;
    },
    files: async (repo, globs) => (await git(repo, "ls-files", "--", ...globs.map((g) => `:(glob)**/${g}`))).split("\n").filter(Boolean),
  };
  return api;
}
