// O-S1: `laoshi api serve` answers many `laoshi api` calls from one process.
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { answer, serve, SERVED_COMMANDS } from "../src/api-serve.js";

const codeOf = (e: unknown) => ((e as { code?: string }).code ?? "failed");

test("api serve：只处理读取类命令；改动类命令和 index --rebuild 交回调用方；出错带上错误码", async () => {
  const calls: string[][] = [];
  const main = (argv: string[]) => {
    calls.push(argv);
    if (argv[0] === "status") throw Object.assign(new Error("没有这个需求"), { code: "not_found" });
    return { echo: argv };
  };
  assert.deepEqual((await answer({ id: 7, args: ["list", "--all"] }, main, codeOf, 1)).data, { echo: ["list", "--all"] });
  assert.equal((await answer({ id: 7, args: ["list"] }, main, codeOf, 1)).id, 7);
  assert.deepEqual((await answer({ id: 1, args: ["status", "x"] }, main, codeOf, 1)).error, { code: "not_found", message: "没有这个需求" });
  for (const args of [["run", "stop", "x"], ["set-agents", "--json", "{}"], ["watchdog"], ["review-url", "x"], ["index", "--rebuild"]]) {
    assert.equal(((await answer({ id: 2, args }, main, codeOf, 1)).error as { code: string }).code, "not_served", args.join(" "));
  }
  assert.equal(((await answer({ id: 3, args: [] }, main, codeOf, 1)).error as { code: string }).code, "bad_arguments");
  assert.ok(!calls.some((c) => c[0] === "run"));
  assert.ok(SERVED_COMMANDS.includes("list") && !SERVED_COMMANDS.includes("run"));
});

test("api serve：一行一个请求、按 id 回答；输入结束后退出", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on("data", (b: Buffer) => lines.push(...b.toString().split("\n").filter(Boolean)));
  const done = serve({ input, output, apiMain: (argv) => ({ n: argv.length }), codeOf, schema: 1, idleMs: 60_000 });
  input.write('{"id":"a","args":["version"]}\n');
  input.write("不是 JSON\n");
  input.write('{"id":"b","args":["list","--all"]}\n');
  input.end();
  await done;
  await new Promise((r) => setImmediate(r));
  const replies = lines.map((l) => JSON.parse(l) as { id: unknown; data?: { n: number }; error?: { code: string } });
  assert.deepEqual(replies.find((r) => r.id === "a")?.data, { n: 1 });
  assert.deepEqual(replies.find((r) => r.id === "b")?.data, { n: 2 });
  assert.equal(replies.find((r) => r.id === null)?.error?.code, "bad_arguments");
});
