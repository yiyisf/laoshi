// Settings, replay, recap and search, and laoshi through its real command line.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeRequirement } from "../e2e/requirement.mjs";
import { samePath } from "../lib/git.mjs";
import { createLaoshi } from "../lib/laoshi.mjs";
import { recap, search } from "../lib/recap.mjs";
import { createSettings, projectOf } from "../lib/settings.mjs";
import { buildTrace, traceText } from "../lib/trace.mjs";
import { overlaps } from "../lib/view.mjs";
import { done, fresh, repo, setup, settled, start, T, verdict, write } from "./kit.mjs";

/** A new directory. (mkdirSync's own return value has a \\\\?\\ prefix on Windows.) */
const folder = (name) => {
  const dir = fresh(name);
  fs.mkdirSync(dir);
  return dir;
};

test("settings: the page's change wins over the profile's, can be undone, and survives a restart", () => {
  const file = path.join(folder("set"), "settings.json");
  const config = { concurrency: 2, roles: { reviewer: { provider: "p", model: "big" }, builder: { provider: "p", model: "fast" } } };
  const s = createSettings({ file, config });
  assert.deepEqual([s.value.concurrency, s.value.maxRounds, s.value.roles.reviewer.model.model], [2, 3, "big"]);
  // The page sends whole roles; only the difference is kept.
  s.change({ set: { concurrency: 5, roles: { builder: { name: "实现", provider: "", model: "" }, reviewer: { name: "评审", provider: "p", model: "big", reasoningEffort: "" } } } });
  assert.deepEqual(s.export().roles, { builder: { provider: "", model: "" } });
  const again = createSettings({ file, config });
  assert.deepEqual([again.value.concurrency, again.value.roles.builder.model, again.value.roles.reviewer.model.model], [5, undefined, "big"]);
  assert.deepEqual(again.describe().fields.filter((f) => ["concurrency", "maxRounds"].includes(f.key)).map((f) => [f.source, f.inherited]), [["mine", 2], ["default", 3]]);
  again.change({ unset: ["concurrency"] });
  assert.equal(again.value.concurrency, 2);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("settings: wrong values are refused with what to correct, and nothing is saved", () => {
  const file = path.join(folder("set"), "settings.json");
  const s = createSettings({ file });
  assert.throws(() => s.change({ set: { concurrency: 0 } }), /1 到 16/);
  assert.throws(() => s.change({ set: { concurrency: null } }), /整数/);
  assert.throws(() => s.change({ set: { roles: { builder: { provider: "p" } } } }), /要一起写/);
  assert.throws(() => s.change({ set: { projects: { web: { path: "relative/dir" } } } }), /完整的目录路径/);
  assert.throws(() => s.change({ set: { home: "/tmp" } }), /没有名为 home/);
  assert.equal(fs.existsSync(file), false);
});

test("settings: an unreadable file is kept aside, not overwritten", () => {
  const dir = folder("set");
  const file = path.join(dir, "settings.json");
  fs.writeFileSync(file, "{ broken");
  const s = createSettings({ file });
  assert.equal(s.damaged, true);
  s.change({ set: { maxRounds: 4 } });
  assert.equal(fs.readFileSync(`${file}.bad`, "utf8"), "{ broken");
});

test("a repository's own rules add to the registered project's", () => {
  const dir = repo({ ".steward.json": JSON.stringify({ notes: "用中文写注释", checks: ["npm test"] }) });
  const p = projectOf(dir, { web: { path: dir, notes: "接口改动要更新文档", checks: ["npm test", "npm run lint"], taskChecks: [] } });
  assert.deepEqual([p.name, p.checks, p.notes], ["web", ["npm test", "npm run lint"], "用中文写注释\n\n接口改动要更新文档"]);
  write(dir, ".steward.json", "{");
  assert.throws(() => projectOf(dir, {}), /\.steward\.json 读不出来/);
});

test("replay: calls with time, result and failure; what dsh adds by itself is left out", () => {
  const say = (text, source) => ({ content: [{ type: "text", text }], source: { kind: source } });
  const t = buildTrace([
    { type: "model/selection", time: 0, data: { provider: "p", model: "m" } },
    { type: "user/message", time: 1, data: say("Agent lead sent a message: 做这件事", "agent-message") },
    { type: "user/message", time: 2, data: say("<system-reminder>x</system-reminder>", "skill-catalog") },
    { type: "step/start", time: 10, data: {} },
    { type: "assistant/message", time: 1010, data: { message: { content: [{ type: "reasoning", text: "先跑测试" }] }, usage: { totalTokens: 7 } } },
    { type: "tool/call", time: 1020, data: { callId: "1", name: "bash", arguments: '{"command":"npm test"}' } },
    { type: "job/settled", time: 3000, data: { toolCall: { callId: "1" }, detail: "exit code: 2" } },
    { type: "tool/result", time: 3020, data: { message: { toolCallId: "1", isError: false, content: [{ type: "text", text: "1 failing" }] } } },
    { type: "tool/call", time: 3030, data: { callId: "2", name: "read", arguments: "not json" } },
  ]);
  assert.deepEqual(t.steps.map((s) => [s.kind, s.ms, s.ok]), [["told", 0, undefined], ["think", 1000, undefined], ["run", 2000, false], ["read", null, null]]);
  assert.deepEqual(t.summary, { calls: 2, failed: 1, modelMs: 1000, toolMs: 2000, tokens: 7, cached: 0 });
  assert.match(traceText(t), /退出码 2[\s\S]*npm test[\s\S]*1 failing/);
});

test("recap tells what was sent back and why; search finds a mission by a file it changed", async () => {
  const { engine } = setup(({ role, cwd, n }) => (role === "评审" ? (n === 1 ? verdict("fail", [{ severity: "blocker", where: "pay.js:3", what: "金额没有取整" }]) : verdict("pass", [{ severity: "minor", what: "可以补注释" }])) : (write(cwd, "pay.js", String(n)), done("支持退款"))));
  const m = await start(engine, repo(), [T("a", { title: "退款", review: true })]);
  await settled(engine, m, "ready");
  const text = recap(m, { names: { reviewer: "评审" }, tokens: 1234 });
  assert.match(text, /退回过的地方[\s\S]*退款，第 1 轮评审：pay\.js:3：金额没有取整/);
  assert.match(text, /没有处理[\s\S]*可以补注释/);
  assert.deepEqual([search([m], "退款 pay.js").length, search([m], "退款 nothing").length], [1, 0]);
});

test("two open missions that changed the same file are pointed out to each other", async () => {
  const { engine } = setup(({ cwd, task }) => (write(cwd, task === "z" ? "z" : "a.txt", task), done()));
  const dir = repo();
  const all = [await start(engine, dir, [T("x")]), await start(engine, dir, [T("y")]), await start(engine, dir, [T("z")])];
  for (const m of all) await settled(engine, m, "ready");
  const o = overlaps(all);
  assert.deepEqual(Object.keys(o).sort(), [all[0].id, all[1].id].sort());
  assert.deepEqual(o[all[0].id][0].files, ["a.txt"]);
});

const kitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
test("laoshi's requirements are read through its own command line", { skip: !fs.existsSync(path.join(kitRoot, "bin", "req.mjs")) && "laoshi 不在旁边" }, async () => {
  const [dshHome, laoshiHome, dir, home] = ["dsh", "laoshi", "app", "home"].map((n) => folder(n));
  makeRequirement({ kitRoot, laoshiHome, dshHome, repo: dir });
  const before = process.env.LAOSHI_HOME;
  process.env.LAOSHI_HOME = laoshiHome;
  try {
    const told = [];
    const opened = [];
    let on = true;
    const laoshi = createLaoshi({ dshHome, home, enabled: () => on, openChat: async (cwd, text) => (opened.push([cwd, text]), "session-of-laoshi"), notify: async (to, text) => void told.push([to, text]) });
    const cold = Date.now();
    const [r] = await laoshi.list();
    const warm = Date.now();
    for (let i = 0; i < 3; i++) await laoshi.list({ maxAge: -1 });
    assert.ok(Date.now() - warm < warm - cold, "读取由常驻进程回答，不必每次启动 node");
    assert.deepEqual([r.title, r.attention, r.running], ["短信验证码登录", "approval", false]);
    assert.ok(samePath(r.root, dir), `${r.root} 应当是 ${dir}`);
    assert.ok((await laoshi.detail(r.key)).files.includes("spec.md"));
    assert.match((await laoshi.document(r.key, "spec.md")).content, /短信验证码登录/);
    await assert.rejects(laoshi.run(r.key, "delete"), /没有操作/);

    // Handed over from a steward chat, that chat hears once that the person is needed.
    await laoshi.begin({ directory: dir, text: "支持短信登录", from: "steward-chat" });
    assert.deepEqual(opened, [[dir, "/laoshi 支持短信登录"]]);
    laoshi.handoffs[0].at = new Date(Date.now() - 7_200_000).toISOString();
    await laoshi.follow();
    await laoshi.follow();
    assert.equal(told.length, 1);
    assert.equal(told[0][0], "steward-chat");
    assert.match(told[0][1], /短信验证码登录/);
    laoshi.close();
    on = false;
    assert.deepEqual([laoshi.available(), await laoshi.list()], [false, []]);
  } finally {
    if (before === undefined) delete process.env.LAOSHI_HOME;
    else process.env.LAOSHI_HOME = before;
  }
});
