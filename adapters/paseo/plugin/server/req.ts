// Runs `laoshi api …` with the laoshi this machine has installed, and parses its one line of JSON
// (contracts/cli-json.md). The plugin never reads or writes laoshi's files itself.
import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export class ReqError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function defaultHere(): string | undefined {
  // Paseo bundles server code to CJS and runs it via eval(), where import.meta.url is undefined.
  try {
    if (typeof import.meta !== "undefined" && import.meta.url) return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    // No module URL in bundled runtime; fall back to LAOSHI_HOME or ~/.laoshi.
  }
  return undefined;
}

/**
 * laoshi's install root: the plugin setting, else LAOSHI_HOME, else the root the plugin is
 * installed in (`laoshi plugin install` copies it to <install root>/paseo-plugin), else ~/.laoshi.
 */
export function kitHomeOf(configured: string, here: string | undefined = defaultHere()): string {
  const manual = (configured ?? "").trim();
  if (manual) return path.resolve(manual.replace(/^~(?=$|[\\/])/, os.homedir()));
  const env = process.env.LAOSHI_HOME?.trim();
  if (env) return path.resolve(env);
  if (here) {
    const root = path.resolve(here, "..", "..");
    if (path.basename(path.resolve(here, "..")) === "paseo-plugin" && fs.existsSync(path.join(root, "install.json"))) return root;
  }
  return path.join(os.homedir(), ".laoshi");
}

/** The installed laoshi's req.mjs, from <install root>/install.json (written by laoshi install). */
export function activeReq(kitHome: string): string {
  const file = path.join(kitHome, "install.json");
  let installed: { root?: string } | null = null;
  try {
    installed = JSON.parse(fs.readFileSync(file, "utf8")) as { root?: string };
  } catch {
    throw new ReqError("no_kit", `这台机器上没有找到 laoshi（${file}）。请先安装 laoshi：laoshi install --platform paseo。`);
  }
  const req = installed?.root ? path.join(installed.root, "bin", "req.mjs") : "";
  if (!req || !fs.existsSync(req)) throw new ReqError("no_kit", `laoshi 的程序不在了（${installed?.root ?? "未知"}）。请重新安装：laoshi install --platform paseo。`);
  return req;
}

/** A node to run laoshi with: this process's when it is node, else the one on PATH. */
function nodeBinary(): string {
  const base = path.basename(process.execPath).toLowerCase();
  return base === "node" || base === "node.exe" ? process.execPath : "node";
}

export interface ReqRunner {
  (args: string[], options?: { timeoutMs?: number }): Promise<unknown>;
}

type Envelope = { id?: unknown; schema?: number; data?: unknown; error?: { code: string; message: string } };

function envOf(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: home };
  // Not a chat: the run keeps reporting to the chat that started it.
  delete env.PASEO_AGENT_ID;
  delete env.PASEO_AGENT_CWD;
  return env;
}

/**
 * O-S1: one `laoshi api serve` process per installed laoshi, kept while the daemon runs, so the
 * list the plugin asks for every few seconds does not start node and compile the engine each
 * time. Commands it does not serve (those that change things), a laoshi too old to have it, or a
 * process that dies, all fall back to one `laoshi api <args>` process per call, as before.
 */
class ApiServer {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<number, (reply: Envelope | null) => void>();
  unsupported = false;

  constructor(
    private readonly req: string,
    private readonly home: string,
  ) {}

  private start(): ChildProcessWithoutNullStreams {
    const child = spawn(nodeBinary(), [this.req, "api", "serve"], { env: envOf(this.home), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      let at: number;
      while ((at = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, at).trim();
        this.buffer = this.buffer.slice(at + 1);
        let reply: Envelope;
        try {
          reply = JSON.parse(line) as Envelope;
        } catch {
          continue;
        }
        const waiting = typeof reply.id === "number" ? this.pending.get(reply.id) : undefined;
        if (waiting) {
          this.pending.delete(reply.id as number);
          waiting(reply);
        } else if (reply.id === undefined && reply.error) {
          // A laoshi without `api serve` answers once, without an id, and exits.
          this.unsupported = true;
        }
      }
    });
    child.stderr.resume();
    // Never what keeps the daemon (or a test) running: a pending call holds its own timer.
    child.unref();
    for (const stream of [child.stdin, child.stdout, child.stderr] as Array<{ unref?: () => void }>) stream.unref?.();
    const gone = () => {
      if (this.child === child) this.child = null;
      this.buffer = "";
      for (const [id, waiting] of this.pending) {
        this.pending.delete(id);
        waiting(null);
      }
    };
    child.on("exit", gone);
    child.on("error", gone);
    child.stdin.on("error", () => undefined);
    return child;
  }

  /** The reply, or null when the caller should run the command the usual way. */
  call(args: string[], timeoutMs: number): Promise<Envelope | null> {
    if (this.unsupported) return Promise.resolve(null);
    const child = this.child ?? (this.child = this.start());
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(null);
      }, timeoutMs);
      this.pending.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply && reply.error?.code === "not_served" ? null : reply);
      });
      child.stdin.write(`${JSON.stringify({ id, args })}\n`);
    });
  }

  close(): void {
    this.child?.kill();
    this.child = null;
  }
}

const servers = new Map<string, ApiServer>();

/** Stops the `laoshi api serve` processes (plugin unload). */
export function closeApiServers(): void {
  for (const server of servers.values()) server.close();
  servers.clear();
}

function serverFor(req: string, home: string): ApiServer {
  const key = `${req}\u0000${home}`;
  let server = servers.get(key);
  if (!server) {
    // An upgrade changes the installed root: the old version's process is no longer used.
    for (const [k, old] of servers) {
      if (k.endsWith(`\u0000${home}`)) {
        old.close();
        servers.delete(k);
      }
    }
    server = new ApiServer(req, home);
    servers.set(key, server);
  }
  return server;
}

function settle(parsed: Envelope | null, resolve: (v: unknown) => void, reject: (e: unknown) => void, why: () => string, command: string): void {
  if (parsed?.error) return reject(new ReqError(parsed.error.code, parsed.error.message));
  if (parsed && "data" in parsed) return resolve(parsed.data);
  reject(new ReqError("failed", `laoshi api ${command} 失败：${why()}`));
}

/** Runs `laoshi api <args>` and returns its data, or throws ReqError with laoshi's message. */
export function reqApi(kitHome: () => string, options: { serve?: boolean } = {}): ReqRunner {
  const useServe = options.serve ?? process.env.LAOSHI_API_SERVE !== "0";
  return (args, callOptions = {}) =>
    new Promise((resolve, reject) => {
      let req: string;
      const home = kitHome();
      try {
        req = activeReq(home);
      } catch (error) {
        reject(error);
        return;
      }
      const timeoutMs = callOptions.timeoutMs ?? 60_000;
      const once = () =>
        execFile(
          nodeBinary(),
          [req, "api", ...args],
          { env: envOf(home), timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
          (error, stdout, stderr) => {
            const line = stdout.trim().split("\n").pop() ?? "";
            let parsed: Envelope | null = null;
            try {
              parsed = JSON.parse(line) as Envelope;
            } catch {
              parsed = null;
            }
            settle(parsed, resolve, reject, () => (stderr || error?.message || "没有输出").trim().split("\n").slice(-3).join(" "), args[0] ?? "");
          },
        );
      if (!useServe) {
        once();
        return;
      }
      void serverFor(req, home)
        .call(args, timeoutMs)
        .then((reply) => (reply ? settle(reply, resolve, reject, () => "没有输出", args[0] ?? "") : once()));
    });
}

/** The same call made twice within `ms` shares one run (several open screens, one daemon). */
export function coalesce<T>(ms: number, run: () => Promise<T>): () => Promise<T> {
  let last: { at: number; value: Promise<T> } | null = null;
  return () => {
    const now = Date.now();
    if (last && now - last.at < ms) return last.value;
    const value = run();
    last = { at: now, value };
    value.catch(() => {
      if (last?.value === value) last = null;
    });
    return value;
  };
}
