// The engine's runtime for the DeepSeek Harness (dsh), M4b prototype (docs/design/dsh-adapter.md).
// Everything goes through laoshi's dsh plugin (adapters/dsh/plugin) over its local socket; the
// engine never calls dsh's /api (ADR 0008: the plugin calls on the engine's behalf).
//
// Worktrees and services are laoshi's builtin ones (engine/src/builtin, laoshi M2b): the methods
// below are placeholders the runtime layer replaces. Each role can run on its own dsh model
// (stepModel). Not yet: provider quota, platform agent profiles, browser capabilities.
import fs from "node:fs";
import net from "node:net";
import type { RunningTool } from "../../engine/src/scan-guard.js";
import type { ToolCall } from "../../engine/src/danger-guard.js";
import { samePath } from "../../engine/src/paths.js";
import type { AgentProfile } from "../../engine/src/config.js";
import type { AgentRuntime, RuntimeFactory, StepAgent, WaitOutcome } from "../../engine/src/runtime.js";
import { localTimeZone } from "../../engine/src/schedule-time.js";
import type { AgentUsage } from "../../engine/src/usage.js";
import { channelPaths, dshHome } from "./plugin/channel.mjs";

/** One call to the plugin. */
export type PluginCall = <T = Record<string, unknown>>(method: string, params?: Record<string, unknown>) => Promise<T>;

export class PluginUnavailableError extends Error {}

/** A client for the plugin's socket: one connection per call, newline-delimited JSON. */
export function pluginClient(env: NodeJS.ProcessEnv = process.env, timeoutMs = 60_000): PluginCall {
  const paths = channelPaths(dshHome(env));
  let count = 0;
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      let token: string;
      try {
        token = fs.readFileSync(paths.token, "utf8").trim();
      } catch {
        reject(new PluginUnavailableError(`没有找到 laoshi 的 dsh 插件（${paths.token} 不存在）：请确认 dsh 已启动，并已安装、挂载 laoshi-dsh-plugin`));
        return;
      }
      const socket = net.connect(paths.socket);
      let buffer = "";
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`laoshi 的 dsh 插件没有在 ${timeoutMs / 1000} 秒内回应（${method}）`));
      }, timeoutMs);
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        buffer += chunk;
        const nl = buffer.indexOf("\n");
        if (nl < 0) return;
        clearTimeout(timer);
        socket.end();
        const reply = JSON.parse(buffer.slice(0, nl)) as { ok: boolean; result?: unknown; error?: string };
        if (reply.ok) resolve(reply.result as never);
        else reject(new Error(`dsh 插件：${reply.error}`));
      });
      socket.on("close", () => {
        clearTimeout(timer);
        reject(new PluginUnavailableError(`laoshi 的 dsh 插件没有回应就断开了（${method}）：dsh 可能正在退出或重启`)); // no effect once answered
      });
      socket.on("error", (e) => {
        clearTimeout(timer);
        reject(new PluginUnavailableError(`连不上 laoshi 的 dsh 插件（${paths.socket}）：${e.message}。请确认 dsh 正在运行`));
      });
      socket.write(`${JSON.stringify({ id: ++count, token, method, params })}\n`);
    });
}

interface Status {
  exists: boolean;
  running?: boolean;
  pendingPermissions?: Array<{ id: string; title: string }>;
  usage?: { uncachedInputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } | null;
  error?: string | null;
  /** From `wait`: still working when the time was up. */
  timedOut?: boolean;
  /** From `wait`, once the session stopped working. */
  lastMessage?: string | null;
}

/** dsh's token usage in the engine's terms. */
export function toAgentUsage(u: Status["usage"]): AgentUsage | null {
  if (!u) return null;
  const cached = u.cacheReadTokens ?? 0;
  return { inputTokens: (u.uncachedInputTokens ?? 0) + cached + (u.cacheWriteTokens ?? 0), cachedInputTokens: cached, outputTokens: u.outputTokens ?? 0 };
}

/** laoshi's "use the chat's model" for a role on dsh (what the installer writes). */
export const CHAT_MODEL = "dsh/chat-model";

/** A provider route and its models, as the plugin lists them. */
export interface DshModels {
  providers: Array<{ provider: string; name: string; models: Array<{ id: string; name: string }> }>;
}

/**
 * The model a role's settings ask for on dsh: provider "<dsh provider route>/<model id>", reasoning
 * effort from thinkingOptionId. Null for the chat's own model (CHAT_MODEL, or no provider).
 */
export function stepModel(profile: AgentProfile | undefined): { provider: string; model: string; reasoningEffort?: string } | null {
  const route = profile?.provider?.trim();
  if (!route || route === CHAT_MODEL) return null;
  const slash = route.indexOf("/");
  if (slash <= 0 || slash === route.length - 1) return null;
  return { provider: route.slice(0, slash), model: route.slice(slash + 1), ...(profile?.thinkingOptionId ? { reasoningEffort: profile.thinkingOptionId } : {}) };
}

/** Schedule IDs carry the session, which the plugin needs to cancel them. */
const scheduleId = (sessionId: string, id: string) => `dsh:${sessionId}/${id}`;
function parseScheduleId(id: string): { sessionId: string; id: string } | null {
  const m = /^dsh:([^/]+)\/(.+)$/.exec(id);
  return m ? { sessionId: m[1], id: m[2] } : null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * O-S2: how long to wait before the n-th (0-based) status check of one wait: `pollMs` at first,
 * then 1.5 times longer each time, up to 5 times `pollMs` (1 s → 5 s by default). Only with a
 * plugin from before `wait` (0.5.0-beta.3 and earlier, still running until dsh restarts).
 */
export function pollDelay(pollMs: number, n: number): number {
  return Math.round(Math.min(pollMs * 5, pollMs * 1.5 ** n));
}

/** One `wait` call asks for at most this long: well within the client's own limit (60 seconds). */
const WAIT_CALL_MS = 45_000;

export function createRuntimeWithClient(call: PluginCall, log: (message: string) => void, pollMs = 1000): AgentRuntime {
  let pushes = true;
  /** The step's state when it stops working or needs an approval, or when `ms` have passed. */
  const next = async (sessionId: string, ms: number, polls: number): Promise<Status> => {
    if (pushes) {
      try {
        return await call<Status>("wait", { sessionId, timeoutMs: Math.min(ms, WAIT_CALL_MS) });
      } catch (error) {
        if (!/unknown method wait/.test((error as Error).message)) throw error;
        pushes = false;
        log("dsh 里运行的 laoshi 插件还是旧版本，暂时用定时查询等待步骤；重启 dsh 后开销更小、反应更快");
      }
    }
    if (polls > 0) await sleep(Math.min(pollDelay(pollMs, polls - 1), ms));
    return call<Status>("status", { sessionId });
  };

  const stepAgent = (id: string): StepAgent => ({
    id,
    async wait(timeoutMs: number): Promise<WaitOutcome> {
      const deadline = Date.now() + timeoutMs;
      for (let n = 0; ; n++) {
        const s = await next(id, Math.max(0, deadline - Date.now()), n);
        const base = { error: null, lastMessage: null, pendingPermissions: [], usage: toAgentUsage(s.usage) };
        if (!s.exists) return { ...base, status: "error", error: `dsh 中找不到会话 ${id}` };
        if (s.pendingPermissions?.length) return { ...base, status: "permission", pendingPermissions: s.pendingPermissions };
        if (!s.running) {
          const text = s.lastMessage !== undefined ? s.lastMessage : (await call<{ text: string | null }>("lastMessage", { sessionId: id }).catch(() => ({ text: null }))).text;
          if (s.error) return { ...base, lastMessage: text, status: "error", error: s.error };
          return { ...base, lastMessage: text, status: "idle" };
        }
        if (Date.now() >= deadline) return { ...base, status: "timeout" };
      }
    },
    async followUp(text: string): Promise<void> {
      await call("prompt", { sessionId: id, text });
    },
    async archive(): Promise<void> {
      // dsh keeps step agents in the chat's list of child agents; nothing to archive.
    },
  });

  const toolCalls = async (agentId: string): Promise<ToolCall[] | null> =>
    (await call<{ calls: ToolCall[] }>("toolCalls", { sessionId: agentId }).catch(() => null))?.calls ?? null;

  return {
    async verifyOrigin(agentId, cwd) {
      const s = await call<{ exists: boolean; cwd?: string | null }>("session", { sessionId: agentId });
      if (!s.exists) throw new Error(`dsh 中找不到发起流水线的对话 ${agentId}（可能已被删除）。`);
      const real = (p: string) => (fs.existsSync(p) ? fs.realpathSync(p) : p);
      if (s.cwd && !samePath(real(s.cwd), real(cwd))) {
        throw new Error(`发起流水线的对话的工作目录是 ${s.cwd}，与仓库目录 ${cwd} 不一致：请在项目目录的对话中发起。`);
      }
    },

    async startAgent(input) {
      // A requirement's own worktree (builtin, "dir:<directory>"): the step works in input.cwd, which is it.
      if (!input.parentAgentId) {
        const { sessionId } = await call<{ sessionId: string }>("startSession", { cwd: input.cwd, prompt: input.prompt });
        return stepAgent(sessionId);
      }
      const model = stepModel(input.profile);
      const { childId } = await call<{ childId: string }>("spawn", { parent: input.parentAgentId, label: input.title, prompt: input.prompt, cwd: input.cwd, ...(model ? { model } : {}) });
      return stepAgent(childId);
    },

    attachAgent: (agentId) => stepAgent(agentId),

    async startSessionAgent(input) {
      return (await call<{ sessionId: string }>("startSession", { cwd: input.cwd, prompt: input.prompt })).sessionId;
    },

    async notifyAgent(agentId, text) {
      await call("prompt", { sessionId: agentId, text });
    },

    async interruptAgent(agentId, text) {
      await call("interrupt", { sessionId: agentId, text });
    },

    async agentDirectory(agentId) {
      const s = await call<{ exists: boolean; cwd?: string | null }>("session", { sessionId: agentId });
      return s.exists ? (s.cwd ?? null) : null;
    },

    listProfiles: async () => null,
    listServices: async () => null,
    startServices: async () => {
      throw new Error("dsh 不管理服务");
    },
    stopServices: async () => undefined,
    createWorktree: async () => {
      throw new Error("dsh 适配器（原型）还不支持在新建的工作区中开发（--worktree）");
    },
    waitForWorkspaceSetup: async () => ({ status: "none", error: null }),
    providerQuota: async () => null,

    async recentActivity(agentId, limit) {
      const calls = await toolCalls(agentId);
      return calls ? calls.slice(-limit).map((c) => ({ at: c.startedAt, text: c.kind === "shell" ? `运行命令：${c.text}` : `${c.kind}：${c.text}` })) : null;
    },

    async runningTool(agentId): Promise<RunningTool | null> {
      const running = (await toolCalls(agentId))?.filter((c) => c.status === "running").at(-1);
      return running ? { kind: running.kind, text: running.text, startedAt: running.startedAt, callId: running.callId } : null;
    },

    toolCalls,
    capabilities: async () => null,
    async providerStatus() {
      // dsh's provider routes with an adapter are ready to use; "dsh" stands for the chat's own model.
      const listed = await call<DshModels>("models").catch(() => null);
      if (!listed) return null;
      return [{ provider: CHAT_MODEL.split("/")[0], status: "ready" }, ...listed.providers.map((p) => ({ provider: p.provider, status: p.models.length > 0 ? "ready" : "no_models" }))];
    },

    async scheduleMessage(input) {
      const { id } = await call<{ id: string }>("schedule", {
        sessionId: input.agentId,
        title: input.name,
        prompt: input.prompt,
        ...(input.cron ? { cron: input.cron, timeZone: localTimeZone() } : { at: input.at?.toISOString() }),
        ...(input.expiresAt ? { expiresAt: input.expiresAt.toISOString() } : {}),
      });
      return scheduleId(input.agentId, id);
    },

    async scheduleNewAgent(input) {
      // dsh sessions.create takes { cwd } and uses dsh's default session model.
      if (stepModel(input.profile)) log("dsh 的定时会话使用 dsh 默认模型");
      const r = await call<{ id: string; sessionId: string }>("scheduleAgent", {
        cwd: input.cwd,
        title: input.name,
        prompt: input.prompt,
        cron: input.cron,
        timeZone: localTimeZone(),
      });
      return scheduleId(r.sessionId, r.id);
    },

    async cancelSchedule(id) {
      const parsed = parseScheduleId(id);
      if (parsed) await call("cancelSchedule", { sessionId: parsed.sessionId, id: parsed.id });
    },

    close: async () => undefined,
  };
}

/**
 * The environment for reaching the plugin: platform.dsh.home in the install-level config (laoshi M2c)
 * names dsh's home directory when it is not DSH_HOME's (or ~/.dsh).
 */
export function dshEnv(config: unknown, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const home = (config as { platform?: { dsh?: { home?: unknown } } } | null)?.platform?.dsh?.home;
  return typeof home === "string" && home.trim() ? { ...env, DSH_HOME: home.trim() } : env;
}

export const createRuntime: RuntimeFactory = async ({ config, log }) => {
  const call = pluginClient(dshEnv(config));
  await call("hello");
  return createRuntimeWithClient(call, log);
};
