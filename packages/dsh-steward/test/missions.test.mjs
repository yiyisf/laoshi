// Several missions at once: order, queueing, a base branch that moves, budgets, the archive.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { done, repo, setup, settled, sh, start, T, until, verdict, write } from "./kit.mjs";

test("a second mission delivered onto a moved branch is checked again on the combined result first", async () => {
  const dir = repo();
  const { engine } = setup(({ task, cwd }) => (write(cwd, `${task}.txt`, task), done()));
  // Together they break the rule each keeps alone.
  const check = "test $(ls *.txt | wc -l) -le 2";
  const a = await start(engine, dir, [T("x")], { checks: [check] });
  const b = await start(engine, dir, [T("y")], { checks: [check] });
  await settled(engine, a, "ready");
  await settled(engine, b, "ready");
  await engine.deliver(a.id);
  const before = sh(dir, "rev-parse", "HEAD");
  await assert.rejects(engine.deliver(b.id), /合在一起后，检查没通过/);
  assert.equal(b.status, "attention");
  assert.equal(sh(dir, "rev-parse", "HEAD"), before);
  assert.equal(sh(dir, "status", "--porcelain"), "");
});

test("a second mission that touches other files goes in cleanly, and its numbers are its own", async () => {
  const dir = repo();
  const { engine } = setup(({ task, cwd }) => (write(cwd, `${task}.txt`, `${task}\n`), done()));
  const a = await start(engine, dir, [T("x")]);
  const b = await start(engine, dir, [T("y")]);
  await settled(engine, a, "ready");
  await settled(engine, b, "ready");
  await engine.deliver(a.id);
  await engine.deliver(b.id);
  assert.deepEqual([b.stat.files, fs.existsSync(path.join(dir, "x.txt")), fs.existsSync(path.join(dir, "y.txt"))], [1, true, true]);
  const shown = await engine.diff(b.id);
  assert.match(shown.text, /y\.txt/);
  assert.doesNotMatch(shown.text, /x\.txt/);
  assert.match((await engine.diff(a.id, "x")).text, /\+x/);
});

test("a conflict with what was merged meanwhile becomes a task, and the merge then holds both", async () => {
  const dir = repo();
  const { engine, seen } = setup(({ task, cwd, role }) => {
    if (role === "评审") return verdict("pass");
    write(cwd, "a.txt", task === "sync-1" ? "one\ntwo\n" : `${task}\n`);
    return done();
  });
  const a = await start(engine, dir, [T("one")]);
  const b = await start(engine, dir, [T("two")]);
  await settled(engine, a, "ready");
  await settled(engine, b, "ready");
  await engine.deliver(a.id);
  await assert.rejects(engine.deliver(b.id), /自动安排一个任务/);
  assert.equal(sh(dir, "status", "--porcelain"), "");
  await settled(engine, b, "ready");
  assert.match(seen.turns.find((t) => t.task === "sync-1").prompt, /解决合并冲突[\s\S]*a\.txt/);
  await engine.deliver(b.id);
  assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "one\ntwo\n");
});

test("a queued mission starts from the merged result of the one it waits for, also after a restart", async () => {
  const dir = repo();
  const work = ({ task, cwd }) => {
    if (task === "second") assert.ok(fs.existsSync(path.join(cwd, "first")));
    write(cwd, task, task);
    return done();
  };
  const one = setup(work);
  const a = await start(one.engine, dir, [T("first")]);
  const b = await start(one.engine, dir, [T("second")], { after: a.id });
  await settled(one.engine, a, "ready");
  assert.deepEqual([b.status, b.tree], ["queued", undefined]);
  await one.engine.close();

  const { engine } = setup(work, {}, one.home);
  engine.recover();
  const again = engine.mission(b.id);
  assert.equal(again.status, "queued");
  await engine.deliver(a.id);
  await settled(engine, again, "ready");
});

test("a queued mission whose predecessor is cancelled waits for a decision, and can be started anyway", async () => {
  const { engine, seen } = setup(async ({ task, cwd }) => (task === "a" && (await new Promise((r) => setTimeout(r, 200))), write(cwd, task, "1"), done()));
  const dir = repo();
  const a = await start(engine, dir, [T("a")]);
  const b = await start(engine, dir, [T("b")], { after: a.id });
  await engine.cancel(a.id);
  assert.equal(b.status, "queued");
  await until(() => seen.notices.some((n) => n.includes("已经取消")));
  engine.resume(b.id);
  await settled(engine, b, "ready");
});

test("agents of all chats share one limit, and an urgent mission goes first", async () => {
  const order = [];
  const { engine, seen } = setup(async ({ task, cwd }) => (order.push(task), await new Promise((r) => setTimeout(r, 40)), write(cwd, task, "1"), done()), { maxAgents: 1 });
  const dir = repo();
  const a = await start(engine, dir, [T("a1"), T("a2")], { sessionId: "s1" });
  const b = await start(engine, dir, [T("b1")], { sessionId: "s2", priority: "high" });
  await settled(engine, a, "ready");
  await settled(engine, b, "ready");
  assert.equal(seen.peak, 1);
  assert.deepEqual(order, ["a1", "b1", "a2"]);
});

test("a mission over its token budget stops and asks; going on grants one more budget", async () => {
  const { engine, seen } = setup(({ task, cwd }) => (write(cwd, task, "1"), done()), { tokenBudget: 150, concurrency: 1 });
  const m = await start(engine, repo(), [T("a"), T("b", { depends_on: ["a"] }), T("c", { depends_on: ["b"] })]);
  await settled(engine, m, "paused");
  await until(() => seen.notices.some((n) => n.includes("超过")));
  assert.ok(m.tasks.some((t) => t.status === "waiting"));
  engine.resume(m.id);
  await settled(engine, m, "ready");
});

test("only finished missions can be archived; the archive can be undone, and deleting needs it first", async () => {
  const { engine, home } = setup(() => "报告\n" + done());
  const m = await start(engine, repo(), [T("look", { role: "researcher" })]);
  assert.throws(() => engine.archive(m.id), /结束后才能归档/);
  await settled(engine, m, "finished");
  assert.throws(() => engine.remove(m.id), /先归档/);
  engine.archive(m.id);
  assert.ok(m.archivedAt);
  engine.unarchive(m.id);
  engine.sweep();
  assert.equal(m.archivedAt, undefined);
  m.keptAt = new Date(Date.now() - 15 * 86_400_000).toISOString();
  engine.sweep();
  assert.ok(m.archivedAt, "old enough: put away by itself");
  engine.remove(m.id);
  assert.deepEqual([fs.readdirSync(path.join(home, "missions")), fs.existsSync(path.join(home, "reports", m.id))], [[], false]);
});

test("checks are steps with their own output; project rules reach the worker, its checks every task", async () => {
  const { engine, seen } = setup(({ cwd, n }) => (write(cwd, "x", n === 1 ? "bad" : "good"), done()));
  const m = await start(engine, repo(), [T("a")], { project: { name: "demo", notes: "提交信息用中文", taskChecks: ["test ! -f x || (cat x; grep -q good x)"], checks: ["true"] } });
  await settled(engine, m, "ready");
  const steps = m.tasks[0].attempts.map((a) => `${a.role}:${a.outcome}`);
  assert.deepEqual(steps, ["builder:交付", "check:不通过", "builder:交付", "check:通过", "merge:合入"]);
  assert.equal(m.tasks[0].attempts[1].checks[0].tail.trim(), "bad");
  assert.match(seen.turns[0].prompt, /项目约定[\s\S]*提交信息用中文/);
  assert.deepEqual(m.checks, ["true"]);
});

test("what the person does on the page reaches the steward with the next notice, without waking it", async () => {
  const { engine, seen } = setup(({ cwd }) => (write(cwd, "x", "1"), done()));
  const m = await start(engine, repo(), [T("a")]);
  engine.note(m, "用户把优先级改为高");
  await settled(engine, m, "ready");
  await until(() => seen.notices.length === 1);
  assert.match(seen.notices[0], /用户在任务页上自己做了这些：\n- 用户把优先级改为高/);
  assert.equal(m.asides, undefined);
});

test("an answered question goes on as an answer, not as failed work", async () => {
  const { engine, seen } = setup(({ cwd, n }) => (n === 1 ? '```json\n{"status":"blocked","question":"用哪种格式？"}\n```' : (write(cwd, "x", "1"), done())));
  const m = await start(engine, repo(), [T("a")]);
  await until(() => m.tasks[0].status === "blocked" && !engine.live.size);
  engine.retry(m.id, "a", "用 CSV");
  await settled(engine, m, "ready");
  assert.match(seen.turns[1].prompt, /你的问题有答复了[\s\S]*用 CSV/);
  assert.doesNotMatch(seen.turns[1].prompt, /没有通过/);
});
