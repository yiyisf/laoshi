// The steward in dsh's Web page: a page over all missions (what waits for the person, what runs, the
// archive, settings; each mission a live graph down to every step's replay), a card in the chat where
// a mission was started, and a strip above the composer while one is under way. All draw the same
// snapshot, pushed by the host over /steward/api/events. Arranging work stays the steward's job: the
// page offers the person's own decisions (answer, merge, stop, order, put away) and ways to look.
window.__ModuleLoader__.load({
  id: "dsh-steward",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect, useMemo, useSyncExternalStore } = React;
    const API = "/steward/api";
    const PANEL = "steward";

    // ---- the shared snapshot: one stream, open only while something shows it

    const live = { state: null, online: true, listeners: new Set(), source: null, timer: null };
    const emit = () => live.listeners.forEach((l) => l());
    function connect() {
      if (live.source || !live.listeners.size) return;
      const es = (live.source = new EventSource(`${API}/events`));
      es.onmessage = (e) => {
        try {
          live.state = JSON.parse(e.data);
          live.online = true;
          emit();
        } catch {}
      };
      es.onerror = () => {
        if (live.online) {
          live.online = false;
          emit();
        }
        if (es.readyState !== 2) return; // the browser reconnects by itself unless it was refused
        live.source = null;
        clearTimeout(live.timer);
        live.timer = setTimeout(connect, 5000);
      };
    }
    function subscribe(l) {
      live.listeners.add(l);
      connect();
      return () => {
        live.listeners.delete(l);
        if (live.listeners.size) return;
        clearTimeout(live.timer);
        live.source?.close();
        live.source = null;
      };
    }
    const useLive = () => useSyncExternalStore(subscribe, () => live.state);
    const useOnline = () => useSyncExternalStore(subscribe, () => live.online);

    // Where the page is; the card and the strip set it before switching to the page.
    const route = { at: { tab: "overview", id: null }, listeners: new Set() };
    const go = (at) => {
      route.at = { tab: "overview", id: null, ...at };
      route.listeners.forEach((l) => l());
    };
    const useRoute = () => useSyncExternalStore((l) => (route.listeners.add(l), () => route.listeners.delete(l)), () => route.at);

    // ---- talking to the host

    const read = async (path, query = {}) => {
      const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null)).toString();
      const j = await (await fetch(`${API}/${path}${q ? `?${q}` : ""}`, { credentials: "same-origin" })).json();
      if (j?.error) throw new Error(j.error);
      return j;
    };
    const send = async (path, body) => {
      const j = await (await fetch(`${API}/${path}`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
      if (j?.error) throw new Error(j.error);
      return j;
    };
    const act = (action, mission, more) => send("action", { action, mission, ...more });
    const words = (e) => (e instanceof TypeError ? "没有送达，请重试" : String(e?.message ?? e));

    /** Data read once per key, and again every `every` ms while given. */
    function useRead(path, query, { every, when = true } = {}) {
      const key = JSON.stringify([path, query]);
      const [got, set] = useState({ key: null, data: null, error: null });
      const [turn, again] = useState(0);
      useEffect(() => {
        if (!when) return undefined;
        let gone = false;
        const load = () => read(path, query).then((data) => gone || set({ key, data, error: null }), (e) => gone || set((g) => ({ key, data: g.key === key ? g.data : null, error: words(e) })));
        load();
        const t = every ? setInterval(load, every) : null;
        return () => { gone = true; clearInterval(t); };
      }, [key, every, when, turn]);
      return { ...(got.key === key ? got : { data: null, error: null }), reload: () => again((n) => n + 1) };
    }
    /** One action at a time, with its error in words. */
    function useAct() {
      const [state, set] = useState({ busy: false, error: null });
      const run = (fn) => {
        set({ busy: true, error: null });
        return fn().then((v) => (set({ busy: false, error: null }), v), (e) => void set({ busy: false, error: words(e) }));
      };
      return { ...state, run };
    }

    function useNow(on) {
      const [now, set] = useState(() => Date.now());
      useEffect(() => {
        if (!on) return undefined;
        const t = setInterval(() => set(Date.now()), 1000);
        return () => clearInterval(t);
      }, [on]);
      return on ? Math.max(now, Date.now()) : now;
    }

    // ---- words

    const MISSION = { queued: "排队中", delivering: "正在合并", running: "进行中", paused: "已暂停", attention: "需要处理", ready: "等待合并", merging: "已推送，等合并", finished: "已完成", delivered: "已合并", cancelled: "已取消" };
    const PHASES = [["work", "执行"], ["check", "检查"], ["review", "评审"], ["merge", "合并"]];
    const STEP = { check: "检查", merge: "合入" };
    const KIND = { first: "", resume: "续做", rework: "返工", answer: "答复后继续", conflict: "解决冲突", review: "" };
    const tone = (s) => ({ running: "run", delivering: "run", ready: "ok", merging: "warn", finished: "ok", delivered: "ok", done: "ok", attention: "bad", blocked: "bad", paused: "warn" })[s] ?? "idle";
    const statusName = (m) => (m.repos && { ready: "等待交付", delivering: "正在交付" }[m.status]) || MISSION[m.status];
    const phaseName = (p) => PHASES.find(([k]) => k === p)?.[1] ?? "收尾";
    const span = (from, to) => {
      const s = Math.max(0, Math.round((to - (typeof from === "number" ? from : Date.parse(from))) / 1000));
      return s < 60 ? `${s} 秒` : s < 3600 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`;
    };
    const amount = (n) => (n >= 1e4 ? `${(n / 1e4).toFixed(n >= 1e5 ? 0 : 1)} 万` : String(n));
    /** What was paid in full; input the provider had cached is said apart, it costs far less. */
    const used = (x) => `${amount(x.tokens)} token${x.cached > 0 ? `（另有 ${amount(x.cached)} 命中缓存）` : ""}`;
    const clock = (iso) => new Date(iso).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    const isOpen = (m) => ["queued", "running", "paused", "attention", "ready", "delivering", "merging"].includes(m.status);
    const ago = (iso) => {
      const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
      return s < 60 ? "刚刚" : s < 3600 ? `${Math.floor(s / 60)} 分钟前` : s < 86400 ? `${Math.floor(s / 3600)} 小时前` : `${Math.floor(s / 86400)} 天前`;
    };
    const secs = (ms) => (ms < 950 ? `${Math.round(ms)} 毫秒` : ms < 10_000 ? `${(ms / 1000).toFixed(1)} 秒` : span(0, ms));
    const approvalsOf = (m) => m.tasks.filter((t) => t.approvals.length);

    function taskLine(t) {
      if (t.approvals.length) return `等你批准：${t.approvals[0].text}`;
      if (t.status === "running") return t.activity?.text || { work: "刚开始", check: "程序正在运行检查", review: "独立评审中", merge: "正在合并" }[t.phase] || "收尾";
      if (t.status === "blocked") return t.problem?.text ?? "卡住了";
      if (t.status === "waiting") return t.waitingFor.length ? `等前面 ${t.waitingFor.length} 项完成` : "即将开始";
      if (t.status === "cancelled") return "已取消";
      return t.summary || "已完成";
    }

    // ---- small pieces

    const Svg = ({ size = 16, children, ...rest }) =>
      h("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, ...rest }, children);
    const StewardIcon = ({ size = 16 }) =>
      h(Svg, { size }, h("circle", { cx: 8, cy: 3.6, r: 1.9 }), h("path", { d: "M8 5.5v5M8 7.4c0 1.8-4.6.9-4.6 3.1M8 7.4c0 1.8 4.6.9 4.6 3.1" }), h("circle", { cx: 3.4, cy: 12.2, r: 1.5 }), h("circle", { cx: 8, cy: 12.2, r: 1.5 }), h("circle", { cx: 12.6, cy: 12.2, r: 1.5 }));
    const Mark = ({ status, size = 16 }) => {
      const inner = {
        done: h("path", { d: "M5 8.2l2.1 2.1L11 6.2" }),
        blocked: [h("path", { key: 1, d: "M8 4.8v3.8" }), h("path", { key: 2, d: "M8 11.1v.1" })],
        cancelled: h("path", { d: "M5.5 8h5" }),
      }[status];
      if (status === "running") return h("span", { className: "stw-spin", style: { width: size, height: size }, role: "img", "aria-label": "进行中" });
      return h("span", { className: `stw-mark stw-${tone(status)}`, style: { width: size, height: size } }, h(Svg, { size }, h("circle", { cx: 8, cy: 8, r: 6.5, strokeDasharray: status === "waiting" ? "2.4 2.4" : undefined }), inner));
    };
    const Badge = ({ status, children }) => h("span", { className: `stw-badge stw-${tone(status)}` }, children);
    const Progress = ({ m }) =>
      h("div", { className: "stw-bar", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": m.total, "aria-valuenow": m.done, "aria-label": "任务进度" },
        m.tasks.filter((t) => t.status !== "cancelled").map((t) => h("i", { key: t.id, className: `stw-${tone(t.status)}${t.status === "running" ? " stw-live" : ""}` })));

    // ---- the graph

    const W = 232, H = 92, GX = 60, GY = 20, PAD = 24;
    function layout(tasks) {
      const by = new Map(tasks.map((t) => [t.id, t]));
      const depth = new Map();
      const at = (t) => {
        if (!depth.has(t.id)) depth.set(t.id, t.dependsOn.length ? 1 + Math.max(...t.dependsOn.map((d) => (by.has(d) ? at(by.get(d)) : -1))) : 0);
        return depth.get(t.id);
      };
      const columns = [];
      tasks.forEach((t) => (columns[at(t)] ??= []).push(t));
      const row = new Map();
      columns.forEach((col, c) => {
        // Near the middle of what it depends on, so lines cross less.
        const pull = (t) => (t.dependsOn.length ? t.dependsOn.reduce((n, d) => n + (row.get(d) ?? 0), 0) / t.dependsOn.length : 0);
        if (c) col.sort((a, b) => pull(a) - pull(b));
        col.forEach((t, i) => row.set(t.id, i - (col.length - 1) / 2));
      });
      const tallest = Math.max(...columns.map((c) => c.length));
      const pos = new Map(tasks.map((t) => [t.id, { x: PAD + depth.get(t.id) * (W + GX), y: PAD + (row.get(t.id) + (tallest - 1) / 2) * (H + GY) }]));
      return { pos, width: PAD * 2 + columns.length * W + (columns.length - 1) * GX, height: PAD * 2 + tallest * H + (tallest - 1) * GY };
    }

    function Steps({ t }) {
      const now = PHASES.findIndex(([k]) => k === t.phase);
      return h("span", { className: "stw-steps", title: PHASES.map(([, n]) => n).join(" → ") }, PHASES.map(([k], i) => h("i", { key: k, className: t.status === "done" || i < now ? "stw-past" : i === now && t.status === "running" ? "stw-live" : "" })));
    }

    function Graph({ m, selected, onSelect }) {
      const shape = m.tasks.map((t) => `${t.id}<${t.dependsOn}`).join();
      const { pos, width, height } = useMemo(() => layout(m.tasks), [shape]);
      const by = new Map(m.tasks.map((t) => [t.id, t]));
      const edges = m.tasks.flatMap((t) => t.dependsOn.filter((d) => pos.has(d)).map((d) => {
        const a = pos.get(d), b = pos.get(t.id);
        const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mid = Math.max(28, (x2 - x1) / 2);
        const state = by.get(d).status !== "done" ? "" : t.status === "running" ? " stw-flow" : " stw-past";
        return h("path", { key: `${d}>${t.id}`, className: `stw-edge${state}`, d: `M${x1} ${y1}C${x1 + mid} ${y1} ${x2 - mid} ${y2} ${x2} ${y2}` });
      }));
      return h("div", { className: "stw-canvas" },
        h("div", { className: "stw-stage", style: { width, height } },
          h("svg", { className: "stw-edges", width, height, "aria-hidden": true }, edges),
          m.tasks.map((t) =>
            h("button", {
              key: t.id, type: "button", "aria-pressed": selected === t.id, onClick: () => onSelect(selected === t.id ? null : t.id),
              className: `stw-node stw-${tone(t.status)} stw-is-${t.status}${t.approvals.length ? " stw-asks" : ""}`,
              style: { left: pos.get(t.id).x, top: pos.get(t.id).y, width: W, height: H },
            },
              h("span", { className: "stw-node-head" }, h(Mark, { status: t.status }), h("b", { title: t.title }, t.title), t.round > 0 && t.status !== "done" && h("em", null, `第 ${t.round + 1} 轮`)),
              h("span", { className: "stw-node-line", title: taskLine(t) }, taskLine(t)),
              h("span", { className: "stw-node-foot" }, t.writes ? h(Steps, { t }) : h("span", null, "只读"), t.repo && h("span", { className: "stw-repo", title: `仓库 ${t.repo}` }, t.repo), h("span", null, t.status === "running" && t.phase !== "done" ? phaseName(t.phase) : t.stat ? `+${t.stat.add} −${t.stat.del}` : "")),
            ))));
    }

    // ---- small controls

    const Btn = ({ kind, ...rest }) => h("button", { type: "button", className: `stw-btn${kind ? ` stw-${kind}` : ""}`, ...rest });
    const Back = ({ onClick, children }) => h("button", { type: "button", className: "stw-back", onClick }, h(Svg, { size: 14 }, h("path", { d: "M10 3.5L5.5 8l4.5 4.5" })), children);
    const Close = ({ onClick }) => h("button", { type: "button", className: "stw-icon", onClick, "aria-label": "关闭" }, h(Svg, null, h("path", { d: "M4 4l8 8M12 4l-8 8" })));
    const Oops = ({ text }) => (text ? h("p", { role: "alert", className: "stw-err" }, text) : null);
    const Loading = ({ error }) => h("p", { className: "stw-none", role: "status" }, error ?? "正在读取…");

    /** A button that asks once more before it acts. */
    function Sure({ children, ask, kind, onSure, disabled, title }) {
      const [sure, set] = useState(false);
      useEffect(() => {
        if (!sure) return undefined;
        const t = setTimeout(() => set(false), 5000);
        return () => clearTimeout(t);
      }, [sure]);
      return h(Btn, { kind: sure ? (kind === "primary" ? "primary" : "danger") : kind, disabled, title, onClick: () => (sure ? (set(false), onSure()) : set(true)) }, sure ? ask : children);
    }

    /** One line that grows, for an answer the person gives on the spot. */
    function Reply({ label, button, optional, onSend }) {
      const [text, set] = useState("");
      const { busy, error, run } = useAct();
      const ok = optional || text.trim();
      const submit = () => ok && !busy && run(() => onSend(text.trim()));
      return h("div", { className: "stw-reply" },
        h("textarea", { rows: 2, value: text, placeholder: label, "aria-label": label, onChange: (e) => set(e.target.value), onKeyDown: (e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && submit() }),
        h(Btn, { kind: "primary", disabled: !ok || busy, onClick: submit }, busy ? "正在送出…" : button), h(Oops, { text: error }));
    }

    // ---- changes, as a diff

    function parseDiff(text) {
      return text.split(/^(?=diff --git )/m).filter((x) => x.startsWith("diff --git ")).map((part) => {
        const lines = part.replace(/\n$/, "").split("\n");
        const first = lines.findIndex((l) => l.startsWith("@@"));
        const head = first < 0 ? lines : lines.slice(0, first);
        const name = (p) => head.find((l) => l.startsWith(p))?.slice(p.length).replace(/^[ab]\//, "");
        const now = name("+++ "), was = name("--- ");
        const file = (now && now !== "/dev/null" ? now : was) || /^diff --git a\/(.*) b\//.exec(lines[0])?.[1] || lines[0];
        const body = first < 0 ? [] : lines.slice(first);
        const state = was === "/dev/null" ? "新增" : now === "/dev/null" ? "删除" : head.some((l) => l.startsWith("rename ")) ? "改名" : "";
        return { file, state, body, add: body.filter((l) => l[0] === "+").length, del: body.filter((l) => l[0] === "-").length };
      });
    }
    function Diff({ m, t, repo }) {
      const { data, error } = useRead("diff", { mission: m.id, task: t?.id, repo, at: t ? t.phase : m.stat?.add });
      const files = useMemo(() => (data ? parseDiff(data.text) : []), [data]);
      if (!data) return h(Loading, { error });
      if (!files.length) return h("p", { className: "stw-none" }, "没有改动");
      return h("div", { className: "stw-diff" },
        files.map((f, i) => h("details", { key: f.file, open: files.length <= 6 || i < 3 },
          h("summary", null, h("code", null, f.file), f.state && h("em", null, f.state), h("span", null, h("i", { className: "stw-ok" }, `+${f.add}`), " ", h("i", { className: "stw-bad" }, `−${f.del}`))),
          f.body.length ? h("pre", null, f.body.slice(0, 1500).map((l, k) => h("span", { key: k, className: l[0] === "+" ? "stw-add" : l[0] === "-" ? "stw-del" : l[0] === "@" ? "stw-hunk" : "" }, l || " ")), f.body.length > 1500 && h("span", { className: "stw-hunk" }, `…还有 ${f.body.length - 1500} 行`)) : h("p", { className: "stw-none" }, "没有可以显示的文字内容"))),
        data.truncated && h("p", { className: "stw-none" }, "改动太多，只显示了前面一部分。"));
    }

    // ---- one step: what an agent did, or what a check printed

    const GLYPH = { told: "M3 4h10v7H8l-3 2v-2H3z", say: "M3 4h10v7H8l-3 2v-2H3z", think: "M8 2.5a4 4 0 0 1 2 7.4V11H6V9.9a4 4 0 0 1 2-7.4M6.5 13.5h3", run: "M3 4.5L6 8l-3 3.5M8 12h5", edit: "M3 13l.7-2.8L10.5 3.4l2.1 2.1-6.8 6.8z", read: "M3.5 3h6L12.5 6v7h-9zM6 8h4M6 10.5h4", other: "M8 3v10M3 8h10" };
    function Replay({ trace, live }) {
      const [only, setOnly] = useState("all");
      const { steps, summary: s } = trace;
      const from = trace.start ?? 0;
      const total = Math.max(1, (live ? Date.now() : trace.end) - from);
      const slow = Math.max(3000, [...steps].map((x) => x.ms ?? 0).sort((a, b) => b - a)[2] ?? 0);
      const wanted = { all: () => true, bad: (x) => x.ok === false, edit: (x) => x.kind === "edit" || x.kind === "run", slow: (x) => (x.ms ?? 0) >= slow };
      const shown = steps.map((x, i) => ({ ...x, i })).filter(wanted[only]);
      const tabs = [["all", "全部", steps.length], ["bad", "出错", s.failed], ["edit", "命令和修改", steps.filter(wanted.edit).length], ["slow", "最慢", steps.filter(wanted.slow).length]];
      return h("div", { className: "stw-replay" },
        h("div", { className: "stw-facts" }, [`${s.calls} 次操作`, s.failed > 0 && `${s.failed} 次出错`, `模型 ${secs(s.modelMs)}`, `工具 ${secs(s.toolMs)}`, s.tokens > 0 && used(s), trace.model].filter(Boolean).map((x) => h("span", { key: x }, x))),
        h("div", { className: "stw-seg", role: "group", "aria-label": "筛选" }, tabs.map(([k, name, n]) => h("button", { key: k, type: "button", "aria-pressed": only === k, disabled: !n, onClick: () => setOnly(k) }, name, h("small", null, n)))),
        h("ol", null, shown.map((x) =>
          h("li", { key: x.i, className: `stw-k-${x.kind}${x.ok === false ? " stw-bad" : ""}` },
            h("details", { open: only === "bad" || (x.kind === "say" && x.i === steps.length - 1) },
              h("summary", null, h(Svg, { size: 14 }, h("path", { d: GLYPH[x.kind] })), h("b", null, x.title, !x.tool && x.kind !== "told" && h("span", null, x.text.replace(/\s+/g, " ").slice(0, 90))), x.ok === false && h("em", null, x.code ? `退出码 ${x.code}` : "出错"), h("small", null, x.tool && x.ms == null ? "进行中" : x.ms ? secs(x.ms) : ""),
                h("i", { className: "stw-lane", "aria-hidden": true }, h("i", { style: { left: `${Math.min(99, ((x.at - from) / total) * 100)}%`, width: `${Math.max(0.8, ((x.ms ?? 0) / total) * 100)}%` } }))),
              x.tool ? h(React.Fragment, null, x.input && h("pre", { className: "stw-pre" }, x.input), x.output && h("pre", { className: "stw-pre" }, x.output)) : h("pre", { className: "stw-pre" }, x.text))))));
    }

    const stepName = (a, names) => `${STEP[a.role] ?? names[a.role] ?? a.role}${KIND[a.kind] ? `（${KIND[a.kind]}）` : ""}`;
    function Step({ m, t, index, names, nav, onBack, onClose }) {
      const a = t.attempts[index];
      const live = !a.endedAt;
      const { data, error, reload } = useRead("step", { mission: m.id, task: t.id, step: index }, { every: live ? 3000 : undefined });
      useEffect(() => void (a.endedAt && reload()), [a.endedAt]);
      const asking = useAct();
      return h("aside", { className: "stw-detail stw-wide", "aria-label": `步骤：${stepName(a, names)}` },
        h("header", null, h(Back, { onClick: onBack }, t.title), h("span", { className: "stw-gap" }), h(Close, { onClick: onClose })),
        h("header", null, h("h3", null, stepName(a, names)), h(Badge, { status: live ? "running" : { 不通过: "blocked", 出错: "blocked", 超时: "blocked", 通过: "done", 交付: "done", 合入: "done" }[a.outcome] ?? "idle" }, a.outcome ?? "进行中"), h("small", null, `第 ${a.round} 轮 · ${clock(a.startedAt)}`), h("span", { className: "stw-gap" }),
          a.childId && h(Btn, { onClick: () => nav.agent(m, a.childId), title: "在对话里看完整记录" }, "打开会话"),
          a.childId && !live && h(Btn, { disabled: asking.busy, title: "让总管看这一步的记录，在对话里告诉你结论", onClick: () => asking.run(() => act("ask", m.id, { text: `请分析任务“${t.title}”（任务单 ${m.id}，任务 ${t.id}）第 ${index + 1} 步“${stepName(a, names)}”的执行过程：它做了什么，时间花在哪里，有没有走弯路或出错，下次怎样能更好。` })).then(() => nav.chat(m.sessionId)) }, "让总管分析")),
        h(Oops, { text: asking.error }),
        !data ? h(Loading, { error }) : data.trace ? h(Replay, { trace: data.trace, live })
          : data.commit ? h(Diff, { m, t })
            : data.checks.length ? data.checks.map((c, i) => h("section", { key: i }, h("div", { className: "stw-row" }, h(Mark, { status: c.ok ? "done" : "blocked", size: 14 }), h("code", null, c.command), h("span", { className: "stw-gap" }), h("small", null, `${c.ok ? "通过" : c.timedOut ? "超时" : `退出码 ${c.code}`} · ${secs(c.ms)}`)), h("pre", { className: "stw-pre" }, c.tail || "（没有输出）")))
              : h("p", { className: "stw-none" }, live ? "正在运行…" : "没有更多记录"));
    }

    // ---- one task

    function Report({ m, t }) {
      const { data, error } = useRead("report", { mission: m.id, task: t.id });
      return h("pre", { className: "stw-pre" }, data ? data.report || "没有报告" : (error ?? "正在读取…"));
    }

    function Detail({ m, t, names, nav, onStep, onDiff, onClose, now }) {
      const section = (title, ...body) => h("section", null, h("h4", null, title), ...body);
      return h("aside", { className: "stw-detail", "aria-label": `任务：${t.title}` },
        h("header", null, h(Mark, { status: t.status, size: 18 }), h("h3", null, t.title), h(Close, { onClick: onClose })),
        t.approvals.map((a) => h("div", { key: a.id, className: "stw-note stw-warn" }, h("b", null, "等你批准"), h("p", null, a.text), h(Btn, { onClick: () => nav.agent(m, t.childId) }, "去处理"))),
        t.problem && h("div", { className: "stw-note stw-bad" }, h("b", null, t.problem.asks ? "需要一个决定" : "卡住的原因"), h("p", null, t.problem.text), h(Answer, { m, t })),
        t.status === "done" && t.summary && section(t.unchanged ? "没有需要改的，依据是" : "结果", h("p", null, t.summary)),
        section("过程（点开看每一步做了什么）", h("ol", { className: "stw-runs" }, t.attempts.length ? t.attempts.map((a, i) =>
          h("li", { key: i, className: a.endedAt ? (a.outcome === "不通过" ? "stw-bad" : "") : "stw-now" },
            h("button", { type: "button", onClick: () => onStep(i) },
              h("b", null, stepName(a, names)), h("span", { className: "stw-out" }, a.outcome ?? "进行中"),
              h("small", null, `${clock(a.startedAt)} · ${span(a.startedAt, a.endedAt ? Date.parse(a.endedAt) : now)}${a.tokens ? ` · ${used(a)}` : ""}`)),
            a.childId && h("button", { type: "button", className: "stw-icon", onClick: () => nav.agent(m, a.childId), title: "打开会话", "aria-label": `打开会话：${stepName(a, names)}` }, h(Svg, { size: 14 }, h("path", { d: "M6 3.5H3.5v9h9V10M9 3.5h3.5V7M12.5 3.5L7.5 8.5" }))))) : h("li", { className: "stw-none" }, "还没有开始"))),
        t.hasDiff && h(Btn, { onClick: onDiff }, `查看改动${t.stat ? `  +${t.stat.add} −${t.stat.del}` : ""}`),
        t.verdict && section("评审", h("p", null, h(Badge, { status: t.verdict.pass ? "done" : "blocked" }, t.verdict.pass ? "通过" : "不通过"), " ", t.verdict.summary), t.verdict.findings.length > 0 && h("ul", null, t.verdict.findings.map((f, i) => h("li", { key: i }, f.where && h("code", null, f.where), " ", f.what, f.severity === "minor" && h("small", null, "（建议）"))))),
        t.acceptance.length > 0 && section("验收标准", h("ul", null, t.acceptance.map((a, i) => h("li", { key: i }, a)))),
        h("details", { className: "stw-fold" }, h("summary", null, "交给执行者的说明"), h("pre", { className: "stw-pre" }, t.brief)),
        !t.writes && t.status === "done" && h("details", { className: "stw-fold" }, h("summary", null, "报告全文"), h(Report, { m, t })));
    }
    const Answer = ({ m, t }) => h(Reply, { label: t.problem.asks ? "你的答复，执行者会照着继续" : "补充说明（可以不写），让它再试", button: t.problem.asks ? "答复并继续" : "重试", optional: !t.problem.asks, onSend: (text) => act("answer", m.id, { task: t.id, text }) });

    // ---- one mission

    const PRIORITY = { high: "高优先级", normal: "普通", low: "低优先级" };
    function Deliver({ m }) {
      const { busy, error, run } = useAct();
      if (m.repos) {
        const left = m.repos.filter((r) => r.stat?.files && r.delivery?.state !== "merged");
        const push = left.some((r) => r.deliver === "push");
        return h(React.Fragment, null, h(Sure, { kind: "primary", disabled: busy || m.status === "delivering", ask: `确认${push ? "推送" : "合并"} ${left.length} 个仓库？`, title: left.map((r) => `${r.name} → ${r.base}`).join("，"), onSure: () => run(() => act("deliver", m.id)) }, busy || m.status === "delivering" ? "正在交付…" : push ? "推送，准备合并" : "合并到本地"), h(Oops, { text: error }));
      }
      return h(React.Fragment, null, h(Sure, { kind: "primary", disabled: busy || m.status === "delivering", ask: `确认合并到 ${m.baseBranch ?? "你的分支"}？`, title: "不会推送", onSure: () => run(() => act("deliver", m.id)) }, busy || m.status === "delivering" ? "正在合并…" : "合并"), h(Oops, { text: error }));
    }

    /** One row for each repository of the change, in the order they go out: where it stands, and what is missing. */
    function Repos({ m, onDiff }) {
      const { busy, error, run } = useAct();
      const cell = (status, words, title) => h("span", { className: "stw-row", title }, h(Mark, { status, size: 14 }), h("span", null, words));
      const work = (r) => {
        const tasks = m.tasks.filter((t) => t.repo === r.name && t.status !== "cancelled");
        const done = tasks.filter((t) => t.status === "done").length;
        if (!tasks.length) return cell("cancelled", "不改，只验证");
        return cell(tasks.some((t) => t.status === "blocked") ? "blocked" : done === tasks.length ? "done" : tasks.some((t) => t.status === "running") ? "running" : "waiting", `${done}/${tasks.length} 项`);
      };
      const checks = (r) => {
        const broken = r.baseline.map((c) => `${c.command} ${c.cannot ? "在这台机器上不能运行" : "改动之前就没通过"}`).join("\n");
        if (!r.configured) return cell("cancelled", "没有配置");
        if (!r.checks.length) return broken ? cell("blocked", "试跑有问题", broken) : cell("waiting", "还没运行");
        const bad = r.checks.filter((c) => !c.ok && !c.before);
        const old = r.checks.filter((c) => c.before);
        return bad.length ? cell("blocked", "没通过", bad.map((c) => c.command).join("\n")) : old.length ? cell("cancelled", `${old.length} 条改动前就没通过`, old.map((c) => c.command).join("\n")) : cell("done", "通过");
      };
      const out = (r) => {
        if (r.delivery?.state === "merged") return cell("done", `已合并到 ${r.base}`);
        if (r.delivery?.state === "pushed") return h("span", { className: "stw-row" }, h(Mark, { status: "waiting", size: 14 }), h("span", null, `已推送，等合并到 ${r.base}`),
          r.delivery.url && h("a", { href: r.delivery.url, target: "_blank", rel: "noreferrer noopener" }, "去合并"),
          m.status === "merging" && h(Sure, { disabled: busy, ask: "确定已经合并？", title: "程序核对不出来时才需要", onSure: () => run(() => act("markMerged", m.id, { repo: r.name })) }, "标记为已合并"));
        return r.stat && !r.stat.files ? cell("cancelled", "没有改动") : cell("waiting", `${r.deliver === "push" ? "推送后合并" : "合并"}到 ${r.base}`);
      };
      return h("div", { className: "stw-repos" },
        h("table", null,
          h("thead", null, h("tr", null, ["仓库", "从哪开始", "实现", "检查", "改动", "交付"].map((x) => h("th", { key: x, scope: "col" }, x)))),
          h("tbody", null, m.repos.map((r) => h("tr", { key: r.name },
            h("th", { scope: "row", title: r.role }, r.name),
            h("td", { title: r.notes.join("\n") }, r.base, r.baseCommit && h("small", null, ` ${r.baseCommit.slice(0, 8)}`), r.notes.length > 0 && h("em", null, " 有提示")),
            h("td", null, work(r)), h("td", null, checks(r)),
            h("td", null, r.stat?.files ? h("button", { type: "button", className: "stw-link", onClick: () => onDiff(r.name), "aria-label": `查看 ${r.name} 的改动` }, `${r.stat.files} 个文件 +${r.stat.add} −${r.stat.del}`) : "—"),
            h("td", null, out(r)))))),
        m.interfaces?.repos.concat({ name: "", breaks: [], unknown: [] }).some((r) => r.breaks.length || r.unknown.length) || m.interfaces?.calls.length || m.interfaces?.error ? h("details", { className: "stw-fold", open: m.interfaces.repos.some((r) => r.breaks.length) || m.interfaces.calls.length > 0 }, h("summary", null, "接口和改动前比较"), h("ul", null,
          m.interfaces.repos.flatMap((r) => [...r.breaks.map((x) => ["blocked", `${r.name} 不兼容：${x}`]), ...r.unknown.map((x) => ["waiting", `${r.name} 不能确定：${x}`])]).concat(m.interfaces.calls.map((x) => ["blocked", `调用对不上：${x}`]), m.interfaces.error ? [["waiting", `没有比较成：${m.interfaces.error}`]] : []).slice(0, 60).map(([status, x], i) => h("li", { key: i, className: "stw-row" }, h(Mark, { status, size: 14 }), h("span", null, x))))) : null,
        m.joint && h("details", { className: "stw-fold" }, h("summary", null, `联合检查时在本机启动了 ${m.joint.services.length} 个服务${m.joint.ok ? "" : "，检查没有通过"}`), h("ul", null, m.joint.services.map((s) => h("li", { key: s.repo }, `${s.repo}：${s.service}，提交 ${s.commit.slice(0, 8)}${s.config.length ? `，用了本机的 ${s.config.join("、")}` : ""}`)), h("li", null, "没有启动的依赖，用的是开发环境里原来的版本"), m.joint.muted.length > 0 && h("li", null, `本机没有消费的消息：${m.joint.muted.join("、")}`))),
        m.steps.length > 0 && h("details", { className: "stw-fold", open: m.steps.some((x) => !x.ok) }, h("summary", null, "合并到一半时，新旧版本能不能一起用"), h("ul", null, m.steps.map((x, i) => h("li", { key: i, className: "stw-row" }, h(Mark, { status: x.ok ? "done" : x.ok === false ? "blocked" : "waiting", size: 14 }), h("span", null, `${x.merged.join("、")} 已合并，${x.waiting.join("、")} 还没有：${x.ok ? "原来的用法正常" : x.ok === false ? `原来的用法不能用（${x.command}），需要改成兼容或一起上线` : x.ok === null ? `没有检查成，${x.why}` : "正在检查"}`))))),
        m.contracts.length > 0 && h("details", { className: "stw-fold" }, h("summary", null, `仓库之间的约定（${m.contracts.length} 条，已确认）`), m.contracts.map((c) => h("section", { key: c.id }, h("b", null, c.title), h("small", null, ` ${c.provider} → ${c.consumers.join("、")} · ${{ compatible: "兼容", breaking: "不兼容", unknown: "不能确定是否兼容" }[c.compat]}`), h("pre", { className: "stw-pre" }, `${c.detail}${c.transition ? `\n过渡办法：${c.transition}` : ""}`)))),
        h("p", { className: "stw-row" }, h("span", null, ...(m.repos.some((r) => r.branched) ? ["工作分支 ", h("code", null, m.workBranch)] : ["只是查看，没有建分支"])), h("span", { className: "stw-gap" }),
          m.status === "merging" && h("small", null, m.lastChecked ? `${m.lastChecked.error ? `核对出错：${m.lastChecked.error.slice(0, 200)}` : `${ago(m.lastChecked.at)}核对过`}` : "每 5 分钟核对一次"),
          m.status === "merging" && h(Btn, { disabled: busy, onClick: () => run(() => act("merged", m.id)) }, busy ? "正在核对…" : "现在核对")),
        h(Oops, { text: error }));
    }

    function Actions({ m, nav, show }) {
      const { busy, error, run } = useAct();
      const over = ["finished", "delivered", "cancelled"].includes(m.status);
      const on = (action, more) => () => run(() => act(action, m.id, more));
      return h("div", { className: "stw-actions" },
        h(Oops, { text: error }),
        isOpen(m) && !["ready", "merging"].includes(m.status) && h("select", { "aria-label": "优先级", value: m.priority, disabled: busy, onChange: (e) => on("priority", { value: e.target.value })() }, Object.entries(PRIORITY).map(([k, v]) => h("option", { key: k, value: k }, v))),
        m.status === "running" && h(Btn, { disabled: busy, onClick: on("pause"), title: "正在做的一步做完后停下" }, "暂停"),
        m.status === "paused" && h(Btn, { disabled: busy, onClick: on("resume") }, "继续"),
        m.status === "attention" && m.tasks.every((t) => ["done", "cancelled"].includes(t.status)) && h(Btn, { disabled: busy, onClick: on("recheck"), title: "环境问题修好以后，只重新运行最后的检查" }, "重新检查"),
        m.status === "queued" && h(Btn, { disabled: busy, onClick: on("resume"), title: "不等前一份了" }, "现在就开始"),
        m.hasDiff && h(Btn, { onClick: () => show({ kind: "diff" }) }, "查看改动"),
        over && h(Btn, { onClick: () => show({ kind: "recap" }) }, "复盘"),
        isOpen(m) && m.status !== "delivering" && h(Sure, { disabled: busy, ask: m.status === "ready" ? "确定不合并？分支会留着" : m.status === "merging" ? "确定结束？已经推送的不会撤回" : "确定停掉？", onSure: on("cancel") }, m.status === "ready" ? "放弃" : m.status === "merging" ? "不再跟踪" : "停掉"),
        over && !m.archivedAt && h(Btn, { disabled: busy, onClick: on("archive") }, "归档"),
        m.archivedAt && h(Btn, { disabled: busy, onClick: on("unarchive") }, "移出归档"),
        m.archivedAt && h(Sure, { disabled: busy, ask: "确定删除？不能恢复", title: "只删除这份记录，代码和提交不受影响", onSure: () => run(() => act("remove", m.id).then(() => go({ tab: "archive" }))) }, "删除记录"),
        h(Btn, { kind: ["ready", "merging"].includes(m.status) ? "" : "primary", onClick: () => nav.chat(m.sessionId) }, "和总管说"),
        ["ready", "delivering"].includes(m.status) && h(Deliver, { m }));
    }

    function Recap({ m, onClose }) {
      const { data, error } = useRead("recap", { mission: m.id });
      const save = () => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([data.text], { type: "text/markdown" }));
        a.download = `${m.title.replace(/[\\/:*?"<>|\s]+/g, "-")}.md`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      };
      return h("aside", { className: "stw-detail stw-wide", "aria-label": "复盘" }, h("header", null, h("h3", null, "复盘"), data && h(Btn, { onClick: save }, "下载 Markdown"), h(Close, { onClick: onClose })), data ? h("pre", { className: "stw-pre stw-tall" }, data.text) : h(Loading, { error }));
    }

    function Mission({ m, names, nav }) {
      const at = useRoute();
      const [panel, show] = useState(at.task ? { kind: "task", id: at.task } : null);
      const now = useNow(m.status === "running" || m.status === "delivering");
      const t = panel?.id ? m.tasks.find((x) => x.id === panel.id) : null;
      const close = () => show(null);
      const facts = [
        m.project,
        `${m.done}/${m.total} 项完成`,
        m.status !== "queued" && `用时 ${span(m.createdAt, m.endedAt ? Date.parse(m.endedAt) : now)}`,
        m.tokens > 0 && used(m),
        m.stat && `${m.stat.files} 个文件 +${m.stat.add} −${m.stat.del}`,
        m.kind === "plain" && m.status !== "queued" && "非 git 目录，直接改动",
      ].filter(Boolean);
      const note = (tone, title, ...body) => h("div", { className: `stw-note stw-${tone}` }, h("b", null, title), ...body);
      return h("div", { className: "stw-main" },
        h("header", { className: "stw-head" },
          h(Back, { onClick: () => go({ tab: m.archivedAt ? "archive" : "overview" }) }, m.archivedAt ? "归档" : "总览"),
          h("div", { className: "stw-title" }, h("h2", null, m.title), h(Badge, { status: m.status }, statusName(m)), h("span", { className: "stw-gap" }), h(Actions, { key: m.id, m, nav, show })),
          h("p", null, m.goal), h(Progress, { m }), h("div", { className: "stw-facts" }, facts.map((f) => h("span", { key: f }, f)))),
        m.status === "queued" && !m.problem && note("idle", `排队中：“${m.afterTitle ?? m.after}”合并后自动开始。`),
        m.overBudget && m.status === "paused" && note("warn", "用量超过上限，已经暂停。", " 点“继续”会再给一份同样的额度。"),
        m.problem && note("bad", m.problem, m.checks.filter((c) => !c.ok).map((c) => h("pre", { key: c.command, className: "stw-pre" }, c.tail))),
        m.repos && m.status === "ready" && note("ok", "全部完成，还没有交付。", ` ${[m.repos.some((r) => !r.configured || r.checks.some((c) => c.before)) ? "有的仓库没有配置检查，或检查在改动前就没通过，见下表" : "各仓库的检查都已通过", m.jointChecks ? "联合检查已通过" : "没有配置联合检查，几个仓库还没有连起来验证过"].join("；")}。交付前会先核对每个仓库能不能推送，有一个不能，就一个都不动。`),
        m.repos && m.status === "merging" && note("warn", "已经推送，等你合并。", " 请按下面的顺序在代码平台上合并，全部合并后这份任务单自动结束。"),
        !m.repos && m.status === "ready" && note("ok", "全部通过验收，还没有合并。", ` 点“合并”，或者告诉总管“合并”。${m.baseBranch ?? "你的分支"} 上如果有了新提交，会先合到一起重新检查。`),
        m.overlaps?.length > 0 && note("warn", `和${m.overlaps.map((o) => `“${o.title}”`).join("、")}改了同样的文件：`, ` ${[...new Set(m.overlaps.flatMap((o) => o.files))].slice(0, 5).join("、")}。后合并的那份会自动处理差异。`),
        m.repos && h(Repos, { m, onDiff: (repo) => show({ kind: "diff", repo }) }),
        h("div", { className: "stw-body" },
          h(Graph, { m, selected: t?.id, onSelect: (id) => show(id ? { kind: "task", id } : null) }),
          panel?.kind === "diff" && h("aside", { className: "stw-detail stw-wide", "aria-label": "改动" }, h("header", null, t ? h(Back, { onClick: () => show({ kind: "task", id: t.id }) }, t.title) : h("h3", null, panel.repo ? `${panel.repo} 的改动` : "全部改动"), h("span", { className: "stw-gap" }), h(Close, { onClick: close })), h(Diff, { key: panel.repo, m, t, repo: panel.repo })),
          panel?.kind === "recap" && h(Recap, { m, onClose: close }),
          t && panel.kind === "task" && h(Detail, { key: t.id, m, t, names, now, nav, onClose: close, onStep: (step) => show({ kind: "step", id: t.id, step }), onDiff: () => show({ kind: "diff", id: t.id }) }),
          t && panel.kind === "step" && t.attempts[panel.step] && h(Step, { key: `${t.id}${panel.step}`, m, t, index: panel.step, names, nav, onClose: close, onBack: () => show({ kind: "task", id: t.id }) })),
        h("ol", { className: "stw-feed", "aria-label": "动态" }, m.events.slice(-8).reverse().map((e, i) => h("li", { key: `${e.at}${i}`, className: `stw-${e.level ?? "idle"}` }, h("time", null, clock(e.at)), e.text))));
    }

    /** An archived mission is not in the live snapshot; read it when it is opened. */
    function Stored({ id, names, nav }) {
      const { data, error } = useRead("mission", { id });
      return data ? h(Mission, { m: data, names, nav }) : h("div", { className: "stw-main" }, h(Back, { onClick: () => go({ tab: "archive" }) }, "归档"), h(Loading, { error }));
    }

    // ---- everything at once

    /** What waits for the person, over all chats: most of the page's worth is in this list. */
    function inboxOf(missions, laoshi) {
      const items = [];
      for (const m of missions) {
        for (const t of m.tasks) {
          for (const a of t.approvals) items.push({ key: `a${a.id}`, tone: "warn", m, what: "等你批准一项操作", title: t.title, text: a.text, act: (nav) => h(Btn, { kind: "primary", onClick: () => nav.agent(m, t.childId) }, "去批准") });
          if (t.status === "blocked" && isOpen(m)) items.push({ key: `t${m.id}${t.id}`, tone: "bad", m, task: t.id, what: t.problem?.asks ? "执行者需要一个决定" : "任务卡住了", title: t.title, text: t.problem?.text, act: () => h(Answer, { m, t }) });
        }
        if (m.status === "ready") items.push({ key: `r${m.id}`, tone: "ok", m, what: m.repos ? `做完了，等你交付 ${m.repos.filter((r) => r.stat?.files).length} 个仓库` : "做完了，等你合并", title: m.title, text: `${m.stat.files} 个文件 +${m.stat.add} −${m.stat.del}${m.repos ? "" : "，检查和评审都已通过"}`, act: () => h(React.Fragment, null, h(Btn, { onClick: () => go({ id: m.id }) }, "先看看"), h(Deliver, { m })) });
        if (m.status === "merging") items.push({ key: `g${m.id}`, tone: "warn", m, what: "已推送，等你在代码平台上合并", title: m.title, text: m.repos.filter((r) => r.delivery?.state === "pushed").map((r) => `${r.name} → ${r.base}`).join("\n"), act: () => h(Btn, { onClick: () => go({ id: m.id }) }, "看顺序") });
        if (m.status === "attention" || (m.status === "queued" && m.problem)) items.push({ key: `p${m.id}`, tone: "bad", m, what: "需要处理", title: m.title, text: m.problem, act: (nav) => h(Btn, { kind: "primary", onClick: () => nav.chat(m.sessionId) }, "和总管说") });
        if (m.overBudget && m.status === "paused") items.push({ key: `b${m.id}`, tone: "warn", m, what: "用量超过上限，已暂停", title: m.title, text: `已用 ${amount(m.tokens)} token，完成 ${m.done}/${m.total}`, act: () => h(Btn, { kind: "primary", onClick: () => act("resume", m.id) }, "再给一份额度") });
      }
      const LAOSHI = { approval: "等你确认方案", business: "等你回答问题", permission: "等你批准一项操作", interrupted: "中断了，可以继续", not_completed: "结束了，但没有完成", not_started: "需求已确认，还没开始开发" };
      for (const r of laoshi?.items ?? []) {
        if (!r.attention) continue;
        const run = (action, text) => send("laoshi", { key: r.key, action, text });
        const w = r.waiting ?? {};
        items.push({
          key: `l${r.key}`, tone: r.attention === "interrupted" || r.attention === "not_completed" ? "bad" : "warn", r, what: LAOSHI[r.attention] ?? r.stage, title: r.title, text: w.questions?.length ? w.questions.join("\n") : w.reason === r.stage ? null : w.reason,
          act: (nav) => h(React.Fragment, null, h(Btn, { onClick: () => nav.board(r) }, r.attention === "approval" ? "看方案" : "在看板里打开"),
            r.attention === "approval" && w.canReply && h(Fold, { label: "要改" }, h(Reply, { label: "要改的地方，会转给这个需求的对话", button: "回复", onSend: (text) => run("reply", text) })),
            r.attention === "approval" && h(LaoshiRun, { ask: "确认按这个方案做？", run: () => run("approve") }, "确认方案"),
            r.attention === "interrupted" && h(LaoshiRun, { run: () => run("resume") }, "继续"),
            r.attention === "not_started" && w.canStart && h(LaoshiRun, { ask: "确认开始开发？", run: () => run("start") }, "开始开发"),
            r.attention === "business" && w.canReply && h(Reply, { label: "你的回答", button: "回复", onSend: (text) => run("reply", text) })),
        });
      }
      return items;
    }
    function Fold({ label, children }) {
      const [open, set] = useState(false);
      return open ? children : h(Btn, { onClick: () => set(true) }, label);
    }
    function LaoshiRun({ ask, run: fn, children }) {
      const { busy, error, run } = useAct();
      const go = () => run(fn);
      return h(React.Fragment, null, ask ? h(Sure, { kind: "primary", ask, disabled: busy, onSure: go }, busy ? "正在处理…" : children) : h(Btn, { kind: "primary", disabled: busy, onClick: go }, busy ? "正在处理…" : children), h(Oops, { text: error }));
    }

    function MissionTile({ m }) {
      const working = m.tasks.filter((t) => t.status === "running");
      return h("button", { type: "button", className: `stw-tile stw-${tone(m.status)}`, onClick: () => go({ id: m.id }) },
        h("span", { className: "stw-row" }, m.priority === "high" && h("em", null, "优先"), h("b", null, m.title), h(Badge, { status: m.status }, statusName(m))),
        h(Progress, { m }),
        h("ul", null, (working.length ? working.slice(0, 3) : m.tasks.filter((t) => t.status === "blocked").slice(0, 3)).map((t) => h("li", { key: t.id }, h(Mark, { status: t.status, size: 14 }), h("b", null, t.title), h("span", null, taskLine(t)))),
          !working.length && m.status === "queued" && h("li", null, h("span", null, `等“${m.afterTitle ?? m.after}”合并后开始`)), working.length > 3 && h("li", null, h("span", null, `另有 ${working.length - 3} 项同时进行`))),
        h("span", { className: "stw-facts" }, [m.project, `${m.done}/${m.total}`, m.tokens > 0 && `${amount(m.tokens)} token`, ago(m.createdAt)].filter(Boolean).map((x) => h("span", { key: x }, x))));
    }

    const Row = ({ status, title, onClick, children, end }) => h("li", { className: "stw-item" }, h("button", { type: "button", onClick }, h(Mark, { status, size: 14 }), h("b", null, title), h("span", null, children)), end);
    const outcome = (m) => ({ delivered: "已合并", finished: "已完成", cancelled: "已取消" })[m.status] ?? MISSION[m.status];
    const markOf = (m) => (m.status === "cancelled" ? "cancelled" : "done");

    function Overview({ state, nav }) {
      const [query, setQuery] = useState("");
      const [project, setProject] = useState("");
      const { data: fresh } = useRead("laoshi", {}, { every: 30_000 });
      const laoshi = fresh ?? state.laoshi;
      const putAway = useAct();
      const all = state.missions;
      const projects = [...new Set([...all.map((m) => m.project), ...laoshi.items.map((r) => r.project)])].sort();
      const has = (p, ...text) => (!project || p === project) && query.toLowerCase().split(/\s+/).every((w) => text.join("\n").toLowerCase().includes(w));
      const missions = all.filter((m) => has(m.project, m.title, m.goal, ...m.tasks.map((t) => t.title)));
      const reqs = { ...laoshi, items: laoshi.items.filter((r) => has(r.project, r.title, r.stage)) };
      const inbox = inboxOf(missions, reqs);
      const rank = { high: 0, normal: 1, low: 2 };
      const active = missions.filter((m) => isOpen(m) && !["ready", "merging"].includes(m.status)).sort((a, b) => rank[a.priority] - rank[b.priority]);
      const over = missions.filter((m) => !isOpen(m));
      const others = reqs.items.filter((r) => !r.attention);
      const aligning = project || query ? [] : laoshi.handoffs;
      const group = (title, count, extra, ...body) => h("section", { className: "stw-group", "aria-label": title }, h("h3", null, title, h("small", null, count), h("span", { className: "stw-gap" }), extra), ...body);
      if (!all.length && !laoshi.items.length && !laoshi.handoffs.length)
        return h("div", { className: "stw-empty" }, h(StewardIcon, { size: 40 }), h("h2", null, "还没有任务单"), h("p", null, "新建对话时选择“总管”，告诉它你想做成什么事。所有对话里安排的任务都会显示在这里。"));
      return h("div", { className: "stw-main stw-over" },
        h("div", { className: "stw-tools" },
          h("input", { type: "search", value: query, placeholder: "搜索任务和需求", "aria-label": "搜索任务和需求", onChange: (e) => setQuery(e.target.value) }),
          projects.length > 1 && h("select", { value: project, "aria-label": "项目", onChange: (e) => setProject(e.target.value) }, h("option", { value: "" }, "全部项目"), projects.map((p) => h("option", { key: p, value: p }, p)))),
        inbox.length > 0 && group("等你处理", inbox.length, null, h("ul", { className: "stw-inbox" }, inbox.map((x) =>
          h("li", { key: x.key, className: `stw-${x.tone}` },
            h("div", { className: "stw-ask" }, h("small", null, x.what, x.r && h("span", { className: "stw-tag" }, "laoshi")), h("button", { type: "button", className: "stw-link", onClick: () => (x.m ? go({ id: x.m.id, task: x.task }) : nav.board(x.r)) }, x.title), x.text && h("p", null, x.text), h("small", { className: "stw-none" }, x.m ? [x.m.project, x.title !== x.m.title && x.m.title].filter(Boolean).join(" · ") : [x.r.project, x.r.waiting?.since && `等了 ${span(x.r.waiting.since, Date.now())}`].filter(Boolean).join(" · "))),
            h("div", { className: "stw-actions" }, x.act(nav)))))),
        active.length > 0 && group("进行中", active.length, null, h("div", { className: "stw-tiles" }, active.map((m) => h(MissionTile, { key: m.id, m })))),
        others.length + aligning.length > 0 && group("laoshi 需求", others.length + aligning.length, null, h("ul", { className: "stw-rows" },
          aligning.map((x) => h(Row, { key: x.sessionId, status: "running", title: x.title, onClick: () => nav.chat(x.sessionId) }, "在它自己的对话里和你对齐需求")),
          others.map((r) => h(Row, { key: r.key, status: r.running ? "running" : "done", title: r.title, onClick: () => nav.board(r) }, [r.stage, r.running && r.now, r.project, ago(r.updatedAt)].filter(Boolean).join(" · "))))),
        over.length > 0 && group("已结束", over.length, h(React.Fragment, null, h(Oops, { text: putAway.error }), h(Btn, { disabled: putAway.busy, onClick: () => putAway.run(async () => { for (const m of over) await act("archive", m.id); }) }, "全部归档")),
          h("ul", { className: "stw-rows" }, over.map((m) => h(Row, { key: m.id, status: markOf(m), title: m.title, onClick: () => go({ id: m.id }), end: h("button", { type: "button", className: "stw-icon", title: "归档", "aria-label": `归档：${m.title}`, onClick: () => putAway.run(() => act("archive", m.id)) }, h(Svg, { size: 14 }, h("path", { d: "M2.5 3h11v3h-11zM3.5 6v7h9V6M6.5 9h3" }))) },
            [outcome(m), m.stat && `+${m.stat.add} −${m.stat.del}`, m.project, m.endedAt && ago(m.endedAt)].filter(Boolean).join(" · "))))),
        !inbox.length && !active.length && !over.length && !others.length && !aligning.length && h("p", { className: "stw-none" }, "没有符合条件的任务。"));
    }

    function Archive({ state }) {
      const [query, setQuery] = useState("");
      const { data, error } = useRead("archive", { q: query, n: state.archived.length });
      const items = data ?? (query ? null : state.archived);
      const sum = (items ?? []).reduce((a, m) => ({ add: a.add + (m.stat?.add ?? 0), del: a.del + (m.stat?.del ?? 0), tokens: a.tokens + m.tokens }), { add: 0, del: 0, tokens: 0 });
      return h("div", { className: "stw-main stw-over" },
        h("div", { className: "stw-tools" }, h("input", { type: "search", value: query, placeholder: "按标题、目标、任务或文件名搜索", "aria-label": "搜索归档", onChange: (e) => setQuery(e.target.value) })),
        !items ? h(Loading, { error }) : !items.length ? h("p", { className: "stw-none" }, query ? "没有找到。" : "归档是空的。结束的任务单可以手动归档，过一段时间也会自动归档。")
          : h("section", { className: "stw-group" }, h("h3", null, "归档", h("small", null, `${items.length} 份 · +${sum.add} −${sum.del} · ${amount(sum.tokens)} token`)),
            h("ul", { className: "stw-rows" }, items.map((m) => h(Row, { key: m.id, status: markOf(m), title: m.title, onClick: () => go({ tab: "archive", id: m.id }) }, [outcome(m), `${m.done}/${m.total}`, m.stat && `+${m.stat.add} −${m.stat.del}`, m.project, new Date(m.endedAt ?? m.createdAt).toLocaleDateString("zh-CN")].filter(Boolean).join(" · "))))));
    }

    // ---- settings

    const ORIGIN = { mine: "在这里改过", profile: "来自配置文件", default: "默认" };
    const Field = ({ label, hint, children }) => h("label", { className: "stw-field" }, h("span", null, label, hint && h("small", null, hint)), children);

    function Settings() {
      const { data, error, reload } = useRead("settings", {});
      const [draft, set] = useState({});
      const [said, say] = useState(null);
      const saving = useAct();
      if (!data) return h("div", { className: "stw-main stw-over" }, h(Loading, { error }));
      const store = (body, text) => saving.run(() => send("settings", body)).then((ok) => ok && (set({}), say(text), reload()));
      const change = (k, v) => (say(null), set((d) => ({ ...d, [k]: v })));
      const roles = draft.roles ?? data.roles;
      const projects = draft.projects ?? data.projects;
      const editRole = (i, more) => change("roles", roles.map((r, k) => (k === i ? { ...r, ...more, touched: true } : r)));
      const editProject = (i, more) => change("projects", projects.map((p, k) => (k === i ? { ...p, ...more } : p)));
      const list = (v) => (Array.isArray(v) ? v.join("\n") : v);
      const save = () => {
        const body = Object.fromEntries(Object.entries(draft).filter(([k]) => k !== "roles" && k !== "projects").map(([k, v]) => [k, v === "" ? NaN : v]));
        if (draft.roles) body.roles = Object.fromEntries(roles.filter((r) => r.changed || r.touched).map((r) => [r.id.trim(), { name: r.name, notes: r.notes, ...(r.builtin ? {} : { writes: r.writes }), provider: r.provider, model: r.model, reasoningEffort: r.model ? r.reasoningEffort : "" }]));
        if (draft.projects) body.projects = Object.fromEntries(projects.map((p) => [p.id.trim(), { path: p.path, notes: p.notes, checks: p.checks, taskChecks: p.taskChecks }]));
        store({ set: body }, "已保存，下一步开始生效");
      };
      const exportAll = () => read("export").then((j) => navigator.clipboard.writeText(JSON.stringify(j, null, 2))).then(() => say("已复制到剪贴板，发给同事后在“导入”里粘贴"), (e) => say(words(e)));
      const groups = [...new Set(data.fields.map((f) => f.group))];
      const dirty = Object.keys(draft).length > 0;
      const modelKey = (r) => (r.model ? `${r.provider}\n${r.model}` : "");
      const byProvider = [...new Set(data.models.map((x) => x.providerName))];
      return h("div", { className: "stw-main stw-over stw-settings" },
        h("ul", { className: "stw-health" }, data.health.map((x, i) => h("li", { key: i, className: `stw-${x.ok ? "ok" : x.ok === false ? "bad" : "idle"}` }, h(Mark, { status: x.ok ? "done" : x.ok === false ? "blocked" : "cancelled", size: 14 }), h("b", null, x.name), h("span", null, x.text)))),
        h("section", { className: "stw-group", "aria-label": "角色" }, h("h3", null, "角色", h("small", null, "谁来做哪类事，用哪个模型。实现和评审用不同的模型，更容易发现问题"), h("span", { className: "stw-gap" }), h(Btn, { onClick: () => change("roles", [...roles, { id: "", name: "", notes: "", writes: false, provider: "", model: "", reasoningEffort: "", isNew: true, touched: true }]) }, "新增角色")),
          roles.map((r, i) => h("div", { key: r.isNew ? `new${i}` : r.id, className: "stw-form" },
            r.isNew && h("input", { "aria-label": "角色 id", placeholder: "id，如 security", value: r.id, onChange: (e) => editRole(i, { id: e.target.value }) }),
            h("input", { "aria-label": `${r.id} 名称`, placeholder: "名称", value: r.name, onChange: (e) => editRole(i, { name: e.target.value }) }),
            h("select", { "aria-label": `${r.name} 的模型`, value: modelKey(r), onChange: (e) => { const [provider = "", model = ""] = e.target.value.split("\n"); editRole(i, { provider, model }); } },
              h("option", { value: "" }, "跟随 dsh 的默认模型"),
              r.model && !data.models.some((x) => x.provider === r.provider && x.model === r.model) && h("option", { value: modelKey(r) }, `${r.model}（现在不可用）`),
              byProvider.map((p) => h("optgroup", { key: p, label: p }, data.models.filter((x) => x.providerName === p).map((x) => h("option", { key: x.model, value: `${x.provider}\n${x.model}` }, x.name))))),
            h("select", { "aria-label": `${r.name} 的思考强度`, disabled: !r.model, value: r.reasoningEffort, onChange: (e) => editRole(i, { reasoningEffort: e.target.value }) }, [...new Set(["", "low", "medium", "high", "max", r.reasoningEffort])].map((x) => h("option", { key: x, value: x }, x ? `思考 ${x}` : "思考强度默认"))),
            !r.builtin && h("label", { className: "stw-check" }, h("input", { type: "checkbox", checked: r.writes, onChange: (e) => editRole(i, { writes: e.target.checked }) }), "可以改文件"),
            !r.builtin && !r.fromProfile && h(Btn, { onClick: () => change("roles", roles.filter((_, k) => k !== i)) }, "删除"),
            !r.internal && h("textarea", { rows: 1, "aria-label": `${r.name} 负责什么`, placeholder: "负责什么：总管据此决定交给谁", value: r.notes, onChange: (e) => editRole(i, { notes: e.target.value }) })))),
        h("section", { className: "stw-group", "aria-label": "项目" }, h("h3", null, "项目", h("small", null, "登记后可以在任何对话里让总管去做；约定和检查会用到每一份任务单"), h("span", { className: "stw-gap" }), h(Btn, { onClick: () => change("projects", [...projects, { id: "", path: "", notes: "", checks: [], taskChecks: [] }]) }, "登记项目")),
          projects.map((p, i) => h("div", { key: i, className: "stw-form" },
            h("input", { "aria-label": "项目名称", placeholder: "名称", value: p.id, onChange: (e) => editProject(i, { id: e.target.value }) }),
            h("input", { className: "stw-long", "aria-label": "项目目录", placeholder: "完整的目录路径", value: p.path, onChange: (e) => editProject(i, { path: e.target.value }) }),
            h(Btn, { onClick: () => change("projects", projects.filter((_, k) => k !== i)) }, "移除"),
            h("textarea", { rows: 2, "aria-label": "每个任务都运行的检查", placeholder: "每个任务完成后运行的检查，一行一条", value: list(p.taskChecks), onChange: (e) => editProject(i, { taskChecks: e.target.value }) }),
            h("textarea", { rows: 2, "aria-label": "合在一起后运行的检查", placeholder: "全部完成后运行的检查，一行一条", value: list(p.checks), onChange: (e) => editProject(i, { checks: e.target.value }) }),
            h("textarea", { rows: 2, "aria-label": "项目约定", placeholder: "项目约定：执行者和评审都会看到", value: p.notes, onChange: (e) => editProject(i, { notes: e.target.value }) }))),
          h("p", { className: "stw-none" }, "也可以在仓库根目录放一份 .steward.json（notes、checks、taskChecks），提交后团队共用。")),
        groups.map((g) => h("section", { key: g, className: "stw-group", "aria-label": g }, h("h3", null, g), data.fields.filter((f) => f.group === g).map((f) => {
          const v = f.key in draft ? draft[f.key] : f.value;
          return h("div", { key: f.key, className: "stw-row" }, h(Field, { label: f.label, hint: f.hint }, f.type === "boolean" ? h("input", { type: "checkbox", checked: v, onChange: (e) => change(f.key, e.target.checked) }) : f.type === "text" ? h("input", { type: "text", value: v, onChange: (e) => change(f.key, e.target.value) }) : h("input", { type: "number", min: f.min, max: f.max, value: v, onChange: (e) => change(f.key, e.target.value === "" ? "" : Number(e.target.value)) })),
            h("small", { className: "stw-origin" }, f.key in draft ? "未保存" : ORIGIN[f.source]), f.source === "mine" && !(f.key in draft) && h("button", { type: "button", className: "stw-link", onClick: () => store({ unset: [f.key] }, "已恢复") }, `恢复为 ${f.inherited}`));
        }))),
        h("section", { className: "stw-group", "aria-label": "给团队用" }, h("h3", null, "给团队用", h("span", { className: "stw-gap" }), h(Btn, { onClick: exportAll }, "复制我的设置")),
          h("details", { className: "stw-fold" }, h("summary", null, "导入"), h(Reply, { label: "粘贴同事复制出来的设置；同名的设置会被替换", button: "导入", onSend: async (text) => { await send("settings", { set: JSON.parse(text) }); set({}); say("已导入"); reload(); } })),
          h("p", { className: "stw-none" }, `保存在 ${data.file}。管理员也可以在 profile 的 cordis.patch.yml 里给出默认值，这里改过的优先。`)),
        h("div", { className: `stw-save${dirty || said || saving.error ? " stw-on" : ""}`, role: "status" }, h(Oops, { text: saving.error }), !saving.error && h("span", null, dirty ? "有未保存的改动" : said), h("span", { className: "stw-gap" }), dirty && h(Btn, { onClick: () => set({}) }, "放弃"), dirty && h(Btn, { kind: "primary", disabled: saving.busy, onClick: save }, saving.busy ? "正在保存…" : "保存")));
    }

    // ---- the page

    const TABS = [["overview", "总览"], ["archive", "归档"], ["settings", "设置"]];
    function makePage(nav) {
      return function StewardPage() {
        const state = useLive();
        const online = useOnline();
        const at = useRoute();
        const m = at.id && state?.missions.find((x) => x.id === at.id);
        return h("div", { className: "stw stw-page" }, h("style", null, CSS),
          !online && h("div", { className: "stw-offline", role: "status" }, "和 DSH 的连接断了，正在重连。下面是断开前的状态。"),
          !state ? h("div", { className: "stw-empty" }, online ? "正在读取…" : "")
            : m ? h(Mission, { key: `${m.id}${at.task ?? ""}`, m, names: state.roles, nav })
              : at.id ? h(Stored, { key: at.id, id: at.id, names: state.roles, nav })
                : h(React.Fragment, null,
                  h("header", { className: "stw-top" }, h("nav", { className: "stw-tabs", "aria-label": "总管" }, TABS.map(([k, name]) => h("button", { key: k, type: "button", "aria-current": at.tab === k ? "page" : undefined, onClick: () => go({ tab: k }) }, name, k === "archive" && state.archived.length > 0 && h("small", null, state.archived.length)))),
                    h("span", { className: "stw-gap" }), h("span", { className: "stw-facts", title: "正在工作的 agent / 上限" }, `${state.agents.running}/${state.agents.max} 个 agent 在工作`)),
                  at.tab === "archive" ? h(Archive, { state }) : at.tab === "settings" ? h(Settings, null) : h(Overview, { state, nav })));
      };
    }

    /** The sidebar icon, with a dot while something waits for the person. */
    function NavIcon(props) {
      const state = useLive();
      const waiting = state ? inboxOf(state.missions, state.laoshi).length : 0;
      return h("span", { className: "stw-nav" }, h("style", null, ".stw-nav{position:relative;display:inline-flex}.stw-nav i{position:absolute;top:-2px;right:-3px;width:7px;height:7px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-state-warn-primary,#e67700)}"), h(StewardIcon, props), waiting > 0 && h("i", { role: "img", "aria-label": `${waiting} 件事等你处理` }));
    }

    // ---- in the chat

    // The steward's calls, in plain words. dsh folds these rows away once the turn ends.
    const CALLS = { system_map: ["正在看有哪些仓库…", "看了系统地图"], mission_start: ["正在安排任务…", "安排了任务"], mission_status: ["正在查看进展…", "查看了进展"], mission_update: ["正在调整任务…", "调整了任务"], mission_deliver: ["正在合并…", "处理了合并"], mission_search: ["正在查以前的任务…", "查了以前的任务"], laoshi: ["正在和 laoshi 沟通…", "和 laoshi 沟通了"] };
    const makeRow = ([doing, did]) =>
      function CallRow({ phase, block }) {
        return h("div", { className: "stw stw-line" }, h("style", null, CSS), h(StewardIcon, null), phase !== "result" ? doing : block?.isError ? "这次没有成功，总管会调整" : did);
      };

    // Which turn started which missions, so the live card can stay under that turn's reply.
    const TURN = "steward-missions";
    const turnDefinition = {
      kind: TURN,
      match: (event) => (event.type === "turn/start" ? { id: String(event.data.turn), role: "start" } : event.type === "tool/call" && event.data.name === "mission_start" ? { id: String(event.data.turn), role: "update" } : null),
      start: (_context, match) => ({ turn: match.event.data.turn, calls: [] }),
      update: (context, match) => (match.event.type === "tool/call" ? { ...context.state, calls: [...context.state.calls, String(match.event.data.callId)] } : context.state),
      buildLocationData: (context, scope, previous) => {
        if (scope !== "turn" || context.state === undefined) return null;
        const { turn, calls } = context.state;
        return previous?.kind === "turn" && previous.turn === turn && previous.key === TURN && previous.value.calls === calls ? previous : { kind: "turn", turn, key: TURN, value: { calls } };
      },
    };

    function makeCards(nav) {
      const Card = makeCard(nav);
      return function MissionCards({ turn, sessionId }) {
        const calls = turn?.data?.get(TURN)?.calls;
        return calls?.length ? h(React.Fragment, null, calls.map((callId) => h(Card, { key: callId, callId, sessionId }))) : null;
      };
    }

    function makeCard(nav) {
      return function MissionCard({ callId, sessionId }) {
        const state = useLive();
        const same = (x) => x.callId === callId && x.sessionId === sessionId;
        const m = state?.missions.find(same);
        const kept = !m && state?.archived.find(same);
        if (kept) return h("div", { className: "stw stw-card" }, h("style", null, CSS), h("button", { type: "button", className: "stw-card-head", onClick: () => nav.page(kept.id) }, h(StewardIcon, null), h("b", null, kept.title), h(Badge, { status: kept.status }, MISSION[kept.status]), h("span", { className: "stw-gap" }), h("small", null, "已归档")));
        if (!m) return null;
        return h("div", { className: "stw stw-card" }, h("style", null, CSS),
          h("button", { type: "button", className: "stw-card-head", onClick: () => nav.page(m.id) }, h(StewardIcon, null), h("b", null, m.title), h(Badge, { status: m.status }, statusName(m)), h("span", { className: "stw-gap" }), h("small", null, `${m.done}/${m.total}`), h(Svg, { size: 14 }, h("path", { d: "M6 3.5L10.5 8 6 12.5" }))),
          h(Progress, { m }),
          h("ul", null, m.tasks.map((t) => h("li", { key: t.id, className: `stw-is-${t.status}` }, h(Mark, { status: t.status, size: 14 }), h("b", null, t.title), h("span", { title: taskLine(t) }, taskLine(t))))));
      };
    }

    function makeStrip(nav) {
      return function MissionStrip({ sessionId }) {
        const state = useLive();
        const open = (state?.missions ?? []).filter((m) => m.sessionId === sessionId && isOpen(m));
        if (!open.length) return null;
        return h("div", { className: "stw stw-dock" }, h("style", null, CSS), open.slice(0, 3).map((m) => {
          const ask = approvalsOf(m)[0];
          const stuck = m.tasks.filter((t) => t.status === "blocked");
          const now = m.tasks.filter((t) => t.status === "running");
          const text = ask ? `“${ask.title}”${taskLine(ask)}`
            : m.status === "ready" ? (m.repos ? "全部完成，等你决定是否交付" : "全部通过验收，等你决定是否合并")
              : m.status === "merging" ? `已推送，等合并：${m.repos.filter((r) => r.delivery?.state === "pushed").map((r) => r.name).join("、")}`
              : m.status === "attention" ? m.problem
                : m.status === "queued" ? `排队中，等“${m.afterTitle ?? m.after}”合并后开始`
                : m.status === "delivering" ? "正在合并"
                : m.status === "paused" ? (m.overBudget ? "用量超过上限，已暂停" : "已暂停")
                  : now.length ? `${stuck.length ? `${stuck.length} 项需要决定 · ` : ""}${now.map((t) => t.title).join("、")}`
                    : stuck.length ? `“${stuck[0].title}”需要决定` : "全部任务完成，正在做总检查";
          return h("div", { key: m.id, className: `stw-strip${ask ? " stw-asks" : ""}` },
            m.status === "running" && now.length ? h("span", { className: "stw-spin", style: { width: 14, height: 14 } }) : h("i", { className: `stw-dot stw-${ask ? "warn" : tone(stuck.length ? "blocked" : m.status)}` }),
            h("b", null, `${m.done}/${m.total}`), h("span", { className: "stw-text", title: text }, text),
            ask && h("button", { type: "button", className: "stw-btn stw-primary", onClick: () => nav.agent(m, ask.childId) }, "去批准"),
            h("button", { type: "button", className: "stw-btn", onClick: () => nav.page(m.id) }, "查看"));
        }));
      };
    }

    const CSS = `
.stw{--run:var(--dsw-alias-state-business-primary,#3b5bdb);--ok:var(--dsw-alias-state-success-primary,#2b8a3e);--bad:var(--dsw-alias-state-error-primary,#e03131);--warn:var(--dsw-alias-state-warn-primary,#e67700);--l1:var(--dsw-alias-label-primary);--l2:var(--dsw-alias-label-secondary);--l3:var(--dsw-alias-label-tertiary);--line:var(--dsw-alias-border-l2,rgba(128,128,128,.25));--card:var(--dsw-alias-card-fill,var(--dsw-alias-bg-layer-1));--hover:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.1));color:var(--l1);font-size:13px;line-height:20px;box-sizing:border-box}
.stw *{box-sizing:border-box}.stw button{font:inherit;color:inherit;cursor:pointer}.stw button:focus-visible,.stw summary:focus-visible{outline:2px solid var(--run);outline-offset:2px}
.stw h2,.stw h3,.stw h4,.stw p,.stw ul,.stw ol{margin:0;padding:0}.stw ul,.stw ol{list-style:none}.stw b{font-weight:500}.stw small{font-size:12px;color:var(--l3)}
.stw-run{--c:var(--run)}.stw-ok{--c:var(--ok)}.stw-bad{--c:var(--bad)}.stw-warn{--c:var(--warn)}.stw-idle{--c:var(--l3)}
.stw-gap{flex:1}
.stw-spin,.stw-dot,.stw-badge,.stw-node-head em,.stw-runs li::before,.stw-detail section ul li::before{corner-shape:round}
.stw-mark{display:inline-flex;flex:none;color:var(--c)}
.stw-spin{flex:none;display:inline-block;border-radius:50%;border:1.75px solid color-mix(in srgb,var(--run) 24%,transparent);border-top-color:var(--run);animation:stw-spin .9s linear infinite}
.stw-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--c)}
.stw-badge{flex:none;display:inline-block;padding:0 8px;border-radius:99px;font-size:12px;color:var(--c);background:color-mix(in srgb,var(--c) 12%,transparent)}
.stw-btn{flex:none;height:28px;padding:0 12px;border-radius:var(--dsw-radius-sm,8px);border:1px solid var(--line);background:transparent;font-weight:400;white-space:nowrap}.stw-btn:hover{background:var(--hover)}.stw-btn:disabled{opacity:.5;cursor:default}
.stw .stw-primary{background:var(--dsw-alias-label-primary,#111);border-color:transparent;color:var(--dsw-alias-bg-base,#fff)}.stw .stw-primary:hover{background:var(--dsw-alias-label-primary,#111);opacity:.85}
.stw .stw-danger{color:var(--bad);border-color:var(--bad)}.stw-err{color:var(--bad)}
.stw-icon{display:inline-flex;padding:6px;border:0;border-radius:6px;background:none}.stw-icon:hover{background:var(--hover)}
.stw-bar{display:flex;gap:3px;height:4px}.stw-bar i{flex:1;border-radius:2px;background:color-mix(in srgb,var(--c) 28%,transparent)}.stw-bar .stw-ok,.stw-bar .stw-bad{background:var(--c)}.stw-bar .stw-live{background:linear-gradient(90deg,color-mix(in srgb,var(--run) 25%,transparent) 25%,var(--run) 50%,color-mix(in srgb,var(--run) 25%,transparent) 75%) 0 0/300% 100%;animation:stw-slide 1.8s linear infinite}
.stw-pre{margin:6px 0 0;padding:10px;max-height:280px;overflow:auto;border-radius:8px;background:var(--dsw-alias-markdown-code-block,var(--hover));font:12px/18px ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.stw code{font:12px ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.stw-page{height:100%;display:flex;flex-direction:column;min-height:0;background:var(--dsw-alias-bg-base)}
.stw-offline{padding:6px 16px;background:color-mix(in srgb,var(--warn) 14%,transparent)}
.stw-empty{margin:auto;padding:32px;max-width:420px;text-align:center;color:var(--l3)}.stw-empty h2{margin:12px 0 4px;font-size:16px;font-weight:500;color:var(--l1)}
.stw-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:14px;padding:20px 24px 12px;overflow:auto}
.stw-head{display:flex;flex-direction:column;gap:10px}.stw-head p{color:var(--l2);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.stw-title{display:flex;align-items:center;flex-wrap:wrap;gap:8px 10px}.stw-title h2{font-size:18px;line-height:26px;font-weight:600}
.stw-facts{display:flex;flex-wrap:wrap;gap:2px 16px;font-size:12px;color:var(--l3);font-variant-numeric:tabular-nums}
.stw-note{padding:10px 14px;border-radius:10px;background:color-mix(in srgb,var(--c) 9%,transparent)}.stw-note>b{color:var(--c)}.stw-note p{margin:2px 0 8px;white-space:pre-wrap;overflow-wrap:anywhere}
.stw-repos{flex:none;padding:4px 14px 8px;border:1px solid var(--line);border-radius:12px;overflow-x:auto}.stw-repos table{width:100%;border-collapse:collapse}.stw-repos th,.stw-repos td{padding:7px 12px 7px 0;text-align:left;white-space:nowrap;font-weight:400;border-bottom:1px solid var(--line)}.stw-repos thead th{font-size:12px;color:var(--l3)}.stw-repos tbody th{font-weight:500}.stw-repos p{padding-top:8px;min-height:36px}.stw-repos a{color:var(--run)}.stw-repos em{font-size:12px;color:var(--warn)}
.stw-repos details{padding-top:8px}.stw-repos summary{cursor:pointer}.stw-repos section{padding-top:8px}.stw-repos li{align-items:flex-start;padding:2px 0;white-space:normal;overflow-wrap:anywhere}
.stw-repo{max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stw-body{flex:1;display:flex;min-height:260px;border:1px solid var(--line);border-radius:12px;overflow:hidden}
.stw-canvas{flex:1;min-width:0;display:flex;overflow:auto;background:radial-gradient(circle,color-mix(in srgb,var(--l3) 26%,transparent) 1px,transparent 1px) 0 0/20px 20px}
.stw-stage{position:relative;flex:none;margin:auto}.stw-edges{position:absolute;inset:0}
.stw-edge{fill:none;stroke:color-mix(in srgb,var(--l3) 45%,transparent);stroke-width:1.5}.stw-edge.stw-past{stroke:color-mix(in srgb,var(--ok) 60%,transparent)}.stw-edge.stw-flow{stroke:var(--run);stroke-width:2;stroke-dasharray:6 5;animation:stw-flow .7s linear infinite}
.stw .stw-node{position:absolute;display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base));text-align:left;transition:border-color .2s,box-shadow .2s,transform .2s}
.stw-node:hover{border-color:var(--c);transform:translateY(-1px)}.stw-node[aria-pressed=true]{border-color:var(--c);box-shadow:0 0 0 3px color-mix(in srgb,var(--c) 18%,transparent)}
.stw-node.stw-is-running{border-color:color-mix(in srgb,var(--run) 60%,transparent);animation:stw-breathe 2.4s ease-in-out infinite}.stw-node.stw-is-blocked{border-color:var(--bad)}.stw-node.stw-asks{border-color:var(--warn);animation:none}.stw-node.stw-is-waiting{border-style:dashed}.stw-node.stw-is-cancelled{opacity:.5}
.stw-node-head{display:flex;align-items:center;gap:7px}.stw-node-head b{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.stw-node-head em{flex:none;font-style:normal;font-size:11px;line-height:16px;padding:0 6px;border-radius:99px;color:var(--warn);background:color-mix(in srgb,var(--warn) 14%,transparent)}
.stw-node-line{font-size:12px;color:var(--l3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.stw-is-blocked .stw-node-line{color:var(--bad)}.stw-asks .stw-node-line{color:var(--warn)}
.stw-node-foot{margin-top:auto;display:flex;justify-content:space-between;align-items:center;font-size:11px;line-height:16px;color:var(--l3);font-variant-numeric:tabular-nums}
.stw-steps{display:inline-flex;gap:3px}.stw-steps i{width:18px;height:3px;border-radius:2px;background:color-mix(in srgb,var(--l3) 28%,transparent)}.stw-steps .stw-past{background:var(--ok)}.stw-steps .stw-live{background:var(--run);animation:stw-blink 1.2s ease-in-out infinite}
.stw-detail{flex:none;width:348px;max-width:55%;padding:16px;overflow:auto;border-left:1px solid var(--line);background:var(--dsw-alias-bg-base);display:flex;flex-direction:column;gap:14px;animation:stw-in .18s ease-out}
.stw-detail header{display:flex;align-items:center;gap:8px}.stw-detail h3{flex:1;font-size:15px;font-weight:600}.stw-detail h4{margin-bottom:4px;font-size:12px;font-weight:500;color:var(--l3)}.stw-detail p{white-space:pre-wrap;overflow-wrap:anywhere}
.stw-detail section ul li{position:relative;padding-left:14px;overflow-wrap:anywhere}.stw-detail section ul li::before{content:"";position:absolute;left:3px;top:8px;width:4px;height:4px;border-radius:50%;background:var(--l3)}
.stw-runs li{position:relative;padding-left:16px}.stw-runs li::before{content:"";position:absolute;left:3px;top:13px;width:7px;height:7px;border-radius:50%;background:var(--l3)}.stw-runs li:not(:last-child)::after{content:"";position:absolute;left:6px;top:22px;bottom:-12px;width:1px;background:var(--line)}.stw-runs .stw-now::before{background:var(--run);animation:stw-blink 1.2s ease-in-out infinite}
.stw-runs button{display:block;width:100%;padding:6px 8px;border:0;border-radius:8px;background:none;text-align:left}.stw-runs button:hover{background:var(--hover)}.stw-runs small{display:block}.stw-out{float:right;font-size:12px;color:var(--l2)}.stw .stw-none{color:var(--l3)}.stw .stw-none::before{display:none}
.stw-detail summary{cursor:pointer}.stw-detail section details summary{display:flex;gap:8px;padding:3px 0}.stw-detail section details summary code{flex:1}.stw-detail section details summary span{flex:none;color:var(--c)}.stw-fold summary{color:var(--l2)}
.stw-feed{flex:none;max-height:104px;overflow:auto;font-size:12px;color:var(--l2)}.stw-feed li{display:flex;gap:10px;overflow-wrap:anywhere}.stw-feed time{flex:none;color:var(--l3);font-variant-numeric:tabular-nums}.stw-feed .stw-warn,.stw-feed .stw-ok{color:var(--c)}
.stw-line{display:flex;align-items:center;gap:8px;padding:4px 0;color:var(--l3)}
.stw-card{margin:10px 0 4px;padding:6px 12px 10px;border:1px solid var(--line);border-radius:12px;background:var(--card)}.stw-card-head{display:flex;align-items:center;gap:8px;width:100%;padding:6px 0;border:0;background:none;text-align:left}.stw-card-head b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stw-card ul{margin-top:8px}.stw-card li{display:flex;align-items:center;gap:8px;padding:2px 0}.stw-card li b{flex:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:400}.stw-card li span:last-child{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--l3)}.stw-card .stw-is-waiting b,.stw-card .stw-is-cancelled b{color:var(--l3)}.stw-card .stw-is-blocked span:last-child{color:var(--bad)}
.stw-dock{width:calc(100% - 2*var(--dsh-composer-side-clearance,0px) - 4*var(--dsh-composer-dock-inset,0px));max-width:calc(var(--dsh-composer-card-max-width,800px) - 4*var(--dsh-composer-dock-inset,0px));margin:0 auto}
.stw-strip{display:flex;align-items:center;gap:10px;min-height:36px;padding:4px 5px 4px 12px;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-specific-menu,var(--dsw-alias-bg-base));box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l1,var(--line))}.stw-strip+.stw-strip{margin-top:4px}.stw-strip.stw-asks{box-shadow:inset 0 0 0 1px var(--warn)}.stw-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--l2)}.stw-strip b{font-variant-numeric:tabular-nums}
.stw input,.stw select,.stw textarea{font:inherit;color:inherit;background:var(--dsw-alias-bg-base);border:1px solid var(--line);border-radius:var(--dsw-radius-sm,8px);padding:3px 10px;min-width:0}.stw input[type=checkbox]{width:16px;height:16px;padding:0;accent-color:var(--run)}.stw textarea{padding:6px 10px;resize:vertical}.stw select{height:28px;padding:0 6px}.stw option,.stw optgroup{color:var(--l1);background:var(--dsw-alias-bg-base)}
.stw input:focus-visible,.stw select:focus-visible,.stw textarea:focus-visible{outline:2px solid var(--run);outline-offset:-1px}
.stw em{font-style:normal}.stw .stw-err{color:var(--bad);white-space:pre-wrap;overflow-wrap:anywhere}.stw .stw-none{color:var(--l3)}
.stw-row{display:flex;align-items:center;gap:8px;min-width:0}.stw-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.stw .stw-back{display:inline-flex;align-items:center;gap:4px;align-self:flex-start;padding:0;border:0;background:none;color:var(--l2)}.stw-back:hover,.stw-link:hover{color:var(--run)}
.stw .stw-link{padding:0;border:0;background:none;text-align:left}
.stw-top{flex:none;display:flex;align-items:center;gap:12px;padding:12px 24px 0;border-bottom:1px solid var(--line)}
.stw-tabs{display:flex;gap:20px}.stw .stw-tabs button{padding:6px 0 9px;border:0;border-bottom:2px solid transparent;background:none;color:var(--l2);font-size:14px}.stw .stw-tabs [aria-current]{color:var(--l1);border-color:var(--l1);font-weight:500}.stw-tabs small{margin-left:5px}
.stw-over{gap:26px}.stw .stw-over>*{width:100%;max-width:1080px;margin-inline:auto}
.stw-tools{display:flex;gap:8px}.stw-tools input{flex:1;max-width:340px;height:32px}.stw-tools select{height:32px}
.stw-group>h3{display:flex;align-items:center;gap:8px;margin-bottom:10px;font-size:14px;font-weight:600;min-height:28px}.stw-group>h3 small{font-weight:400}
.stw-inbox{display:grid;gap:8px}.stw-inbox li{display:flex;align-items:center;gap:20px;padding:12px 16px;border-radius:12px;background:color-mix(in srgb,var(--c) 7%,transparent)}
.stw-ask{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}.stw-ask>small:first-child{color:var(--c);font-weight:500}.stw-ask .stw-link{font-size:14px;font-weight:500}.stw-ask p{color:var(--l2);white-space:pre-wrap;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.stw-inbox .stw-actions{flex:0 1 auto;max-width:46%;justify-content:flex-end}.stw-inbox .stw-actions:has(.stw-reply){flex-basis:46%}.stw-tag{margin-left:8px;padding:0 6px;border-radius:99px;border:1px solid var(--line);color:var(--l2);font-weight:400}
.stw-reply{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px;width:100%}.stw-reply textarea{flex:1;min-width:200px}.stw-reply .stw-err{width:100%}
.stw-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,330px),1fr));gap:12px}
.stw .stw-tile{display:flex;flex-direction:column;gap:9px;padding:14px 16px;border:1px solid var(--line);border-radius:14px;background:var(--card);text-align:left;min-width:0;transition:border-color .2s,transform .2s}.stw-tile:hover{border-color:var(--c);transform:translateY(-1px)}
.stw-tile .stw-row>b{flex:1;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.stw-tile em{flex:none;font-size:11px;padding:0 6px;border-radius:99px;color:var(--warn);background:color-mix(in srgb,var(--warn) 14%,transparent)}
.stw-tile ul{flex:1;min-height:42px}.stw-tile li{display:flex;align-items:center;gap:7px;min-width:0;font-size:12px}.stw-tile li b{flex:none;max-width:50%;font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.stw-tile li>span:last-child{min-width:0;color:var(--l3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stw-rows{border:1px solid var(--line);border-radius:12px;overflow:hidden}.stw-item{display:flex;align-items:center;padding-right:8px}.stw-item+.stw-item{border-top:1px solid var(--line)}.stw-item:hover{background:var(--hover)}
.stw .stw-item>button:first-child{flex:1;min-width:0;display:flex;align-items:center;gap:10px;padding:9px 14px;border:0;background:none;text-align:left}.stw-item b{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.stw-item button>span:last-child{flex:none;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--l3);font-variant-numeric:tabular-nums}
.stw-detail.stw-wide{width:min(680px,64%);max-width:none}.stw-detail header small{white-space:nowrap}.stw-detail header{flex-wrap:wrap}.stw-detail header h3{min-width:0}.stw-wide header+header h3{flex:none}.stw-tall{max-height:none}.stw-detail>.stw-btn{align-self:flex-start}
.stw-runs li{display:flex;align-items:center}.stw-runs li>button:first-child{flex:1;min-width:0}.stw .stw-runs li>.stw-icon{width:auto;flex:none;padding:6px;color:var(--l3)}.stw-runs li.stw-bad::before{background:var(--bad)}.stw-runs li.stw-bad .stw-out{color:var(--bad)}
.stw-seg{display:flex;flex-wrap:wrap;gap:4px;margin:10px 0}.stw .stw-seg button{padding:2px 10px;border:0;border-radius:99px;background:none;color:var(--l2)}.stw-seg small{margin-left:4px}.stw .stw-seg [aria-pressed=true]{background:var(--hover);color:var(--l1)}.stw-seg button:disabled{opacity:.45;cursor:default}
.stw-replay summary{display:grid;grid-template-columns:16px minmax(0,1fr) auto 62px 22%;align-items:center;gap:8px;padding:5px 6px;border-radius:8px;list-style:none;cursor:pointer}.stw-replay summary::-webkit-details-marker{display:none}.stw-replay summary:hover{background:var(--hover)}.stw-replay summary svg{color:var(--l3)}
.stw-replay summary b{font-weight:400;grid-column:2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.stw-replay summary b span{margin-left:8px;color:var(--l3)}.stw-replay summary em{grid-column:3;font-size:12px;color:var(--bad)}.stw-replay summary small{grid-column:4;text-align:right;font-variant-numeric:tabular-nums}.stw-replay .stw-pre{margin:4px 0 8px 24px}
.stw-lane{grid-column:5;position:relative;height:6px;border-radius:3px;background:color-mix(in srgb,var(--l3) 12%,transparent)}.stw-lane i{position:absolute;top:0;bottom:0;max-width:100%;border-radius:3px;background:var(--l3)}.stw-k-run .stw-lane i,.stw-k-edit .stw-lane i{background:var(--run)}.stw-replay .stw-bad .stw-lane i{background:var(--bad)}.stw-replay .stw-bad summary svg{color:var(--bad)}
.stw-diff{display:grid;gap:10px}.stw-diff details{border:1px solid var(--line);border-radius:10px;overflow:hidden}.stw-diff summary{display:flex;align-items:center;gap:8px;padding:7px 12px;background:var(--hover)}.stw-diff summary code{flex:1}.stw-diff summary em{font-size:12px;color:var(--l3)}.stw-diff summary i{font-style:normal;color:var(--c);font-variant-numeric:tabular-nums}
.stw-diff pre{margin:0;padding:6px 0;max-height:520px;overflow:auto;font:12px/18px ui-monospace,Menlo,Consolas,monospace}.stw-diff pre span{display:block;padding:0 12px;white-space:pre;width:max-content;min-width:100%}.stw-diff .stw-add{background:color-mix(in srgb,var(--ok) 13%,transparent)}.stw-diff .stw-del{background:color-mix(in srgb,var(--bad) 12%,transparent)}.stw-diff .stw-hunk{color:var(--l3)}
.stw-health li{display:flex;align-items:center;gap:8px;padding:2px 0}.stw-health span:last-child{color:var(--l2)}
.stw-form{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 0;border-top:1px solid var(--line)}.stw-form input:not([type=checkbox]),.stw-form select{height:30px}.stw-form input:not([type=checkbox]){width:150px}.stw-form .stw-long{flex:1;min-width:220px}.stw-form textarea{flex:1 1 30%;min-width:200px}.stw-check{display:inline-flex;align-items:center;gap:6px}
.stw-field{display:flex;align-items:center;gap:16px;padding:7px 0;flex:0 1 560px}.stw-field>span{flex:1}.stw-field small{display:block}.stw-field input[type=number]{width:110px;height:30px}.stw-origin{width:84px}.stw-settings .stw-row .stw-link{font-size:12px;color:var(--run)}
.stw-save{position:sticky;bottom:0;display:none;align-items:center;gap:8px;padding:10px 14px;border:1px solid var(--line);border-radius:12px;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base))}.stw-save.stw-on{display:flex}
@keyframes stw-spin{to{transform:rotate(1turn)}}@keyframes stw-slide{from{background-position:100% 0}to{background-position:0 0}}@keyframes stw-flow{to{stroke-dashoffset:-11}}@keyframes stw-blink{50%{opacity:.35}}@keyframes stw-in{from{opacity:0;transform:translateX(8px)}}
@keyframes stw-breathe{0%,100%{box-shadow:0 0 0 0 color-mix(in srgb,var(--run) 0%,transparent)}50%{box-shadow:0 0 0 4px color-mix(in srgb,var(--run) 14%,transparent)}}
@media (max-width:900px){.stw-top{padding:10px 12px 0}.stw-inbox li{flex-direction:column;align-items:stretch;gap:10px}.stw-inbox .stw-actions{max-width:none;justify-content:flex-start}.stw-detail.stw-wide{width:100%}.stw-replay summary{grid-template-columns:16px minmax(0,1fr) auto 56px}.stw-lane{display:none}.stw-body{flex-direction:column}.stw-detail{width:100%;max-width:none;border-left:0;border-top:1px solid var(--line)}.stw-main{padding:16px 12px}}
@media (prefers-reduced-motion:reduce){.stw *{animation:none!important;transition:none!important}}
`;

    return {
      inject: ["slots", "layout", "uiWorkspace", "uiConversation"],
      apply(ctx) {
        const nav = {
          page: (id) => {
            go({ id });
            ctx.layout.selectPanel(PANEL);
          },
          chat: (sessionId) => ctx.uiWorkspace.openSession(sessionId),
          /** laoshi's own board, at this requirement: it listens for this message (ui/web/board.ts). */
          board: (r) => {
            ctx.layout.selectPanel("laoshi");
            let tries = 0;
            const timer = setInterval(() => {
              const frame = document.querySelector('iframe[src^="/laoshi/"]');
              if (frame?.contentDocument?.readyState === "complete" && frame.contentWindow.location.pathname.startsWith("/laoshi")) {
                clearInterval(timer);
                setTimeout(() => frame.contentWindow.postMessage({ type: "laoshi:open-requirement", key: r.key, repo: r.repo, featureDir: r.featureDir }, location.origin), 300);
              } else if (++tries > 40) clearInterval(timer);
            }, 200);
          },
          agent: (m, childId) => childId && ctx.uiWorkspace.openSession({ parentSessionId: m.sessionId, childSessionId: childId, mode: "continuable" }),
        };
        const add = (name, options, component) => ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, component));
        add("sidebar.panellist", { id: PANEL, order: 14, label: () => "总管" }, NavIcon);
        add("main", { key: PANEL }, makePage(nav));
        for (const [key, words] of Object.entries(CALLS)) add("tool.call.toolview", { key }, makeRow(words));
        ctx.uiConversation.events.register(turnDefinition);
        add("conversation.chat.turnTail", { id: "dsh-steward", order: 15 }, makeCards(nav));
        add("conversation.input.dock", { id: "dsh-steward", order: -5 }, makeStrip(nav));
      },
    };
  },
});
