// Not paying twice: agents that go on with their session, notes that outlive a mission, reports
// handed on, and work that turns out to need no change or no branch.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createGit } from "../lib/git.mjs";
import { createNotes, readNotes } from "../lib/notes.mjs";
import { readWorkerReport, withoutReport } from "../lib/prompts.mjs";
import { buildTrace } from "../lib/trace.mjs";
import { missionText, missionView } from "../lib/view.mjs";
import { done, fresh, repo, settled, setup, sh, start, system, T, until, verdict, write } from "./kit.mjs";

const say = (o) => `看过了。\n\`\`\`json\n${JSON.stringify(o)}\n\`\`\``;
const text = (m) => missionText(missionView(m, { activity: new Map(), approvals: new Map() }));
const branches = (dir) => sh(dir, "branch", "--list", "steward/*");

test("a rework goes to the agent that did the first round, a second review to the reviewer that sent it back", async () => {
  const { engine, seen } = setup(({ role, cwd, n }) => (role === "评审" ? (n === 1 ? verdict("fail", [{ severity: "blocker", where: "x:1", what: "少了一行" }]) : verdict("pass")) : (write(cwd, "x", String(n)), done())), {}, undefined, { goesOn: true });
  const m = await start(engine, repo(), [T("a", { review: true })]);
  await settled(engine, m, "ready");
  const [w1, r1, w2, r2] = seen.turns;
  assert.deepEqual([w2.childId, r2.childId], [w1.childId, r1.childId]);
  assert.match(w2.prompt, /继续你刚才的任务[\s\S]*少了一行/);
  assert.match(r2.prompt, /git diff [0-9a-f]{12} HEAD/);
  // What was said once is not said again.
  assert.ok(!w2.prompt.includes("把这件事情完整地做好") && w2.prompt.length < w1.prompt.length, w2.prompt);
});

test("an agent that cannot go on is replaced by a fresh one with the whole task", async () => {
  const { engine, seen } = setup(({ cwd, n }) => (write(cwd, "x", n === 1 ? "bad" : "good"), done()), {}, undefined, { goesOn: () => { throw new Error("gone"); } });
  const m = await start(engine, repo(), [T("a", { checks: ["grep good x"] })]);
  await settled(engine, m, "ready");
  assert.notEqual(seen.turns[1].childId, seen.turns[0].childId);
  assert.match(seen.turns[1].prompt, /把这件事情完整地做好[\s\S]*grep good x/);
});

test("a session that ran out of room is not gone on with, and the setting turns it off", async () => {
  for (const [first, config] of [[{ stopReason: "max-tokens", text: "" }, {}], [null, { reuseSessions: false }]]) {
    const { engine, seen } = setup(({ cwd, n }) => (n === 1 && first ? first : (write(cwd, "x", n === 1 ? "bad" : "good"), done())), config, undefined, { goesOn: true });
    const m = await start(engine, repo(), [T("a", { checks: ["grep good x"] })]);
    await settled(engine, m, "ready");
    assert.deepEqual(seen.resumed, []);
  }
});

test("rounds in one session are counted once each, with cached input apart", async () => {
  const { engine, ports } = setup(({ cwd, n }) => (write(cwd, "x", n === 1 ? "bad" : "good"), done()), {}, undefined, { goesOn: true });
  const totals = [{ fresh: 100, cached: 10 }, { fresh: 130, cached: 90 }];
  const asked = [];
  ports.usage = async (_id, above) => (asked.push(above), totals.shift());
  const m = await start(engine, repo(), [T("a", { checks: ["grep good x"] })]);
  await settled(engine, m, "ready");
  await until(() => asked.length === 2);
  await until(() => m.tasks[0].attempts.filter((a) => a.childId).every((a) => a.tokens));
  assert.deepEqual(m.tasks[0].attempts.filter((a) => a.childId).map((a) => [a.tokens, a.cached]), [[100, 10], [30, 80]]);
  assert.deepEqual(asked, [0, 100]);
});

test("a task that needs no change is done, not stuck, and leaves no branch", async () => {
  const dir = repo();
  const { engine, seen } = setup(() => say({ status: "unchanged", summary: "a.txt:1 已经是这样" }));
  const m = await start(engine, dir, [T("a", { checks: ["test -f a.txt"], review: true })]);
  await settled(engine, m, "finished");
  assert.equal(seen.turns.length, 1); // nothing to review
  assert.equal(branches(dir), "");
  await until(() => seen.notices.length);
  assert.match(seen.notices.at(-1), /没有改动，也没有留下分支[\s\S]*没有需要改的，检查也通过。依据：a\.txt:1/);
  assert.match(text(m), /完成，没有需要改的/);
});

test("no change without saying so is asked about once; a failing check still sends it back", async () => {
  const one = setup(() => done("都好了"));
  const a = await start(one.engine, repo(), [T("a")]);
  await settled(one.engine, a, "finished");
  assert.equal(one.seen.turns.length, 2);
  assert.match(one.seen.turns[1].prompt, /unchanged/);

  const two = setup(({ cwd, n }) => (n === 1 ? say({ status: "unchanged", summary: "不用改" }) : (write(cwd, "x", "good"), done())));
  const b = await start(two.engine, repo(), [T("b", { checks: ["grep good x"] })]);
  await settled(two.engine, b, "ready");
  assert.equal(b.tasks[0].unchanged, undefined);
  assert.equal(b.stat.files, 1);
});

test("one task unchanged beside one that changed: only the change is merged", async () => {
  const dir = repo();
  const { engine } = setup(({ task, cwd }) => (task === "a" ? say({ status: "unchanged", summary: "不用改" }) : (write(cwd, "x", "1"), done())));
  const m = await start(engine, dir, [T("a"), T("b", { depends_on: ["a"] })]);
  await settled(engine, m, "ready");
  await engine.deliver(m.id);
  assert.equal(branches(dir), "");
  assert.equal(fs.readFileSync(path.join(dir, "x"), "utf8"), "1");
});

test("a mission that only looks has no branch, not even while it runs; the first task that writes brings one", async () => {
  const dir = repo();
  const during = [];
  const { engine } = setup(({ task, cwd }) => (during.push(branches(dir)), task === "fix" ? (write(cwd, "x", "1"), done()) : say({ status: "done", summary: "在 a.txt" })));
  const m = await start(engine, dir, [T("look", { role: "researcher" })], { checks: ["test -f x"] });
  await settled(engine, m, "finished");
  assert.deepEqual([during, m.branch], [[""], null]);
  assert.equal(sh(dir, "worktree", "list").split("\n").length, 1);
  engine.addTasks(m.id, [T("fix", { depends_on: ["look"] })]);
  await settled(engine, m, "ready");
  assert.match(during[1], new RegExp(`${m.id}/main`));
  await engine.deliver(m.id);
  assert.equal(branches(dir), "");
});

test("a cancelled mission leaves branches only where there is work on them", async () => {
  const dir = repo();
  const { engine, seen } = setup(async ({ task, cwd }) => (task === "a" ? (write(cwd, "x", "1"), done()) : new Promise(() => {})));
  const m = await start(engine, dir, [T("a"), T("b"), T("c", { depends_on: ["b"] })]);
  await until(() => m.tasks[0].status === "done" && seen.turns.length === 2);
  await engine.cancel(m.id);
  assert.match(branches(dir), new RegExp(`${m.id}/main`));
  assert.doesNotMatch(branches(dir), new RegExp(`${m.id}/b`));

  const other = repo();
  const { engine: e2, seen: s2 } = setup(() => new Promise(() => {}));
  const n = await start(e2, other, [T("a")]);
  await until(() => s2.turns.length === 1);
  await e2.cancel(n.id);
  assert.equal(branches(other), "");
});

test("looking into several repositories needs no base and no branch; changing them needs a mission of its own", async () => {
  const s = system({ order: { "o.txt": "o\n" }, stock: { "s.txt": "s\n" } });
  const { engine, seen } = setup(({ cwd }) => (assert.ok(fs.existsSync(path.join(cwd, "../stock/s.txt"))), "报告：在 o.txt\n" + say({ status: "done", summary: "看完了", notes: [{ where: "../stock/s.txt", what: "库存从这里读" }, { where: "o.txt", what: "订单从这里读" }] })));
  const m = await start(engine, s.dir, [T("look", { role: "researcher", repo: "order" })], { repos: ["order", "stock"].map((name) => ({ name, path: s[name], checks: [], taskChecks: [], standing: [], provides: [], consumes: [] })) });
  await settled(engine, m, "finished");
  for (const r of ["order", "stock"]) assert.equal(sh(s[r], "branch", "--list"), "* main");
  assert.match(text(m), /仓库 order：只读，main/);
  assert.throws(() => engine.addTasks(m.id, [T("fix", { repo: "order" })]), /reports/);
  const git = createGit({ noHooksDir: fresh("hooks") });
  assert.deepEqual(await engine.notes.recall(s.stock, (await git.inspect(s.stock)).head), [{ where: "s.txt", what: "库存从这里读" }]);
  assert.equal(seen.turns.length, 1);
});

test("what a worker found out reaches the next mission, until the file changes", async () => {
  const dir = repo({ "a.txt": "a\n", "b.txt": "b\n" });
  let notes = [{ where: "a.txt:1", what: "入口在这里" }, { where: "b.txt", what: "密码是 password: hunter2x" }, { where: "nowhere.txt", what: "没有这个文件" }];
  const { engine, seen } = setup(({ cwd, task }) => (write(cwd, task, "1"), say({ status: "done", summary: "好了", notes })));
  const go = async (id) => {
    const m = await start(engine, dir, [T(id)]);
    await settled(engine, m, "ready");
    await engine.deliver(m.id);
    return seen.turns.at(-1).prompt;
  };
  assert.doesNotMatch(await go("one"), /已经查清的情况/);
  notes = [];
  const second = await go("two");
  assert.match(second, /已经查清的情况[\s\S]*`a\.txt`：入口在这里/);
  assert.doesNotMatch(second, /hunter2x|nowhere/);
  write(dir, "a.txt", "changed\n");
  sh(dir, "commit", "-qam", "change");
  assert.doesNotMatch(await go("three"), /入口在这里/);
  // Off: neither kept nor told.
  engine.config.notes = false;
  notes = [{ where: "b.txt", what: "这条不该留下" }];
  await go("four");
  engine.config.notes = true;
  assert.doesNotMatch(await go("five"), /这条不该留下/);
});

test("notes: what the task mentions comes first, within the room there is; odd input is left out", async () => {
  const dir = repo({ "pay.js": "1\n", "other.js": "1\n" });
  const git = createGit({ noHooksDir: fresh("hooks") });
  const notes = createNotes(fresh("notes"), git);
  const head = sh(dir, "rev-parse", "HEAD");
  await notes.keep(dir, head, readNotes([{ where: "./pay.js", what: "退款在这里" }]));
  await notes.keep(dir, head, readNotes([{ where: "other.js", what: "无关的" }, { where: "/etc/passwd", what: "x" }, { where: "C:\\x", what: "x" }, "不是对象", { where: "other.js" }]));
  assert.deepEqual((await notes.recall(dir, head, { about: "改 pay.js 的退款" })).map((n) => n.where), ["pay.js", "other.js"]);
  assert.deepEqual((await notes.recall(dir, head, { about: "", room: 20 })).map((n) => n.where), ["other.js"]);
  assert.equal(readNotes("x").length, 0);
});

test("a report of an earlier mission is handed on by name; one that does not exist is refused", async () => {
  const dir = repo();
  const { engine, seen } = setup(({ task, cwd }) => (task === "look" ? `根因是 a.txt 的第一行。\n${done("找到了")}` : (write(cwd, "x", "1"), done())));
  const m = await start(engine, dir, [T("look", { role: "researcher" })]);
  await settled(engine, m, "finished");
  const n = await start(engine, dir, [T("fix", { reports: [`${m.id}/look`] })]);
  await settled(engine, n, "ready");
  assert.match(seen.turns.at(-1).prompt, /以前的调研报告[\s\S]*根因是 a\.txt 的第一行/);
  await assert.rejects(start(engine, dir, [T("fix", { reports: [`${n.id}/fix`] })]), /没有报告/);
});

test("a closing block with notes in it is read, and is not part of the report", () => {
  const message = `结论在这里。\n${say({ status: "done", summary: "好", notes: [{ where: "a.js", what: "用 `npm test` 跑" }] }).split("\n").slice(1).join("\n")}`;
  assert.equal(withoutReport(message), "结论在这里。");
  assert.deepEqual(readWorkerReport(message).notes, [{ where: "a.js", what: "用 `npm test` 跑" }]);
});

test("one round is picked out of a session that has several", () => {
  const ev = (time, type, data) => ({ time, type, data });
  const events = [ev(0, "model/selection", { provider: "p", model: "m" }), ev(5, "assistant/message", { message: { content: [{ type: "text", text: "一" }] }, usage: { inputTokens: 5, outputTokens: 1, cacheReadTokens: 2 } }), ev(20, "assistant/message", { message: { content: [{ type: "text", text: "二" }] }, usage: { inputTokens: 3, outputTokens: 1, cacheReadTokens: 9 } })];
  const t = buildTrace(events, { from: 10 });
  assert.deepEqual([t.model, t.start, t.steps.map((s) => s.text), t.summary.tokens, t.summary.cached], ["p/m", 20, ["二"], 4, 9]);
  assert.deepEqual(buildTrace(events, { to: 10 }).steps.map((s) => s.text), ["一"]);
});

const ms = (n) => n / 60_000;
const nap = (n) => new Promise((r) => setTimeout(r, n));

test("an agent that makes progress is not stopped for being slow; the steward hears of it once", async () => {
  const { engine, seen } = setup(async ({ childId }) => {
    for (let i = 0; i < 20; i++) await nap(20), engine.alive(childId);
    return done("看完了");
  }, { taskTimeoutMinutes: ms(150), stallMinutes: ms(200) });
  const m = await start(engine, repo(), [T("look", { role: "researcher" })]);
  await settled(engine, m, "finished");
  assert.equal(seen.turns.length, 1);
  assert.equal(seen.notices.join("\n").match(/仍在正常进行/g).length, 1);
});

test("one that shows no sign of life is stopped and goes on in its session, without using up a round", async () => {
  const { engine, seen } = setup(({ n }) => (n === 1 ? new Promise(() => {}) : done("看完了")), { stallMinutes: ms(100) }, undefined, { goesOn: true });
  const m = await start(engine, repo(), [T("look", { role: "researcher" })]);
  await settled(engine, m, "finished");
  assert.deepEqual([seen.turns.length, seen.resumed.length, m.tasks[0].round, m.tasks[0].attempts[0].outcome], [2, 1, 0, "超时"]);
});

test("waiting for the person's approval, or for a long command, is not being stuck", async () => {
  for (const what of ["waiting", "running"]) {
    const { engine, seen } = setup(async ({ childId }) => {
      await nap(10);
      engine.alive(childId, { [what]: 1 });
      await nap(400);
      engine.alive(childId, { [what]: -1 });
      return done("看完了");
    }, { stallMinutes: ms(100), taskTimeoutMinutes: what === "waiting" ? ms(100) : ms(5000) });
    const m = await start(engine, repo(), [T("look", { role: "researcher" })]);
    await settled(engine, m, "finished");
    assert.equal(seen.turns.length, 1, what);
  }
});

test("far beyond the expected time it is asked for what it has, and that counts", async () => {
  const { engine, seen } = setup(async ({ childId }) => {
    while (!seen.steered.length) await nap(10), engine.alive(childId);
    return done("看了一半，支付模块还没有看");
  }, { taskTimeoutMinutes: ms(80), stallMinutes: ms(1000) });
  const m = await start(engine, repo(), [T("look", { role: "researcher" })]);
  await settled(engine, m, "finished");
  assert.equal(seen.steered.length, 1);
  assert.match(seen.steered[0].text, /哪些还没有做/);
  assert.match(m.tasks[0].summary, /还没有看/);
});
