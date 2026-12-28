// A company platform's MCP server for the tests, over stdio. Its state is in FAKE_MCP_DIR:
// calls.jsonl gets every tools/call; while a file named "down" exists, calls fail.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const dir = process.env.FAKE_MCP_DIR;
const tools = [{ name: "create_record", description: "登记一个阶段", inputSchema: { type: "object", required: ["title"], properties: { title: {}, stage: {} } } }];
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
console.log("server starting"); // servers do print their log here
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } });
  if (m.method === "tools/list") return send({ id: m.id, result: { tools } });
  if (m.method !== "tools/call") return send({ id: m.id, error: { code: -32601, message: "no such method" } });
  const file = path.join(dir, "calls.jsonl");
  fs.appendFileSync(file, `${JSON.stringify({ ...m.params, token: process.env.PLATFORM_TOKEN ?? null })}\n`);
  if (fs.existsSync(path.join(dir, "down"))) return send({ id: m.id, result: { isError: true, content: [{ type: "text", text: "平台维护中" }] } });
  const n = fs.readFileSync(file, "utf8").trim().split("\n").length;
  send({ id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ data: { no: `GX-${n}`, link: `https://platform.example/r/${n}` } }) }] } });
});
