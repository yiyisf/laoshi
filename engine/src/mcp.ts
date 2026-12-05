// O-N4: laoshi as an MCP server (stdio), so any agent platform that speaks MCP can see requirements,
// read their documents and act on the ones waiting for a person, without a laoshi adapter.
//
//   laoshi mcp [--read-only]
//
// Add it to the platform's MCP servers as the command `laoshi mcp` (or `node <kit>/bin/req.mjs mcp`).
// The tools are `laoshi api` (contracts/cli-json.md) in MCP form; with --read-only the tool that
// changes things (laoshi_run) is not offered. A small hand-written subset of the protocol
// (initialize, tools/list, tools/call, ping), newline-delimited JSON-RPC 2.0, no dependency.

import readline from "node:readline";
import { kitVersion } from "./locations.js";

export const MCP_PROTOCOL_VERSION = "2025-06-18";

interface Tool {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  /** The `laoshi api` arguments for a call. */
  args: (input: Record<string, string>) => string[];
  writes?: boolean;
}

const str = (description: string) => ({ type: "string", description });
const repoArg = (i: Record<string, string>) => (i.repo ? ["--repo", i.repo] : []);

export const TOOLS: Tool[] = [
  {
    name: "laoshi_list",
    description: "列出本机记录的所有需求：阶段、是否在等人处理（attention、waiting）、现在在做什么。",
    inputSchema: { type: "object", properties: { repo: str("只列这个仓库的需求（可选）") } },
    args: (i) => (i.repo ? ["list", "--repo", i.repo] : ["list", "--all"]),
  },
  {
    name: "laoshi_status",
    description: "一个需求的详情：步骤、结论、质量门、可读的文档列表、流程扩展。",
    inputSchema: { type: "object", properties: { feature: str("功能目录、目录名或名称中能唯一确定的一部分"), repo: str("仓库目录（可选）") }, required: ["feature"] },
    args: (i) => ["status", i.feature, ...repoArg(i)],
  },
  {
    name: "laoshi_file",
    description: "读取需求功能目录中的一份文档，例如 spec.md、design.md、report.md、verification.md。",
    inputSchema: { type: "object", properties: { feature: str("需求"), file: str("文件名，例如 report.md"), repo: str("仓库目录（可选）") }, required: ["feature", "file"] },
    args: (i) => ["file", i.feature, i.file, ...repoArg(i)],
  },
  {
    name: "laoshi_history",
    description: "需求的变更历史与负责人。",
    inputSchema: { type: "object", properties: { feature: str("需求"), repo: str("仓库目录（可选）") }, required: ["feature"] },
    args: (i) => ["history", i.feature, ...repoArg(i)],
  },
  {
    name: "laoshi_stats",
    description: "本机的使用统计：完成数、交付周期、返工、用量、合并后出问题的比例。",
    inputSchema: { type: "object", properties: { since: str("例如 30d（可选）"), month: str("例如 2026-11（可选）") } },
    args: (i) => ["stats", ...(i.since ? ["--since", i.since] : []), ...(i.month ? ["--month", i.month] : [])],
  },
  {
    name: "laoshi_run",
    description: "对需求执行操作：approve（确认等待中的方案或人工确认）、stop、resume、verify（开始测试验证）、reply（把 text 转达给需求的对话）。只在需求方明确要求时使用。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["approve", "stop", "resume", "verify", "reply"], description: "操作" },
        feature: str("需求"),
        text: str("reply 时转达的话"),
        repo: str("仓库目录（可选）"),
      },
      required: ["action", "feature"],
    },
    args: (i) => ["run", i.action, i.feature, ...repoArg(i), ...(i.action === "reply" && i.text ? [i.text] : [])],
    writes: true,
  },
];

type ApiMain = (argv: string[]) => unknown;
type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

/** One JSON-RPC message in, the reply out (null for notifications). Never throws. */
export async function handleMcp(message: Message, apiMain: ApiMain, options: { readOnly: boolean }): Promise<Record<string, unknown> | null> {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id ?? null, result });
  const error = (code: number, text: string) => ({ jsonrpc: "2.0", id: message.id ?? null, error: { code, message: text } });
  const tools = TOOLS.filter((t) => !(options.readOnly && t.writes));
  if (message.id === undefined || message.id === null) return null; // notifications (initialized, cancelled)
  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: typeof message.params?.protocolVersion === "string" ? message.params.protocolVersion : MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "laoshi", version: kitVersion() },
        instructions: "laoshi 需求开发流水线：查看需求进度、读取需求文档、处理等人确认的事。改动类操作（laoshi_run）只在需求方明确要求时使用。",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const name = String(message.params?.name ?? "");
      const tool = tools.find((t) => t.name === name);
      if (!tool) return error(-32602, `没有这个工具：${name}`);
      const input = Object.fromEntries(Object.entries((message.params?.arguments ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
      const missing = (tool.inputSchema.required ?? []).filter((k) => !input[k]);
      if (missing.length > 0) return reply({ content: [{ type: "text", text: `缺少参数：${missing.join("、")}` }], isError: true });
      try {
        const data = await apiMain(tool.args(input));
        return reply({ content: [{ type: "text", text: JSON.stringify(data, null, 1) }], isError: Boolean(data && typeof data === "object" && (data as { ok?: boolean }).ok === false) });
      } catch (err) {
        return reply({ content: [{ type: "text", text: (err as Error).message }], isError: true });
      }
    }
    default:
      return error(-32601, `不支持的方法：${message.method ?? ""}`);
  }
}

export function serveMcp(input: NodeJS.ReadableStream, output: NodeJS.WritableStream, apiMain: ApiMain, options: { readOnly: boolean }): Promise<void> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      let message: Message;
      try {
        message = JSON.parse(line) as Message;
      } catch {
        output.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "不是 JSON" } })}\n`);
        return;
      }
      void handleMcp(message, apiMain, options).then((r) => {
        if (r) output.write(`${JSON.stringify(r)}\n`);
      });
    });
    rl.on("close", () => resolve());
  });
}
