// Working together with laoshi, when its dsh plugin is installed. laoshi takes a requirement from
// alignment to acceptance; the steward arranges engineering work. Neither depends on the other: all
// that is used here is laoshi's published JSON contract (`laoshi api`, contracts/cli-json.md).
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { samePath } from "./git.mjs";

const RUN = ["approve", "resume", "stop", "reply", "start"];
const RECENT = 14 * 86_400_000;

/**
 * One `laoshi api serve` process for the commands that only read, so that asking every few seconds
 * does not start node and load laoshi each time. It ends by itself after ten minutes without a
 * question. `ask` answers null when it cannot serve this call: the caller runs the command itself.
 */
function createServer() {
  let child = null;
  let from = null;
  let unsupported = null;
  let count = 0;
  const asked = new Map();
  function start(req) {
    const c = spawn(process.execPath, [req, "api", "serve"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let buffer = "";
    c.stdout.setEncoding("utf8").on("data", (chunk) => {
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        let reply;
        try {
          reply = JSON.parse(line);
        } catch {
          continue;
        }
        if (reply.id === undefined && reply.error) unsupported = req; // a laoshi from before `api serve`
        asked.get(reply.id)?.(reply);
      }
    });
    const gone = () => {
      if (child !== c) return;
      child = null;
      for (const answer of asked.values()) answer(null);
    };
    c.on("exit", gone).on("error", gone);
    c.stdin.on("error", () => {});
    for (const x of [c, c.stdin, c.stdout]) x.unref?.();
    return c;
  }
  const stop = () => child?.stdin.end(); // it ends when its input does
  return {
    stop,
    ask(req, args, cwd, timeout) {
      if (unsupported === req) return Promise.resolve(null);
      if (child && from !== req) stop(); // laoshi was updated: the new one answers from now on
      if (!child || from !== req) child = start(req);
      from = req;
      const id = ++count;
      return new Promise((resolve) => {
        const answer = (reply) => {
          clearTimeout(timer);
          asked.delete(id);
          resolve(reply?.error?.code === "not_served" ? null : reply);
        };
        const timer = setTimeout(answer, timeout, null);
        asked.set(id, answer);
        child.stdin.write(`${JSON.stringify({ id, args, cwd })}\n`);
      });
    },
  };
}

export function createLaoshi({ dshHome, home, enabled, openChat, notify, log = () => {} }) {
  const file = path.join(home, "handoffs.json");
  let handoffs = [];
  try {
    handoffs = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  const save = () => fs.writeFileSync(file, JSON.stringify(handoffs, null, 1), { mode: 0o600 });
  let cache = { at: 0, items: [], error: null };
  let reading = null;

  /** Where the laoshi that runs in this dsh lives; its plugin writes this down when it starts. */
  function root() {
    if (!enabled()) return null;
    try {
      const { kitRoot } = JSON.parse(fs.readFileSync(path.join(dshHome, "laoshi", "plugin.json"), "utf8"));
      return kitRoot && fs.existsSync(path.join(kitRoot, "bin", "req.mjs")) ? kitRoot : null;
    } catch {
      return null;
    }
  }

  const server = createServer();
  async function call(args, { cwd, timeout = 30_000 } = {}) {
    const kit = root();
    if (!kit) throw new Error("没有找到 laoshi 的 dsh 插件");
    if (args[0] !== "run") {
      const reply = await server.ask(path.join(kit, "bin", "req.mjs"), args, cwd, timeout);
      if (reply?.error) throw new Error(reply.error.message);
      if (reply) return reply.data;
    }
    return new Promise((resolve, reject) => {
      execFile(process.execPath, [path.join(kit, "bin", "req.mjs"), "api", ...args], { cwd: cwd && fs.existsSync(cwd) ? cwd : undefined, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
        const line = String(stdout).trim().split("\n").at(-1);
        try {
          const j = JSON.parse(line);
          if (j.error) return reject(new Error(j.error.message));
          if (j.data?.ok === false) return reject(new Error(j.data.message || "laoshi 没有执行成功"));
          resolve(j.data);
        } catch {
          reject(new Error(`laoshi 没有给出结果：${String(stderr || error?.message || "").trim().slice(-300)}`));
        }
      });
    });
  }

  const shape = (r) => ({
    key: r.key, title: String(r.title ?? r.name).replace(/^需求说明[：:]\s*/, ""), project: r.project, repo: r.repo, featureDir: r.featureDir, root: r.codebase?.root ?? r.sourceRepo ?? r.repo,
    stage: r.stage, running: Boolean(r.running), attention: r.attention ?? null, now: r.nowText ?? r.current?.[0]?.title ?? null, updatedAt: r.updatedAt,
    waiting: r.waiting ? { since: r.waiting.since ?? null, questions: (r.waiting.questions ?? []).map(String), reason: r.waiting.reason ?? null, canReply: Boolean(r.waiting.canReply), canStart: Boolean(r.waiting.canStart) } : null,
  });

  const api = {
    /** Ends the process that answers questions about requirements. */
    close: () => server.stop(),
    available: () => Boolean(root()),
    get handoffs() {
      return handoffs;
    },
    cached: () => ({ available: api.available(), items: cache.items, error: cache.error, handoffs: handoffs.filter((h) => !h.key) }),

    async list({ maxAge = 20_000 } = {}) {
      if (!api.available()) return [];
      if (Date.now() - cache.at < maxAge) return cache.items;
      reading ??= call(["list", "--all"])
        .then((all) => {
          const items = all.filter((r) => r.present !== false && (r.attention || r.running || Date.now() - Date.parse(r.updatedAt) < RECENT)).map(shape);
          cache = { at: Date.now(), items, error: null };
        })
        .catch((e) => {
          cache = { ...cache, at: Date.now(), error: e.message };
          log({ laoshi: e.message });
        })
        .finally(() => (reading = null));
      await reading;
      return cache.items;
    },
    async find(key) {
      const r = (await api.list()).find((x) => x.key === key);
      if (!r) throw new Error(`没有找到需求 ${key}`);
      return r;
    },
    detail: async (key) => {
      const r = await api.find(key);
      return call(["status", r.featureDir, "--repo", r.repo]);
    },
    document: async (key, name) => {
      const r = await api.find(key);
      return call(["file", r.featureDir, name, "--repo", r.repo]);
    },
    async run(key, action, text) {
      if (!RUN.includes(action)) throw new Error(`没有操作 ${action}`);
      const r = await api.find(key);
      if (action === "reply" && !String(text ?? "").trim()) throw new Error("回复不能为空");
      const done = await call(["run", action, r.featureDir, ...(action === "reply" ? [String(text).trim()] : []), "--repo", r.repo], { cwd: r.repo, timeout: 120_000 });
      cache.at = 0;
      return done.message;
    },

    /** Hand a requirement over: laoshi aligns it with the person in a chat of its own. */
    async begin({ directory, text, title, from }) {
      const sessionId = await openChat(directory, `/laoshi ${text}`);
      handoffs = [...handoffs.slice(-99), { sessionId, from, directory, title: title || text.slice(0, 40), at: new Date().toISOString(), key: null, told: null }];
      save();
      return sessionId;
    },

    /** Follow what was handed over: tell the chat it came from when the person is needed, or it is done. */
    async follow() {
      const open = handoffs.filter((h) => !h.closed && Date.now() - Date.parse(h.at) < 60 * 86_400_000);
      if (!open.length || !api.available()) return;
      const items = await api.list();
      const taken = new Set(handoffs.map((h) => h.key).filter(Boolean));
      for (const h of open) {
        if (!h.key) {
          for (const r of items) {
            if (taken.has(r.key) || ![r.root, r.repo].some((p) => samePath(p, h.directory)) || r.updatedAt < h.at) continue;
            const d = await call(["status", r.featureDir, "--repo", r.repo]).catch(() => null);
            if (d?.run?.originAgentId !== h.sessionId) continue;
            h.key = r.key;
            taken.add(r.key);
            save();
            break;
          }
          if (!h.key) continue;
        }
        const r = items.find((x) => x.key === h.key);
        if (!r) continue;
        const state = r.attention ? `${r.attention}:${r.waiting?.since ?? ""}` : r.running ? null : r.stage;
        if (!state || state === h.told) continue;
        h.told = state;
        h.closed = /已验收|已合并/.test(r.stage);
        save();
        const ask = r.waiting?.questions.length ? `\n要回答的问题：\n${r.waiting.questions.map((q) => `- ${q}`).join("\n")}` : r.waiting?.reason ? `\n原因：${r.waiting.reason}` : "";
        await notify(h.from, `交给 laoshi 的需求“${r.title}”（key：${r.key}）现在：${r.stage}。${ask}\n请转告用户。方案和业务问题只能由用户决定。`).catch((e) => log({ laoshiNotify: String(e?.message ?? e) }));
      }
    },
  };
  return api;
}
