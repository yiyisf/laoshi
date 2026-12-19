// O-N4: laoshi as an MCP server.
import assert from "node:assert/strict";
import { test } from "node:test";
import { handleMcp, TOOLS } from "../src/mcp.js";

test("MCP（O-N4）：initialize、tools/list、tools/call 调用 laoshi api；只读模式不提供改动类工具", async () => {
  const calls: string[][] = [];
  const api = (argv: string[]) => {
    calls.push(argv);
    if (argv[0] === "status" && argv[1] === "nope") throw new Error("没有这个需求");
    return argv[0] === "run" ? { ok: true, message: "已继续" } : [{ key: "k" }];
  };
  const init = await handleMcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, api, { readOnly: false });
  assert.equal((init?.result as { serverInfo: { name: string } }).serverInfo.name, "laoshi");
  assert.equal(await handleMcp({ jsonrpc: "2.0", method: "notifications/initialized" }, api, { readOnly: false }), null);

  const list = (await handleMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" }, api, { readOnly: false }))?.result as { tools: Array<{ name: string }> };
  assert.deepEqual(list.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  const ro = (await handleMcp({ jsonrpc: "2.0", id: 3, method: "tools/list" }, api, { readOnly: true }))?.result as { tools: Array<{ name: string }> };
  assert.ok(!ro.tools.some((t) => t.name === "laoshi_run"));
  const denied = await handleMcp({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "laoshi_run", arguments: { action: "stop", feature: "x" } } }, api, { readOnly: true });
  assert.equal((denied?.error as { code: number }).code, -32602);

  const call = async (name: string, args: Record<string, unknown>) =>
    (await handleMcp({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name, arguments: args } }, api, { readOnly: false }))?.result as { content: Array<{ text: string }>; isError: boolean };
  assert.equal((await call("laoshi_list", {})).isError, false);
  assert.deepEqual(calls.at(-1), ["list", "--all"]);
  await call("laoshi_file", { feature: "f", file: "report.md", repo: "/r" });
  assert.deepEqual(calls.at(-1), ["file", "f", "report.md", "--repo", "/r"]);
  await call("laoshi_run", { action: "reply", feature: "f", text: "按推荐来" });
  assert.deepEqual(calls.at(-1), ["run", "reply", "f", "按推荐来"]);
  const missing = await call("laoshi_status", {});
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /缺少参数：feature/);
  const failed = await call("laoshi_status", { feature: "nope" });
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /没有这个需求/);
  const unknown = await handleMcp({ jsonrpc: "2.0", id: 6, method: "resources/list" }, api, { readOnly: false });
  assert.equal((unknown?.error as { code: number }).code, -32601);
});
