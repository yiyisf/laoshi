// Calling a tool of a company platform's MCP server from the engine itself: no model in between,
// so the call happens exactly as configured, every time, and costs no tokens. The small part of
// the protocol this needs (initialize, tools/list, tools/call), over stdio or streamable HTTP;
// no dependency. The other direction, laoshi as an MCP server, is mcp.ts.

import { spawn } from "node:child_process";
import { resolveCommand } from "./integrations.js";
import { kitVersion } from "./locations.js";
import { MCP_PROTOCOL_VERSION } from "./mcp.js";

/** One MCP server: a local command, or an HTTP address. `${NAME}` in any value is an environment variable. */
export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: { required?: string[]; properties?: Record<string, unknown> };
}

export interface McpResult {
  /** The tool's text output. */
  text: string;
  /** Its structured output, when it has one. */
  data: unknown;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStrings = (v: unknown): v is Record<string, string> => isRecord(v) && Object.values(v).every((x) => typeof x === "string");

export function validateMcpServers(value: unknown): string[] {
  if (!isRecord(value)) return ['mcpServers 必须是"名称: 设置"的对象'];
  const errors: string[] = [];
  for (const [name, raw] of Object.entries(value)) {
    const at = `mcpServers.${name}`;
    if (!isRecord(raw)) {
      errors.push(`${at} 必须是对象`);
      continue;
    }
    const known = ["command", "args", "env", "url", "headers"];
    const unknown = Object.keys(raw).filter((k) => !known.includes(k));
    if (unknown.length > 0) errors.push(`${at} 不认识：${unknown.join("、")}（可用 ${known.join("、")}）`);
    if ((typeof raw.command === "string" && raw.command.trim() !== "") === (typeof raw.url === "string" && raw.url.trim() !== "")) errors.push(`${at} 要写 command（本机命令）或 url（HTTP 地址）中的一个`);
    if (raw.url !== undefined && !/^(https?:\/\/|\$\{)/.test(String(raw.url))) errors.push(`${at}.url 必须以 http:// 或 https:// 开头`);
    if (raw.args !== undefined && !(Array.isArray(raw.args) && raw.args.every((a) => typeof a === "string"))) errors.push(`${at}.args 必须是字符串数组`);
    for (const k of ["env", "headers"] as const) if (raw[k] !== undefined && !isStrings(raw[k])) errors.push(`${at}.${k} 必须是"名称: 文字"的对象`);
  }
  return errors;
}

/** Secrets written into the configuration itself: it is committed and shown to people. */
export function plainSecrets(servers: Record<string, McpServerConfig>): string[] {
  const out: string[] = [];
  for (const [name, s] of Object.entries(servers)) {
    for (const k of ["env", "headers"] as const) {
      for (const [key, v] of Object.entries(s[k] ?? {})) if (/token|secret|password|key|authorization|cookie/i.test(key) && !v.includes("${")) out.push(`mcpServers.${name}.${k}.${key}`);
    }
  }
  return out;
}

/** Why a named server cannot be used here, before anything is called; null when it looks usable. */
export function serverProblem(servers: Record<string, McpServerConfig>, name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const s = servers[name];
  if (!s) return `本机或团队配置的 mcpServers 中没有「${name}」`;
  const values = [s.url ?? "", ...(s.args ?? []), ...Object.values(s.env ?? {}), ...Object.values(s.headers ?? {})];
  const missing = [...new Set(values.flatMap((v) => [...v.matchAll(/\$\{(\w+)\}/g)].map((m) => m[1])))].filter((n) => env[n] === undefined);
  return missing.length > 0 ? `mcpServers.${name} 用到的环境变量没有设置：${missing.join("、")}` : null;
}

function expand(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/\$\{(\w+)\}/g, (_, name: string) => {
    const v = env[name];
    if (v === undefined) throw new Error(`环境变量 ${name} 没有设置`);
    return v;
  });
}
const expandAll = (m: Record<string, string> | undefined, env: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, expand(v, env)]));

interface Message {
  id?: number | string | null;
  result?: unknown;
  error?: { message?: string };
}
interface Transport {
  request: (id: number, body: unknown) => Promise<Message>;
  notify: (body: unknown) => Promise<void>;
  close: () => void;
}

function stdio(server: McpServerConfig, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Transport {
  const { file, prefix } = resolveCommand(server.command!, env);
  const args = [...prefix, ...(server.args ?? []).map((a) => expand(a, env))];
  // On Windows npx and other .cmd files run only through a shell (cmd.exe).
  const shell = process.platform === "win32" && prefix.length === 0 && !/\.exe$/i.test(file);
  const quote = (a: string) => (shell && /[\s&|<>^"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
  const child = spawn(quote(file), args.map(quote), { cwd, env: { ...env, ...expandAll(server.env, env) }, shell, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const waiting = new Map<number, { resolve: (m: Message) => void; reject: (e: Error) => void }>();
  let errors = "";
  let ended: Error | null = null;
  const end = (error: Error) => {
    ended ??= error;
    for (const w of waiting.values()) w.reject(ended);
    waiting.clear();
  };
  child.stderr.setEncoding("utf8").on("data", (c: string) => (errors = (errors + c).slice(-2000)));
  let buffer = "";
  child.stdout.setEncoding("utf8").on("data", (c: string) => {
    const lines = (buffer + c).split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      let m: Message;
      try {
        m = JSON.parse(line) as Message;
      } catch {
        continue; // a server that also prints its log there
      }
      if (typeof m.id !== "number" || (m.result === undefined && m.error === undefined)) continue;
      waiting.get(m.id)?.resolve(m);
      waiting.delete(m.id);
    }
  });
  child.stdin.on("error", () => undefined);
  child.on("error", (e: NodeJS.ErrnoException) => end(new Error(e.code === "ENOENT" ? `找不到命令 ${server.command}` : e.message)));
  child.on("exit", (code) => end(new Error(`MCP 服务退出了（${code ?? "被停止"}）${errors.trim() ? `：${errors.trim().split("\n").slice(-3).join(" ")}` : ""}`)));
  signal.addEventListener("abort", () => end(new Error("超过时间没有回应")), { once: true });
  const send = (body: unknown) => child.stdin.write(`${JSON.stringify(body)}\n`);
  return {
    request: (id, body) =>
      new Promise((resolve, reject) => {
        if (ended) return reject(ended);
        waiting.set(id, { resolve, reject });
        send(body);
      }),
    notify: async (body) => void send(body),
    close: () => {
      child.stdin.end();
      setTimeout(() => child.kill(), 500).unref();
      child.unref();
    },
  };
}

/** The answer to request `id` in an event stream, read until it arrives (the server may keep the stream open). */
async function fromStream(res: Response, id: number): Promise<Message> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() ?? "";
    for (const event of events) {
      const data = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      try {
        const m = JSON.parse(data) as Message;
        if (m.id === id && (m.result !== undefined || m.error !== undefined)) return m;
      } catch {
        // A comment or a keep-alive.
      }
    }
  }
  throw new Error("MCP 服务没有给出结果就结束了回应");
}

function http(server: McpServerConfig, env: NodeJS.ProcessEnv, signal: AbortSignal): Transport {
  const url = expand(server.url!, env);
  const fixed = expandAll(server.headers, env);
  let session: string | null = null;
  const post = async (body: unknown) => {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        signal,
        headers: { ...fixed, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": MCP_PROTOCOL_VERSION, ...(session ? { "mcp-session-id": session } : {}) },
        body: JSON.stringify(body),
      });
    } catch (error) {
      if (signal.aborted) throw new Error("超过时间没有回应");
      const cause = (error as { cause?: { code?: string; message?: string } }).cause;
      throw new Error(`连不上 ${new URL(url).host}（${cause?.code ?? cause?.message ?? (error as Error).message}）`);
    }
    session = res.headers.get("mcp-session-id") ?? session;
    if (!res.ok) throw new Error(`${new URL(url).host} 返回 ${res.status}：${(await res.text().catch(() => "")).slice(0, 300)}`);
    return res;
  };
  return {
    request: async (id, body) => {
      const res = await post(body);
      return (res.headers.get("content-type") ?? "").includes("text/event-stream") ? fromStream(res, id) : ((await res.json()) as Message);
    },
    notify: async (body) => void (await post(body)).body?.cancel().catch(() => undefined),
    close: () => {
      if (session) void fetch(url, { method: "DELETE", headers: { ...fixed, "mcp-session-id": session }, signal: AbortSignal.timeout(3_000) }).catch(() => undefined);
    },
  };
}

export interface McpClient {
  tools: () => Promise<McpTool[]>;
  call: (tool: string, args: Record<string, unknown>) => Promise<McpResult>;
}

/** Connects to the server, hands `use` a client, and disconnects; everything within `timeoutMs`. */
export async function withMcp<T>(server: McpServerConfig, options: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv }, use: (client: McpClient) => Promise<T>): Promise<T> {
  const env = options.env ?? process.env;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), options.timeoutMs);
  let transport: Transport | null = null;
  try {
    transport = server.url ? http(server, env, stop.signal) : stdio(server, options.cwd, env, stop.signal);
    const t = transport;
    let count = 0;
    const ask = async (method: string, params: unknown) => {
      const id = ++count;
      const m = await t.request(id, { jsonrpc: "2.0", id, method, params });
      if (m.error) throw new Error(m.error.message || `${method} 失败`);
      return (m.result ?? {}) as Record<string, unknown>;
    };
    await ask("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "laoshi", version: kitVersion() } });
    await t.notify({ jsonrpc: "2.0", method: "notifications/initialized" });
    return await use({
      tools: async () => {
        const all: McpTool[] = [];
        let cursor: unknown;
        do {
          const page = await ask("tools/list", cursor ? { cursor } : {});
          all.push(...((page.tools as McpTool[]) ?? []));
          cursor = page.nextCursor;
        } while (cursor);
        return all;
      },
      call: async (name, args) => {
        const r = await ask("tools/call", { name, arguments: args });
        const text = (Array.isArray(r.content) ? (r.content as Array<{ type?: string; text?: string }>) : []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
        if (r.isError) throw new Error(text.trim().slice(0, 500) || `工具 ${name} 报告失败`);
        return { text, data: r.structuredContent ?? null };
      },
    });
  } finally {
    clearTimeout(timer);
    transport?.close();
  }
}
