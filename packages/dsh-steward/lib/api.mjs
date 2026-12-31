// What the page asks for and does, under /steward/api. Everything here is the person acting, already
// signed in to dsh; the steward hears of it with its next message (engine.note).
import { deliveryPlan, overlaps, missionStub, missionView } from "./view.mjs";
import { recap, search } from "./recap.mjs";
import { cachedOf, tokensOf } from "./engine.mjs";

export const PREFIX = "/steward/api";
const PRIORITY = { high: "高", normal: "普通", low: "低" };

export function createApi({ engine, store, settings, laoshi, ports, approvals, trace, models, health }) {
  const names = () => Object.fromEntries(Object.entries(engine.roles).map(([k, r]) => [k, r.name]));
  const view = (m) => missionView(m, { activity: engine.activity, approvals });

  function snapshot() {
    const all = engine.list();
    const open = all.filter((m) => !m.archivedAt);
    const shared = overlaps(open);
    return {
      missions: open.slice(0, 100).map((m) => ({ ...view(m), overlaps: shared[m.id] ?? [], afterTitle: m.after ? (store.missions.get(m.after)?.title ?? null) : null })),
      archived: all.filter((m) => m.archivedAt).slice(0, 300).map(missionStub),
      roles: names(),
      agents: { running: engine.activity.size, max: engine.config.maxAgents },
      laoshi: laoshi.cached(),
    };
  }

  const act = {
    recheck: (m) => engine.recheck(m.id) && engine.note(m, "用户重新运行了最后的检查"),
    pause: (m) => engine.pause(m.id) && engine.note(m, "用户暂停了任务单"),
    resume: (m) => (engine.resume(m.id), engine.note(m, "用户让任务单继续")),
    cancel: async (m) => (await engine.cancel(m.id), engine.note(m, "用户停掉了任务单")),
    archive: (m) => void engine.archive(m.id),
    unarchive: (m) => void engine.unarchive(m.id),
    remove: (m) => engine.remove(m.id),
    priority: (m, { value }) => (engine.setPriority(m.id, value), engine.note(m, `用户把优先级改为${PRIORITY[value]}`)),
    /** An answer to a worker's question, or a hint for a stuck task. */
    answer: (m, { task, text }) => {
      const t = engine.task(m, task);
      engine.retry(m.id, task, String(text ?? ""));
      engine.note(m, `用户直接答复了“${t.title}”并让它继续：${String(text ?? "").trim().slice(0, 1000) || "（没有补充说明）"}`);
    },
    deliver: async (m) => {
      try {
        await engine.deliver(m.id);
      } catch (e) {
        // Now it is the steward's turn, not only the page's: a fix has to be arranged or awaited.
        if (["running", "attention"].includes(m.status)) engine.notice(m, `用户在页面上确认了${m.repos ? "交付" : "合并"}，但没有成功：${e.message}`);
        throw e;
      }
      if (m.repos) return void engine.note(m, `用户在页面上确认了交付：\n${deliveryPlan(m)}`);
      engine.note(m, `用户在页面上确认合并到了 ${m.baseBranch}，提交 ${m.deliveredCommit.slice(0, 10)}`);
    },
    /** Look now instead of at the next round. */
    merged: async (m) => {
      await engine.checkMerged(m.id);
    },
    markMerged: async (m, { repo }) => {
      await engine.markMerged(m.id, repo);
      engine.note(m, `用户在页面上把 ${repo} 标记为已合并`);
    },
    /** Put a question about a mission into its chat, as the person's own words. */
    ask: (m, { text }) => {
      if (!String(text ?? "").trim()) throw new Error("没有内容");
      return ports.say(m.sessionId, String(text).trim().slice(0, 4000));
    },
  };

  const find = (id) => engine.mission(String(id ?? ""));
  const attemptOf = (q) => {
    const t = engine.task(find(q.mission), q.task);
    const a = t.attempts[Number(q.step)];
    if (!a) throw new Error("没有这个步骤");
    return { t, a };
  };
  const get = {
    mission: (q) => {
      const m = find(q.id);
      return { ...view(m), overlaps: [], afterTitle: m.after ? (store.missions.get(m.after)?.title ?? null) : null };
    },
    archive: (q) => search(engine.list().filter((m) => m.archivedAt), q.q).map(missionStub),
    report: (q) => ({ report: store.readReport(find(q.mission), q.task) }),
    diff: async (q) => (await engine.diff(find(q.mission).id, q.task || undefined, q.repo || undefined)) ?? { text: "", truncated: false },
    recap: (q) => {
      const m = find(q.mission);
      return { text: recap(m, { names: names(), tokens: tokensOf(m), cached: cachedOf(m) }) };
    },
    step: async (q) => {
      const { t, a } = attemptOf(q);
      if (!a.childId) return { checks: a.checks ?? [], commit: a.commit ?? null };
      return { trace: await trace(find(q.mission).sessionId, t, a), verdict: a.verdict ?? null };
    },
    settings: async () => ({ ...settings.describe(), models: await models(), health: await health() }),
    export: () => settings.export(),
    laoshi: async (q) => {
      await laoshi.list({ maxAge: q.fresh ? 0 : 15_000 });
      return laoshi.cached();
    },
    "laoshi-detail": async (q) => {
      const d = await laoshi.detail(q.key);
      return { chat: d.run?.originAgentId ?? null, files: d.files ?? [], steps: (d.steps ?? []).map((s) => ({ title: s.title, agentId: s.agentId ?? null, startedAt: s.startedAt, endedAt: s.endedAt, result: s.result ?? s.outcome ?? null })) };
    },
  };
  const post = {
    action: async (b) => {
      if (!Object.hasOwn(act, b.action)) throw new Error("没有这个操作");
      await act[b.action](find(b.mission), b);
    },
    settings: (b) => settings.change({ set: b.set ?? {}, unset: b.unset ?? [] }),
    laoshi: async (b) => ({ message: await laoshi.run(b.key, b.action, b.text) }),
  };

  // ---- http

  const json = (res, code, body) => {
    res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  function mount(scope) {
    const streams = new Set();
    let timer = null;
    const push = () => {
      timer ??= setTimeout(() => {
        timer = null;
        if (!streams.size) return;
        const data = `data: ${JSON.stringify(snapshot())}\n\n`;
        for (const res of streams) res.write(data);
      }, 250);
    };
    scope.effect(() => engine.onChange(push));
    scope.effect(() => {
      const beat = setInterval(() => streams.forEach((res) => res.write(": \n\n")), 25_000);
      return () => {
        clearInterval(beat);
        clearTimeout(timer);
        for (const res of streams) res.end();
      };
    });
    const handler = async (req, res) => {
      // Before dsh 0.3 a route checks the caller itself; since then the web server has done it.
      const refused = scope.get("connection")?.requestRejection?.(req);
      if (refused !== undefined) {
        res.statusCode = refused;
        return res.end();
      }
      const url = new URL(req.url, "http://steward");
      const route = url.pathname.slice(PREFIX.length + 1);
      if (req.method === "GET" && route === "events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
        res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
        streams.add(res);
        res.on("close", () => streams.delete(res));
        return;
      }
      try {
        if (req.method === "GET" && Object.hasOwn(get, route)) return json(res, 200, await get[route](Object.fromEntries(url.searchParams)));
        if (req.method === "POST" && Object.hasOwn(post, route)) {
          // A plain form on another site cannot send this content type without the browser asking first.
          if (!String(req.headers["content-type"]).startsWith("application/json")) return json(res, 415, { error: "json only" });
          let body = "";
          for await (const chunk of req) if ((body += chunk).length > 200_000) return json(res, 413, { error: "too large" });
          const value = await post[route](JSON.parse(body));
          push();
          return json(res, 200, { ok: true, ...value });
        }
      } catch (e) {
        push();
        return json(res, 400, { error: String(e?.message ?? e) });
      }
      return json(res, 404, { error: "not found" });
    };
    scope.effect(() => scope.webServer.register({ kind: "prefix", path: PREFIX, handler }));
    return push;
  }
  return { mount, snapshot, view, get, post };
}
