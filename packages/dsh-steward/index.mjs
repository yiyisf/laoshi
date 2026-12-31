// The steward on a dsh host: runs the engine (lib/engine.mjs), offers it to the steward preset's
// tools as the `steward` service (tools.mjs), and feeds the page (client.js) over /steward/api.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./lib/engine.mjs";
import { createGit } from "./lib/git.mjs";
import { createApi } from "./lib/api.mjs";
import { runCheck } from "./lib/checks.mjs";
import { createLaoshi } from "./lib/laoshi.mjs";
import { search } from "./lib/recap.mjs";
import { contractText, normalizeContracts, overlooked } from "./lib/contracts.mjs";
import { secretsIn } from "./lib/secrets.mjs";
import { createSettings, projectOf } from "./lib/settings.mjs";
import { createStore } from "./lib/store.mjs";
import { baseOf, checkSystem, childRepos, draftSystem, findSystem, mapHome, readMap, reposOf, saveSystem, SPECS } from "./lib/system.mjs";
import { buildTrace, describeCall, traceText } from "./lib/trace.mjs";
import { deliveryPlan, missionText, systemText, taskText } from "./lib/view.mjs";

export const name = "dsh-steward";
export const inject = ["agents", "subagents", "sessionController", "approval", "shell"];

/** Tools a worker must not have: the person talks to the steward only, and only the steward delegates. */
const WORKER_DENY = [
  ...["ask_user_question", "exit_plan_mode"], // talking to the person
  ...["subagent", "subagent_fork", "list_subagent_models", "list_agents", "send_message", "wait_agent", "interrupt_agent", "session_send_message", "workflow", "ralph"], // other agents
  ...["schedule_create", "schedule_edit", "schedule_list", "schedule_view", "create_goal", "update_goal", "get_goal"], // living on after the task
  ...["plugin_manager", "plugin_market", "cordis_inspect", "cordis_define", "cordis_run", "cordis_stop", "cordis_undefine"], // the host itself
  ...["mission_start", "mission_status", "mission_update", "mission_deliver", "mission_search", "system_map", "laoshi"],
];
const WRITE_TOOLS = ["write", "edit", "apply_patch"];
const LIVE = ["concurrency", "maxAgents", "reuseSessions", "notes", "maxRounds", "taskTimeoutMinutes", "stallMinutes", "checkTimeoutMinutes", "tokenBudget", "autoArchiveDays", "baseline", "links", "configDir"];

/**
 * @param {any} ctx
 * @param {{ home?: string } & Record<string, unknown>} config every setting of lib/settings.mjs, and where to keep data
 */
export function apply(ctx, config = {}) {
  const dshHome = process.env.DSH_HOME?.trim() ? path.resolve(process.env.DSH_HOME.trim()) : path.join(os.homedir(), ".dsh");
  const home = config.home ? path.resolve(config.home) : path.join(dshHome, "steward");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const logFile = path.join(home, "steward.log");
  const log = (o) => {
    try {
      fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...o })}\n`);
    } catch {}
  };
  const { home: _home, ...given } = config;
  const settings = createSettings({ file: path.join(home, "settings.json"), config: given, log });
  const store = createStore(home);
  if (store.damaged.length) log({ damaged: store.damaged });
  const timeout = () => AbortSignal.timeout(60_000);

  async function agentOf(sessionId) {
    const found = await ctx.sessionController.resolveAgent(sessionId);
    if ("error" in found) throw found.error;
    return found.agent;
  }

  /** Workers about to be created, by the id reserved for them: their tools are cut before their first step. */
  const reserved = new Map();
  /** Workers going on with an earlier session, by id: what to call with the result of this round. */
  const continued = new Map();
  /** Worker session → approval requests waiting for a person. */
  const approvals = new Map();

  ctx.on("agent/created", ({ agent }) => {
    for (const tool of reserved.get(agent.id) ?? []) {
      try {
        agent.ctx.tools.restrict({ deny: [tool] });
      } catch (e) {
        // Before dsh 0.3 naming a tool this profile does not have is an error. Any other error must
        // stop the worker: it would run with a tool it should not have.
        if (!/names unknown/.test(String(e?.message))) throw e;
      }
    }
  });

  // dsh announces the end of a continued agent to the chat it belongs to, and so wakes the steward with
  // the worker's whole last message. The engine already reads that; the steward hears what matters from it.
  // A message withdrawn as it arrives costs no model call; that the agent is briefly occupied at that
  // moment also keeps it from opening an empty turn, which would show as a blank row in the chat.
  ctx.on("agent/inbox/inserted", ({ agent, message }) => {
    if (message.source?.kind !== "subagent-settled" || !continued.has(message.source.senderSessionId)) return;
    agent.inbox.remove(message.id);
    try {
      if (agent.status === "idle") agent.runMaintenance(async () => {}).catch(() => {});
    } catch {} // occupied already: nothing opens a turn then either
  });
  ctx.on("subagent/end", (info) => {
    continued.get(info.id)?.({ stopReason: info.stopReason, text: textOf(info.lastAssistantMessage) });
    continued.delete(info.id);
  });
  const textOf = (blocks) => (blocks ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
  const denied = (role) => (role.writes ? WORKER_DENY : [...WORKER_DENY, ...WRITE_TOOLS]);

  const ports = {
    async spawn({ mission, role, label, prompt, cwd }) {
      const parent = await agentOf(mission.sessionId);
      const childId = crypto.randomUUID();
      const abort = new AbortController();
      reserved.set(childId, denied(role));
      try {
        const a = await ctx.subagents.startActivation({
          provider: "spawn",
          childId,
          label,
          parent,
          cwd,
          prompt: [{ type: "text", text: prompt }],
          agentPreset: role.preset ?? settings.value.workerPreset,
          ...(role.model ? { agentOptions: role.model } : {}),
          signal: abort.signal,
          delivery: "caller", // the engine reads the result; the steward hears only what matters
        });
        return {
          childId: a.childId,
          result: a.result.then((r) => ({ stopReason: r.stopReason, text: textOf(r.output), diagnostic: r.diagnostic })),
          dispose: () => a.dispose(),
        };
      } finally {
        reserved.delete(childId);
      }
    },

    /** Another round for an agent that has finished one: it keeps its session, directory, model and limits. */
    async resume({ mission, role, childId, prompt }) {
      const parent = await agentOf(mission.sessionId);
      if (ctx.agents.get(childId)) throw new Error("这个会话还开着"); // the person may be talking to it
      let end;
      const result = new Promise((resolve) => (end = resolve));
      continued.set(childId, end);
      reserved.set(childId, denied(role));
      try {
        await ctx.subagents.sendMessage(parent, childId, [{ type: "text", text: prompt }], { signal: timeout() });
      } catch (e) {
        continued.delete(childId);
        throw e;
      } finally {
        reserved.delete(childId);
      }
      return {
        childId,
        result,
        async dispose() {
          ctx.agents.get(childId)?.cancel({ kind: "parent" });
          if (continued.has(childId)) await Promise.race([result, new Promise((r) => setTimeout(r, 10_000))]);
        },
      };
    },

    /** A check runs in dsh's sandbox (lib/checks.mjs): commands come from a model, and run a worker's code. */
    async run({ mission, command, cwd, signal, timeoutMs, env }) {
      const policy = ctx.get("sandboxPolicy");
      let sandboxPolicy;
      if (policy) {
        // The chat's own mode, also when dsh has not loaded the chat since it started.
        const session = (await agentOf(mission.sessionId).catch(() => null))?.session;
        const { mode } = policy.resolve(session ? { session } : {});
        // A read-only chat still gets its checks: they write build output, inside the worktree only.
        sandboxPolicy = { mode: mode === "read-only" ? "workspace-write" : mode, workspaceRoot: cwd };
      }
      return runCheck(ctx, { command, cwd, signal, timeoutMs, sandboxPolicy, env });
    },

    async steer(mission, childId, text) {
      await ctx.subagents.sendMessage(await agentOf(mission.sessionId), childId, [{ type: "text", text }], { signal: timeout() });
    },

    async notify(sessionId, text) {
      const agent = await agentOf(sessionId);
      const message = Object.freeze({
        id: crypto.randomUUID(),
        role: "user",
        content: [{ type: "text", text: `[任务进展，由程序发出，不是用户说的话]\n${text}` }],
        source: { kind: "agent-message", form: "relay", senderSessionId: sessionId },
      });
      agent.steer(message);
    },

    /** The person's words, said from the page instead of the composer. */
    async say(sessionId, text) {
      await ctx.sessionController.prompt({ requestId: `steward-${crypto.randomUUID()}`, sessionId, mode: "queue", content: [{ type: "text", text }] }, timeout());
    },

    async usage(childId, above = 0) {
      let found = null;
      // The session list is written shortly after a session ends.
      for (let i = 0; i < 4; i++) {
        const { items } = await ctx.sessionController.list({}, timeout());
        const u = items.find((x) => x.sessionId === childId)?.projections?.values?.tokenUsage;
        if (u) found = { fresh: (u.uncachedInputTokens ?? 0) + (u.outputTokens ?? 0) + (u.cacheWriteTokens ?? 0), cached: u.cacheReadTokens ?? 0 };
        if (found?.fresh > above) return found;
        await new Promise((r) => setTimeout(r, 250 * (i + 1)));
      }
      return found;
    },
  };

  const engine = new Engine({
    store,
    git: createGit({ noHooksDir: path.join(home, "no-hooks") }),
    ports,
    roles: settings.value.roles,
    log,
    config: Object.fromEntries(LIVE.map((k) => [k, settings.value[k]])),
  });
  // Changes on the page apply to the next step; what is running finishes as it began.
  settings.onChange((v) => {
    engine.roles = v.roles;
    for (const k of LIVE) engine.config[k] = v[k];
    engine.sweep();
    engine.pump();
  });

  const laoshi = createLaoshi({
    dshHome,
    home,
    log,
    enabled: () => settings.value.laoshi !== false,
    notify: (sessionId, text) => ports.notify(sessionId, text),
    async openChat(cwd, text) {
      const { sessionId } = await ctx.sessionController.create({ cwd });
      await ports.say(sessionId, text);
      return sessionId;
    },
  });

  // ---- looking into an agent's session, without waking it

  /** One round of a session: `t` and `a` say which, since several may share one. */
  async function traceOf(parentSessionId, t, a) {
    const childSessionId = a.childId;
    const request = { address: { kind: "subagent", parentSessionId, childSessionId, mode: "continuable" }, maxMessages: 1000 };
    const page = await (ctx.sessionController.events ?? ctx.sessionController.page).call(ctx.sessionController, request, timeout());
    const next = t.attempts.slice(t.attempts.indexOf(a) + 1).find((x) => x.childId === childSessionId);
    return buildTrace(page.records.filter((r) => r.type === "event").map((r) => r.event), { from: t.attempts.find((x) => x.childId === childSessionId) === a ? undefined : Date.parse(a.startedAt), to: next && Date.parse(next.startedAt) });
  }

  async function models() {
    const llm = ctx.get("llm");
    if (!llm) return [];
    const out = [];
    for (const p of llm.listProviders()) {
      const list = await Promise.race([Promise.resolve(llm.listModels(p.id)).catch(() => []), new Promise((r) => setTimeout(r, 4000, []))]);
      for (const m of list) out.push({ provider: p.id, providerName: p.name ?? p.id, model: m.id, name: m.name ?? m.id });
    }
    return out;
  }

  /** What would go wrong later, found now. */
  async function health() {
    const { roles, projects } = settings.value;
    const known = await models();
    const out = [];
    const say = (ok, name, text) => out.push({ ok, name, text });
    if (settings.damaged) say(false, "本机设置", "settings.json 读不出来，现在没有生效；再次保存会另存旧文件并覆盖它");
    for (const [id, r] of Object.entries(roles)) {
      if (!r.model) continue;
      const found = known.some((m) => m.provider === r.model.provider && m.model === r.model.model);
      const listed = known.some((m) => m.provider === r.model.provider);
      if (!found) say(false, `角色“${r.name}”`, listed ? `${r.model.provider} 里没有模型 ${r.model.model}` : `没有连接 ${r.model.provider}`);
    }
    for (const [id, p] of Object.entries(projects)) {
      if (!fs.existsSync(p.path)) say(false, `项目“${id}”`, `目录不存在：${p.path}`);
      else if (!(await engine.git.inspect(p.path)) && childRepos(p.path).length) {
        try {
          const at = findSystem(p.path);
          say(at ? true : null, `项目“${id}”`, at ? `系统地图里有 ${Object.keys(at.repos).length} 个仓库` : `下面有 ${childRepos(p.path).length} 个仓库，还没有系统地图。可以让总管扫描并生成`);
        } catch (e) {
          say(false, `项目“${id}”`, e.message);
        }
      } else if (!(await engine.git.inspect(p.path))) say(false, `项目“${id}”`, "不是 git 仓库（或还没有提交），任务会直接在目录里改动，没有隔离和评审");
      else {
        try {
          projectOf(p.path, projects);
        } catch (e) {
          say(false, `项目“${id}”`, e.message);
        }
      }
    }
    if (!out.length) say(true, "设置", known.length ? "角色的模型和项目目录都可以用" : "没有发现问题");
    if (settings.value.laoshi !== false) say(laoshi.available() ? !laoshi.cached().error : null, "laoshi", laoshi.available() ? (laoshi.cached().error ?? "已连接，需求会显示在总览里") : "这个 dsh 没有装 laoshi 插件，不影响其他功能");
    return out;
  }

  const page = createApi({ engine, store, settings, laoshi, ports, approvals, trace: traceOf, models, health });

  // ---- what a worker is doing right now

  ctx.on("agent/assistant-stream", ({ agent }) => engine.alive(agent.id));
  ctx.on("tools/execute", async (exec, next) => {
    const id = exec.agent?.id;
    if (!id || !engine.activity.has(id)) return next();
    engine.alive(id, { running: 1 });
    try {
      return await next();
    } finally {
      engine.alive(id, { running: -1 });
    }
  });
  ctx.on("tools/result", (exec) => {
    const id = exec.agent?.id;
    if (id && engine.activity.has(id)) engine.noteActivity(id, describeCall(exec));
  });

  let approvalSeq = 0;
  ctx.on(
    "approval/request",
    async (req, next) => {
      const id = req.agent?.id;
      const owner = id && engine.owner(id);
      if (!owner) return next();
      const item = { id: ++approvalSeq, text: [req.toolName, req.reason].filter(Boolean).join("：").slice(0, 400) };
      approvals.set(id, [...(approvals.get(id) ?? []), item]);
      engine.alive(id, { waiting: 1 });
      engine.changed(owner.mission);
      try {
        return await next(); // the person answers, in dsh's own dialog
      } finally {
        const rest = approvals.get(id).filter((a) => a !== item);
        if (rest.length) approvals.set(id, rest);
        else approvals.delete(id);
        engine.alive(id, { waiting: -1 });
        engine.changed(owner.mission);
      }
    },
    { prepend: true },
  );

  // ---- the service behind the steward's tools

  const { view } = page;
  /** A chat sees and changes only its own missions. */
  const own = (agent, id) => {
    const mine = engine.list(agent.id);
    if (!id) {
      const open = mine.filter((m) => !["finished", "delivered", "cancelled"].includes(m.status));
      if (open.length === 1) return open[0];
      if (mine.length === 1) return mine[0];
      throw new Error(mine.length ? `要写明 mission，这个对话里有：${mine.map((m) => `${m.id}（${m.title}）`).join("、")}` : "这个对话还没有任务单");
    }
    const m = mine.find((x) => x.id === id);
    if (!m) throw new Error(`这个对话里没有任务单 ${id}`);
    return m;
  };
  const cwdOf = (agent) => ctx.get("workingDirectory")?.get(agent.session) ?? agent.session.header.cwd ?? process.cwd();

  const directoryOf = (exec, args) => {
    if (!args.project) return cwdOf(exec.agent);
    const { projects } = settings.value;
    if (!projects[args.project]) throw new Error(`没有登记名为 ${args.project} 的项目，可用：${Object.keys(projects).join("、") || "（无）"}`);
    return projects[args.project].path;
  };

  /** The repositories of one change, each with the branch it starts from and its own rules. */
  async function joint(directory, { repos: wanted, tasks, unaffected, services: starting, checks }) {
    // Only looking: nothing is agreed on, branched or merged, so nothing of that has to be settled first.
    const looking = (Array.isArray(tasks) ? tasks : []).every((t) => engine.roles[t?.role ?? "builder"]?.writes === false);
    const { system, repos } = reposOf(directory);
    const problems = [];
    const out = await Promise.all(wanted.map(async (w) => {
      const r = repos[w?.name];
      if (!r) return void problems.push(`没有名为 ${w?.name} 的仓库，可用：${Object.keys(repos).join("、") || "（无）"}`);
      let base = typeof w.base === "string" ? w.base.trim() : "";
      if (!base) {
        const known = await baseOf(engine.git, r);
        base = known.choice;
        if (!base && !looking) return void problems.push(`${r.name}：${r.base ? `基线规则是 ${r.base}，对得上的有` : "没有规定从哪条分支开始，可能是"} ${known.options.join("、") || "（没有找到）"}。请让用户选定，再写在 base 里`);
      }
      const own = projectOf(r.path, settings.value.projects);
      const checks = [...new Set([...r.checks, ...own.checks])];
      const taskChecks = [...new Set([...r.taskChecks, ...own.taskChecks])];
      const extra = (Array.isArray(w.checks) ? w.checks : []).map((c) => String(c).trim()).filter(Boolean);
      return { name: r.name, path: r.path, role: r.role, baseBranch: base, protected: r.protected, commit: r.commit, deliver: r.deliver, provides: r.provides, consumes: r.consumes, conventions: [r.notes, own.notes].filter(Boolean).join("\n\n"), checks: [...new Set([...checks, ...extra])], taskChecks, standing: [...checks, ...taskChecks], ...(r.run ? { run: r.run } : {}) };
    }));
    const names = wanted.map((w) => w?.name);
    if (new Set(names).size !== names.length) problems.push("repos 里有重复的仓库");
    const missed = looking ? [] : overlooked({ system: repos, repos: names, tasks: Array.isArray(tasks) ? tasks : [], unaffected });
    for (const x of missed.filter((x) => x.sure)) problems.push(`${x.name} 用到 ${x.of} 的 ${x.uses}，但没有交代它：要改或要验证就写进 repos，不受影响就写进 unaffected 并说明依据`);
    if (problems.length) throw new Error(`还不能开始：\n- ${problems.join("\n- ")}`);
    const services = [...new Set((Array.isArray(starting) ? starting : []).map(String))];
    const plan = [];
    const accepted = [];
    if (services.length) {
      if (!Array.isArray(checks) || !checks.length) throw new Error("写了 services 就要写 checks：启动以后用什么命令验证");
      for (const n of services) {
        const r = out.find((x) => x.name === n);
        if (!r) problems.push(`services 里的 ${n} 不在 repos 里`);
        else if (!r.run) problems.push(`${n}：地图里没有写怎么启动（run）`);
        else {
          const from = await engine.startOf(r);
          if (!from) continue; // the branch is missing: said when the mission starts
          const s = await engine.survey(r, from);
          problems.push(...s.missing);
          accepted.push(...s.dangers);
          plan.push(`${n}（服务名 ${s.service}）${s.config.length ? `：用到 ${s.config.map((c) => c.from).join("、")}` : ""}${r.run.env.length ? `；环境变量 ${r.run.env.join("、")}` : ""}${s.listeners.length ? `；不消费 ${s.listeners.map((l) => l.topic).join("、")} 的消息` : ""}`);
        }
      }
      if (problems.length) throw new Error(`还不能开始：\n- ${problems.join("\n- ")}`);
    }
    const specs = repos[SPECS] ?? (childRepos(path.dirname(out[0].path)).map((p) => ({ name: SPECS, path: p })).find((r) => path.basename(r.path) === SPECS));
    return { services, plan, accepted, project: { name: system?.name ?? path.basename(directory) }, repos: out, specs: specs && { name: SPECS, path: specs.path }, guessed: missed.filter((x) => !x.sure) };
  }

  /** What workers have noted about the repositories of this chat, where the files are still the same. */
  async function findings(exec, query) {
    if (!settings.value.notes) return "";
    const directory = cwdOf(exec.agent);
    const here = await engine.git.inspect(directory);
    const out = [];
    for (const dir of here ? [here.root] : childRepos(directory).slice(0, 30)) {
      const at = here ?? (await engine.git.inspect(dir));
      const notes = at ? await engine.notes.recall(at.root, at.head, { about: String(query ?? ""), room: here ? 3000 : 1000 }) : [];
      if (notes.length) out.push(`${path.basename(at.root)}：\n${notes.map((n) => `- ${n.where}：${n.what}`).join("\n")}`);
    }
    return out.length ? `以前的执行者在这些文件里查清的情况，文件到现在没有变过：\n\n${out.join("\n\n")}` : "";
  }

  const service = {
    get roles() {
      return engine.roles;
    },
    get projects() {
      return settings.value.projects;
    },
    laoshi,
    async start(exec, args) {
      const directory = directoryOf(exec, args);
      const several = Array.isArray(args.repos) && args.repos.length ? await joint(directory, args) : null;
      if (!several && childRepos(directory).length && !(await engine.git.inspect(directory))) throw new Error(`${directory} 下面有几个仓库（${childRepos(directory).map((d) => path.basename(d)).join("、")}）。请在 repos 里写明这次要改哪些，并给每个任务写 repo`);
      const contracts = several ? normalizeContracts(args.contracts, several.repos.map((r) => r.name)) : [];
      // dsh's dialog runs lines together, so each item carries its own mark.
      const running = several?.plan.length ? `【联合检查】最后会在这台机器上启动这些服务，它们会连接你配置的开发环境，不注册到注册中心，不执行数据库脚本。\n\n${several.plan.map((x, i) => `【服务 ${i + 1}】${x}。`).join("\n")}${several.accepted.length ? `\n\n下面这些程序拦不住，请确认可以接受。\n\n${several.accepted.map((x, i) => `【留意 ${i + 1}】${x}。`).join("\n")}` : ""}` : "";
      if (contracts.length || running) {
        const outcome = await ctx.approval.request({ agent: exec.agent, toolName: "mission_start", callId: exec.callId, reason: [contracts.length ? `按下面的约定开始“${args.title}”：\n\n${contracts.map((c, i) => `【${i + 1}】${contractText(c)}`).join("\n\n")}` : `开始“${args.title}”`, running].filter(Boolean).join("\n\n"), signal: exec.signal });
        if (outcome !== "allowed-once") return { mission: "", text: "用户没有同意，没有开始，也没有建任何分支。请问用户要改什么。" };
      }
      const m = await engine.start({ contracts, services: several?.services, stepChecks: several?.services.length ? args.step_checks : [], accepted: several?.accepted, specs: several?.specs, unaffected: several ? args.unaffected : undefined, repos: several?.repos, branch: args.branch, sessionId: exec.agent.id, callId: exec.callId, directory, title: args.title, goal: args.goal, tasks: args.tasks, checks: args.checks, priority: args.priority, after: args.after, project: several?.project ?? projectOf(directory, settings.value.projects) });
      const notes = [missionText(view(m)), m.status === "queued" ? "已经排队，前一份合并后会自动开始。" : "已经在后台开始。需要决定、卡住或全部完成时会通知你，不用反复查询。"];
      if (m.dirtyAtStart) notes.push(`注意：仓库里有 ${m.dirtyAtStart} 处没提交的改动，执行者看不到它们；要合并时也需要先处理。请告诉用户。`);
      if (several?.guessed.length) notes.push(`地图里推断这些仓库也用到了，还没有交代，请核对：${several.guessed.map((x) => `${x.name}（${x.of} 的 ${x.uses}）`).join("、")}`);
      const dirty = (m.repos ?? []).filter((r) => r.dirtyAtStart);
      if (dirty.length) notes.push(`注意：${dirty.map((r) => `${r.name} 有 ${r.dirtyAtStart} 处`).join("，")}没提交的改动，不会带进这次变更。请告诉用户。`);
      const noted = (m.repos ?? []).filter((r) => r.notes?.length);
      if (noted.length) notes.push(`注意，请告诉用户：\n${noted.map((r) => `- ${r.name}：${r.notes.join("；")}`).join("\n")}`);
      if (m.kind === "plain") notes.push("注意：这个目录不是 git 仓库，执行者会直接在目录里改动，没有隔离、独立评审和合并确认。请告诉用户。");
      return { mission: m.id, text: notes.join("\n\n") };
    },
    async status(exec, args) {
      if (args.task && args.step) {
        const m = own(exec.agent, args.mission);
        const t = engine.task(m, args.task);
        const a = t.attempts[args.step - 1];
        if (!a) throw new Error(`任务 ${t.id} 只有 ${t.attempts.length} 个步骤`);
        const head = `${t.title}，步骤 ${args.step}：${engine.roles[a.role]?.name ?? { check: "检查", merge: "合并" }[a.role] ?? a.role}，第 ${a.round} 轮，${a.outcome ?? "进行中"}`;
        const body = a.childId ? traceText(await traceOf(m.sessionId, t, a)) : (a.checks ?? []).map((c) => `\`${c.command}\` ${c.ok ? "通过" : `失败，退出码 ${c.code}`}\n${c.tail}`).join("\n\n") || "程序执行的步骤，没有更多记录";
        return { mission: m.id, text: `${head}\n\n${body}` };
      }
      if (!args.mission && !args.task && engine.list(exec.agent.id).length !== 1) {
        const all = engine.list(exec.agent.id);
        return { mission: "", text: all.length ? all.slice(0, 10).map((m) => missionText(view(m))).join("\n\n") : "这个对话还没有任务单。" };
      }
      const m = own(exec.agent, args.mission);
      return { mission: m.id, text: args.task ? taskText(view(m), args.task, store.readReport(m, args.task)) : missionText(view(m)) };
    },
    async update(exec, args) {
      const m = own(exec.agent, args.mission);
      const need = (key) => {
        if (typeof args[key] !== "string" || !args[key].trim()) throw new Error(`action 为 ${args.action} 时要写 ${key}`);
        return args[key].trim();
      };
      let extra = "";
      if (args.action === "add_tasks") engine.addTasks(m.id, args.tasks);
      else if (args.action === "retry") engine.retry(m.id, need("task"), args.message ?? "");
      else if (args.action === "message") await engine.message(m.id, need("task"), need("message"));
      else if (args.action === "cancel_task") extra = `已取消：${(await engine.cancelTask(m.id, need("task"))).cancelled.join("、")}`;
      else if (args.action === "pause") engine.pause(m.id);
      else if (args.action === "resume") engine.resume(m.id);
      else if (args.action === "recheck") {
        const asks = [];
        for (const r of (m.repos ?? []).filter((x) => m.services?.includes(x.name))) asks.push(...(await engine.survey(r, r.at)).dangers.filter((d) => !m.accepted.includes(d)));
        if (asks.length) {
          const outcome = await ctx.approval.request({ agent: exec.agent, toolName: "mission_update", callId: exec.callId, reason: `重新检查“${m.title}”会在这台机器上启动服务。改动后的代码里多了这些程序拦不住的情况。\n\n${asks.map((x, i) => `【留意 ${i + 1}】${x}。`).join("\n")}`, signal: exec.signal });
          if (outcome !== "allowed-once") return { mission: m.id, text: "用户没有同意，没有启动服务，也没有重新检查。" };
        }
        engine.recheck(m.id, asks);
      } else if (args.action === "cancel_mission") await engine.cancel(m.id);
      else if (args.action === "set_priority") engine.setPriority(m.id, need("priority"));
      else if (args.action === "archive") engine.archive(m.id);
      else if (args.action === "change_contract") {
        const [c] = normalizeContracts([args.contract], (m.repos ?? []).map((r) => r.name));
        const outcome = await ctx.approval.request({ agent: exec.agent, toolName: "mission_update", callId: exec.callId, reason: `修改“${m.title}”的约定：\n\n${contractText(c)}`, signal: exec.signal });
        if (outcome !== "allowed-once") return { mission: m.id, text: "用户没有同意，约定没有改。" };
        const done = await engine.changeContract(m.id, c);
        extra = done.length ? `约定已改。这些任务是按原来的约定做的，请用 add_tasks 安排修改：${done.map((t) => `${t.id}（${t.repo}）`).join("、")}` : "约定已改，正在做的任务已经收到。";
      } else if (args.action === "check_merged") await engine.checkMerged(m.id);
      else if (args.action === "mark_merged") await engine.markMerged(m.id, need("repo"));
      else throw new Error(`没有 action ${args.action}`);
      return { mission: m.id, text: [extra, missionText(view(m))].filter(Boolean).join("\n\n") };
    },
    /** Every chat's missions, to read only: how something was done before. */
    async search(exec, args) {
      const found = search(engine.list(), args.query);
      const text = found.slice(0, 8).map((m) => `${missionText(view(m)).slice(0, 1500)}\n时间：${m.createdAt.slice(0, 10)}；项目：${m.project ?? path.basename(m.directory)}${m.deliveredCommit ? `；提交 ${m.deliveredCommit.slice(0, 10)}` : ""}`);
      const facts = await findings(exec, args.query).catch(() => "");
      return { mission: "", text: [found.length ? `找到 ${found.length} 份${found.length > 8 ? "，列出最近 8 份" : ""}：\n\n${text.join("\n\n")}` : "没有找到相关的任务单。", facts].filter(Boolean).join("\n\n") };
    },
    async requirement(exec, args) {
      const say = (text) => ({ mission: "", text });
      const need = (key) => {
        if (typeof args[key] !== "string" || !args[key].trim()) throw new Error(`action 为 ${args.action} 时要写 ${key}`);
        return args[key].trim();
      };
      const line = (r) => `- ${r.title}（key：${r.key}，项目 ${r.project}）：${r.stage}${r.running ? `，正在${r.now ?? "运行"}` : ""}${r.waiting?.questions.length ? `\n  等用户回答：${r.waiting.questions.join("；")}` : r.waiting?.reason ? `\n  原因：${r.waiting.reason}` : ""}`;
      if (args.action === "list") {
        const items = await laoshi.list({ maxAge: 3000 });
        const aligning = laoshi.handoffs.filter((h) => !h.key).slice(-5).map((h) => `- ${h.title}：已交给 laoshi，在它自己的对话里对齐`);
        return say([...items.map(line), ...aligning].join("\n") || "laoshi 里没有进行中的需求。");
      }
      if (args.action === "start") {
        await laoshi.begin({ directory: directoryOf(exec, args), text: need("text"), title: args.title, from: exec.agent.id });
        return say("已经新开了一个 laoshi 对话，它会和用户逐项对齐需求。请告诉用户：在左侧对话列表或“总管”页里打开它，回答它的问题。需要用户处理或做完时会通知你。");
      }
      const r = await laoshi.find(need("key"));
      if (args.action === "detail") {
        const d = await laoshi.detail(r.key);
        const doc = d.files?.includes("report.md") ? "report.md" : d.files?.includes("spec.md") ? "spec.md" : null;
        const content = doc ? (await laoshi.document(r.key, doc)).content : "";
        return say([line(r), `文档：${(d.files ?? []).join("、")}`, ...(d.steps ?? []).slice(-12).map((s) => `- ${s.title}：${s.result ?? s.outcome ?? "进行中"}`), doc ? `\n${doc}：\n${content.slice(0, 12_000)}` : ""].join("\n"));
      }
      if (args.action === "approve") {
        const outcome = await ctx.approval.request({ agent: exec.agent, toolName: "laoshi", callId: exec.callId, reason: `确认需求“${r.title}”的方案，laoshi 会开始开发`, signal: exec.signal });
        if (outcome !== "allowed-once") return say("用户没有确认方案。请用户在需求看板里看过方案后再决定。");
      }
      return say(await laoshi.run(r.key, args.action, args.text));
    },
    /** The map of the repositories that are changed together: read it, draft it, save it. */
    async system(exec, args) {
      const say = (text) => ({ mission: "", text });
      const at = directoryOf(exec, args);
      const known = findSystem(at);
      const dir = known?.root ?? (childRepos(at).length ? path.resolve(at) : path.dirname(path.resolve((await engine.git.inspect(at))?.root ?? at)));
      const home = mapHome(dir);
      if (args.action === "show") {
        const { system, repos } = reposOf(at);
        if (!Object.keys(repos).length) return say(`${dir} 下面没有找到 git 仓库。`);
        const bases = await Promise.all(Object.values(repos).map((r) => baseOf(engine.git, r).catch((e) => ({ options: [], error: e.message }))));
        return say(systemText(system, Object.values(repos), bases));
      }
      if (args.action === "scan") {
        const { map, notes } = await draftSystem(engine.git, dir, readMap(known, home), home);
        return say(`${known ? "在现有地图上补充的" : ""}草稿，还没有保存。构建文件里写明的是事实；带 "sure": false 的是按名字或代码推断的，要请用户确认。\n\n\`\`\`json\n${JSON.stringify(map, null, 2)}\n\`\`\`${notes.length ? `\n\n还发现：\n- ${notes.join("\n- ")}` : ""}`);
      }
      if (args.action !== "save") throw new Error(`没有 action ${args.action}`);
      const map = typeof args.map === "string" ? JSON.parse(args.map) : args.map;
      const had = Object.keys(known?.repos ?? {});
      const has = Object.keys(map?.repos ?? {});
      const changes = [`${has.length} 个仓库：${has.join("、")}`, had.some((n) => !has.includes(n)) && `去掉了 ${had.filter((n) => !has.includes(n)).join("、")}`].filter(Boolean).join("；");
      checkSystem(map, home);
      const secrets = secretsIn(JSON.stringify(map, null, 2), { strict: true });
      if (secrets.length) throw new Error(`地图里有${[...new Set(secrets.map(([, k]) => k))].join("、")}，不能明文保存。请改成配置项的名字`);
      const outcome = await ctx.approval.request({ agent: exec.agent, toolName: "system_map", callId: exec.callId, reason: `${had.length ? "更新" : "保存"}系统地图到 ${path.join(home, ".laoshi", "system.json")}。${changes}`, signal: exec.signal });
      if (outcome !== "allowed-once") return say("用户没有同意，地图没有保存。");
      return say(`已保存：${saveSystem(home, map)}${home === dir ? "" : `。它在项目资料库 ${SPECS} 里，还没有提交，请告诉用户提交后同事才能用到`}`);
    },
    /** Merging into the person's branch is the one step the program itself asks the person about. */
    async deliver(exec, args) {
      const m = own(exec.agent, args.mission);
      const problem = await engine.deliverable(m.id);
      if (problem) throw new Error(problem);
      const outcome = await ctx.approval.request({
        agent: exec.agent,
        toolName: "mission_deliver",
        callId: exec.callId,
        reason: m.repos ? `交付“${m.title}”，按这个顺序：\n${deliveryPlan(m)}` : `把“${m.title}”的改动合并到 ${m.baseBranch}：${m.stat.files} 个文件，+${m.stat.add} -${m.stat.del}`,
        signal: exec.signal,
      });
      if (outcome !== "allowed-once") {
        const never = ctx.approval.effectivePolicy?.(exec.agent.session) === "never";
        return { mission: m.id, text: `没有合并：${never ? "这个对话设为不询问用户，程序不能替用户决定。请用户换成会询问的权限模式，或在任务页上操作" : "用户没有批准"}。${m.repos ? `改动仍在各仓库的本地分支 ${m.workBranch} 上。` : `需要的话用户可以自己执行 \`git merge --no-ff ${m.branch}\`。改动仍在这个分支上。`}` };
      }
      await engine.deliver(m.id);
      if (m.repos) return { mission: m.id, text: `${missionText(view(m))}\n\n${m.status === "merging" ? "请告诉用户按上面的顺序到代码平台上建合并请求并合并。程序每 5 分钟核对一次，全部合并后会通知你；用户说合好了，就用 check_merged 马上核对。" : ""}` };
      return { mission: m.id, text: `已合并到 ${m.baseBranch}，提交 ${m.deliveredCommit.slice(0, 10)}。没有推送。` };
    },
  };
  ctx.provide("steward", service);

  ctx.inject(["webServer"], (scope) => void page.mount(scope));

  // Once the host has settled: spawning needs the chat's agent, its preset and the model providers.
  const start = setTimeout(() => engine.recover(), 3_000);
  const timers = [setInterval(() => engine.sweep(), 3_600_000), setInterval(() => engine.followMerges().catch((e) => log({ merges: String(e?.message ?? e) })), 300_000), setInterval(() => laoshi.follow().catch((e) => log({ laoshi: String(e?.message ?? e) })), 60_000)];
  for (const t of timers) t.unref?.();
  ctx.effect(() => async () => {
    clearTimeout(start);
    timers.forEach(clearInterval);
    laoshi.close();
    await engine.close();
  });
  log({ started: true, missions: store.missions.size });
}
