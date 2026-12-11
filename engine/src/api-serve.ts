// O-S1: `laoshi api serve` — one long-lived process answering `laoshi api` calls over stdio, so a
// platform plugin that asks for the requirement list every few seconds does not start node and
// compile the engine each time (about half a second per call, more on Windows).
//
// Protocol (one JSON object per line):
//   request   {"id": "<any>", "args": ["list", "--all"], "cwd": "<optional dir>"}
//   response  {"id": "<same>", "schema": 1, "kitVersion": "…", "data": …}  or  {…, "error": {"code", "message"}}
// Only commands that read are served; the rest answer {"error": {"code": "not_served"}} and the
// caller runs them the usual way (`laoshi api <command>`), so commands that change things keep
// running in a fresh process with fresh configuration. The process exits when stdin closes or
// after `idleMs` without a request.

import readline from "node:readline";
import { setWorktreeCacheMs } from "./features.js";
import { kitVersion } from "./locations.js";

export const SERVED_COMMANDS: readonly string[] = ["version", "list", "status", "history", "file", "stats", "governance", "config", "index"];

export interface ServeRequest {
  id?: unknown;
  args?: unknown;
  cwd?: unknown;
}

type ApiMain = (argv: string[], cwd?: string) => unknown;
type ErrorCode = (error: unknown) => string;

/** Answers one request; never throws. */
export async function answer(request: ServeRequest, apiMain: ApiMain, codeOf: ErrorCode, schema: number): Promise<Record<string, unknown>> {
  const base = { id: request.id ?? null, schema, kitVersion: kitVersion() };
  const args = Array.isArray(request.args) && request.args.every((a) => typeof a === "string") ? (request.args as string[]) : null;
  if (!args || args.length === 0) return { ...base, error: { code: "bad_arguments", message: "args 必须是非空的字符串数组" } };
  const command = args[0];
  if (!SERVED_COMMANDS.includes(command) || (command === "index" && args.some((a) => a === "--rebuild" || a === "--prune"))) {
    return { ...base, error: { code: "not_served", message: `api serve 不处理 ${command}，请直接运行 laoshi api ${command}` } };
  }
  try {
    const data = await apiMain(args, typeof request.cwd === "string" ? request.cwd : undefined);
    return { ...base, data };
  } catch (error) {
    return { ...base, error: { code: codeOf(error), message: (error as Error).message } };
  }
}

export interface ServeOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  apiMain: ApiMain;
  codeOf: ErrorCode;
  schema: number;
  idleMs?: number;
}

/** Serves until the input ends or the process sits idle for `idleMs` (default 10 minutes). */
export function serve(options: ServeOptions): Promise<void> {
  setWorktreeCacheMs(2_000);
  const idleMs = options.idleMs ?? 10 * 60_000;
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: options.input, crlfDelay: Infinity });
    let idle: NodeJS.Timeout | null = null;
    const finish = () => {
      if (idle) clearTimeout(idle);
      rl.close();
      resolve();
    };
    const arm = () => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(finish, idleMs);
      idle.unref?.();
    };
    arm();
    rl.on("line", (line) => {
      arm();
      if (line.trim() === "") return;
      let request: ServeRequest;
      try {
        request = JSON.parse(line) as ServeRequest;
      } catch {
        options.output.write(`${JSON.stringify({ id: null, schema: options.schema, error: { code: "bad_arguments", message: "请求不是一行 JSON" } })}\n`);
        return;
      }
      void answer(request, options.apiMain, options.codeOf, options.schema).then((reply) => options.output.write(`${JSON.stringify(reply)}\n`));
    });
    rl.on("close", finish);
  });
}
