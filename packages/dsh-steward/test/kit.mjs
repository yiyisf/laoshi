// Shared by the engine tests: real git repositories, and scripted workers in place of agents.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { Engine } from "../lib/engine.mjs";
import { createGit } from "../lib/git.mjs";
import { resolveRoles } from "../lib/roles.mjs";
import { createStore } from "../lib/store.mjs";

export const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "steward-")));
after(() => fs.rmSync(root, { recursive: true, force: true }));
let seq = 0;
/** The checks in these tests are written for a POSIX shell; Git for Windows brings one. */
const shell = process.platform === "win32" ? path.resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../../bin/bash.exe") : true;
export const fresh = (name) => path.join(root, `${name}${++seq}`);

export const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
export const done = (summary = "好了") => `做完了。\n\`\`\`json\n${JSON.stringify({ status: "done", summary })}\n\`\`\``;
export const verdict = (v, findings = []) => `看过了。\n\`\`\`json\n${JSON.stringify({ verdict: v, summary: v, findings })}\n\`\`\``;
export const write = (cwd, file, text) => fs.writeFileSync(path.join(cwd, file), text);
export const until = async (fn, what = "condition", ms = 20_000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out: ${typeof what === "function" ? what() : what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

export function repo(files = { "a.txt": "a\n" }) {
  const dir = path.join(root, `repo${++seq}`);
  fs.mkdirSync(dir);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.name", "t");
  sh(dir, "config", "user.email", "t@t");
  sh(dir, "config", "core.autocrlf", "false");
  for (const [f, t] of Object.entries(files)) write(dir, f, t);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "base");
  return dir;
}

/** `work(turn)` plays every agent; it returns the last message, or a full result object. */
export function setup(work, config = {}, home = path.join(root, `home${++seq}`), { goesOn = false } = {}) {
  fs.mkdirSync(home, { recursive: true });
  const seen = { turns: [], notices: [], steered: [], resumed: [], active: 0, peak: 0 };
  const ports = {
    async spawn({ mission, task, role, prompt, cwd, label, childId = `child${++seq}` }) {
      const turn = { childId, mission, task: task.id, role: role.name, prompt, cwd, label, n: seen.turns.filter((t) => t.task === task.id && t.role === role.name).length + 1 };
      seen.turns.push(turn);
      seen.peak = Math.max(seen.peak, ++seen.active);
      let stop;
      const stopped = new Promise((r) => (stop = () => r({ stopReason: "aborted", text: "" })));
      const result = Promise.race([Promise.resolve().then(() => work(turn)).then((r) => (typeof r === "string" ? { stopReason: "completed", text: r } : r)), stopped]).finally(() => seen.active--);
      return { childId, result, dispose: async () => stop() };
    },
    ...(goesOn ? { resume: (turn) => (typeof goesOn === "function" && goesOn(turn), seen.resumed.push(turn.childId), ports.spawn({ ...turn, cwd: turn.task.tree.path })) } : {}),
    /** As dsh does it: until the command ends, or the signal stops it and what it started. */
    run: ({ command, cwd, env, signal }) => new Promise((resolve) => {
      const child = spawn(command, { cwd, shell, detached: process.platform !== "win32", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", (d) => (output += d));
      const stop = () => {
        if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
        else try { process.kill(-child.pid, "SIGKILL"); } catch {}
      };
      if (signal?.aborted) stop();
      signal?.addEventListener("abort", stop, { once: true });
      child.on("close", (code) => (signal?.removeEventListener("abort", stop), resolve({ ok: code === 0, code, output, timedOut: false })));
    }),
    steer: async (_m, childId, text) => void seen.steered.push({ childId, text }),
    notify: async (_s, text) => void seen.notices.push(text),
    usage: async () => ({ fresh: 100, cached: 0 }),
  };
  const engine = new Engine({ store: createStore(home), git: createGit({ noHooksDir: path.join(home, "no-hooks") }), ports, roles: resolveRoles(), config: { faultDelayMs: 5, capacityDelayMs: 5, noticeDelayMs: 5, ...config } });
  return { engine, seen, home, ports };
}
export const T = (id, extra = {}) => ({ id, title: `任务 ${id}`, brief: "把这件事情完整地做好，不要遗漏", acceptance: ["做好了"], review: false, ...extra });
export const start = (engine, directory, tasks, extra = {}) => engine.start({ sessionId: "s1", directory, title: "测试", goal: "把测试跑通", tasks, ...extra });
export const settled = (engine, m, ...status) => until(() => status.includes(m.status) && !engine.live.size, () => `mission ${status}, is ${m.status}: ${JSON.stringify(m.tasks.map((t) => [t.id, t.status, t.phase, t.problem?.text]))}`);

/** Repositories side by side, each with a remote of its own: { dir, <name>: checkout, remotes }. */
export function system(repos) {
  const dir = fresh("system");
  const out = { dir, remotes: {} };
  for (const [name, files] of Object.entries(repos)) {
    out[name] = path.join(dir, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.renameSync(repo(files), out[name]);
    out.remotes[name] = path.join(root, `${path.basename(dir)}-${name}.git`);
    execFileSync("git", ["clone", "-q", "--bare", out[name], out.remotes[name]], { stdio: "ignore" });
    sh(out[name], "remote", "add", "origin", out.remotes[name]);
    sh(out[name], "fetch", "-q");
  }
  return out;
}
