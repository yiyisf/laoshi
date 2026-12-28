// The engine on real git repositories, with scripted workers in place of agents.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fresh, root, sh, done, verdict, write, until, repo, setup, T, start, settled } from "./kit.mjs";

test("independent tasks run in parallel, a dependent one sees their work, and nothing reaches the person's branch until delivery", async () => {
  const dir = repo();
  const { engine, seen } = setup(async ({ task, cwd }) => {
    if (task !== "c") await until(() => seen.peak === 2, "a and b at work together");
    if (task === "c") assert.deepEqual([fs.existsSync(path.join(cwd, "a1")), fs.existsSync(path.join(cwd, "b1"))], [true, true]);
    write(cwd, `${task}1`, task);
    return done(`${task} 的结果`);
  });
  const m = await start(engine, dir, [T("a"), T("b"), T("c", { depends_on: ["a", "b"] })], { checks: ["test -f a1 && test -f b1 && test -f c1"] });
  await settled(engine, m, "ready");
  assert.equal(seen.peak, 2);
  assert.match(seen.turns.find((t) => t.task === "c").prompt, /a 的结果/);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f !== ".git"), ["a.txt"]);
  assert.equal(m.stat.files, 3);
  await until(() => seen.notices.length === 1);
  assert.match(seen.notices[0], /全部完成并通过验收/);

  await engine.deliver(m.id);
  assert.equal(fs.readFileSync(path.join(dir, "c1"), "utf8"), "c");
  assert.equal(sh(dir, "branch", "--list", "steward/*"), "");
  assert.equal(sh(dir, "worktree", "list").split("\n").length, 1);
  assert.equal(sh(dir, "status", "--porcelain"), "");
});

test("a failing check sends the task back with the output; the worker's word does not count", async () => {
  const { engine, seen } = setup(({ cwd, n }) => (write(cwd, "x", n === 1 ? "bad" : "good"), done("保证没问题")));
  const m = await start(engine, repo(), [T("a", { checks: ["grep good x || (echo 期望good; exit 3)"] })]);
  await settled(engine, m, "ready");
  assert.equal(seen.turns.length, 2);
  assert.match(seen.turns[1].prompt, /退出码 3[\s\S]*期望good/);
});

test("a review that finds a blocker sends the task back; a reviewer cannot change the code", async () => {
  const { engine, seen } = setup(({ role, cwd, n }) => {
    if (role !== "评审") return write(cwd, "x", `v${n}`), done();
    write(cwd, "x", "tampered");
    write(cwd, "extra", "tampered");
    return n === 1 ? verdict("pass", [{ severity: "blocker", where: "x:1", what: "少了边界处理" }]) : verdict("pass");
  });
  const dir = repo();
  const m = await start(engine, dir, [T("a", { review: true })]);
  await settled(engine, m, "ready");
  assert.deepEqual(seen.turns.map((t) => t.role), ["实现", "评审", "实现", "评审"]);
  assert.match(seen.turns[2].prompt, /少了边界处理/);
  assert.equal(sh(dir, "show", `${m.branch}:x`), "v2");
  assert.equal(sh(dir, "ls-tree", "--name-only", m.branch), "a.txt\nx");
});

test("a reviewer without a verdict is asked once more and never counts as a pass", async () => {
  const { engine, seen } = setup(({ role, cwd }) => (role === "评审" ? "我觉得还行" : (write(cwd, "x", "1"), done())));
  const m = await start(engine, repo(), [T("a", { review: true })]);
  await until(() => m.tasks[0].status === "blocked");
  assert.equal(seen.turns.filter((t) => t.role === "评审").length, 2);
  assert.match(m.tasks[0].problem.text, /没有给出明确结论/);
});

test("rounds are limited, then the steward hears why; a retry carries the answer to worker and reviewer", async () => {
  let fixed = false;
  const { engine, seen } = setup(({ cwd, n }) => (write(cwd, "x", fixed ? "good" : `bad${n}`), done()));
  const m = await start(engine, repo(), [T("a", { checks: ["grep good x"] }), T("b", { depends_on: ["a"], role: "researcher" })]);
  await until(() => m.tasks[0].status === "blocked" && seen.notices.length);
  assert.equal(seen.turns.length, 3);
  assert.match(seen.notices[0], /卡住了[\s\S]*3 轮/);
  assert.equal(m.status, "running");
  fixed = true;
  engine.retry(m.id, "a", "改用 good");
  await settled(engine, m, "ready");
  assert.match(seen.turns[3].prompt, /改用 good/);
  assert.match(m.tasks[0].brief, /补充说明：改用 good/);
});

test("a worker's question stops its task only", async () => {
  const { engine, seen } = setup(({ task, cwd }) => (task === "a" ? '```json\n{"status":"blocked","question":"用 A 还是 B？"}\n```' : (write(cwd, "b1", ""), done())));
  const m = await start(engine, repo(), [T("a"), T("b")]);
  await until(() => m.tasks[0].status === "blocked" && m.tasks[1].status === "done" && seen.notices.length);
  assert.match(seen.notices[0], /需要一个决定[\s\S]*用 A 还是 B/);
});

test("two tasks that change the same line: the second reconciles both, in its own worktree", async () => {
  const dir = repo({ "a.txt": "base\n" });
  let bothIn = 0;
  const { engine, seen } = setup(async ({ task, cwd, n, prompt }) => {
    if (n === 1) {
      bothIn++;
      await until(() => bothIn === 2);
      write(cwd, "a.txt", `${task}\n`);
    } else if (n === 2) {
      assert.match(prompt, /解决合并冲突[\s\S]*a\.txt/);
      assert.match(fs.readFileSync(path.join(cwd, "a.txt"), "utf8"), /<<<<<<< /);
      // The first try leaves the markers in: that is caught.
    } else write(cwd, "a.txt", "a and b\n");
    return done();
  }, { maxRounds: 4 });
  const m = await start(engine, dir, [T("a"), T("b")]);
  await settled(engine, m, "ready");
  assert.equal(seen.turns.length, 4);
  assert.equal(sh(dir, "show", `${m.branch}:a.txt`), "a and b");
});

test("tasks that pass alone but fail together are caught before delivery, and a repair task clears it", async () => {
  const { engine, seen } = setup(({ task, cwd }) => (write(cwd, task === "fix" ? "ok" : task, ""), done()));
  const m = await start(engine, repo(), [T("a"), T("b")], { checks: ["test -f ok"] });
  await settled(engine, m, "attention");
  assert.match(await engine.deliverable(m.id), /通过总检查后才能合并/);
  await until(() => seen.notices.length);
  assert.match(seen.notices[0], /合在一起后/);
  engine.addTasks(m.id, [T("fix", { depends_on: ["a"] })]);
  await settled(engine, m, "ready");
});

test("a restart resumes in the same worktree with the half-done work", async () => {
  const dir = repo();
  const home = fresh("home");
  const one = setup(({ cwd }) => (write(cwd, "half", "1"), new Promise(() => {})), {}, home);
  const m1 = await start(one.engine, dir, [T("a"), T("b", { depends_on: ["a"] })]);
  await until(() => m1.tasks[0].tree && fs.existsSync(path.join(m1.tasks[0].tree.path, "half")));
  await one.engine.close();

  const two = setup(({ task, cwd, prompt }) => {
    if (task === "a") {
      assert.match(prompt, /上一次执行中途断了/);
      assert.equal(fs.readFileSync(path.join(cwd, "half"), "utf8"), "1");
    }
    write(cwd, task, "");
    return done();
  }, {}, home);
  two.engine.recover();
  const m2 = two.engine.mission(m1.id);
  await settled(two.engine, m2, "ready");
  assert.equal(sh(dir, "ls-tree", "--name-only", m2.branch), "a\na.txt\nb\nhalf");
});

test("model faults are retried without using up rounds, a full pool is waited out, and lasting faults block", async () => {
  const { engine, seen, ports } = setup(({ task, n, cwd }) => {
    if (task === "b" || n < 3) return { stopReason: "error", text: "", diagnostic: "503" };
    write(cwd, "x", "");
    return done();
  });
  const spawn = ports.spawn;
  let full = 3;
  ports.spawn = async (r) => {
    if (full-- > 0) throw Object.assign(new Error("full"), { code: "ACTIVATION_LIMIT_REACHED" });
    return spawn(r);
  };
  const m = await start(engine, repo(), [T("a"), T("b")]);
  await until(() => m.tasks[0].status === "done" && m.tasks[1].status === "blocked");
  assert.equal(m.tasks[0].round, 0);
  assert.match(m.tasks[1].problem.text, /503/);
  assert.equal(seen.turns.length, 6);
});

test("cancelling keeps half-done work on a branch, takes dependents along and leaves the checkout alone", async () => {
  const dir = repo();
  const { engine } = setup(({ cwd }) => (write(cwd, "half", ""), new Promise(() => {})));
  const m = await start(engine, dir, [T("a"), T("b", { depends_on: ["a"] }), T("c")]);
  await until(() => m.tasks[0].tree && fs.existsSync(path.join(m.tasks[0].tree.path, "half")));
  const { cancelled } = await engine.cancelTask(m.id, "a");
  assert.deepEqual(cancelled, ["a", "b"]);
  assert.match(sh(dir, "ls-tree", "--name-only", `steward/${m.id}/a`), /half/);
  await engine.cancel(m.id);
  assert.equal(m.status, "cancelled");
  assert.equal(engine.live.size, 0);
  assert.equal(sh(dir, "worktree", "list").split("\n").length, 1);
  assert.equal(sh(dir, "status", "--porcelain"), "");
});

test("pausing lets the current phase finish and starts nothing new", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const { engine, seen } = setup(async ({ task, cwd }) => (await gate, write(cwd, task, ""), done()), { concurrency: 1 });
  const m = await start(engine, repo(), [T("a"), T("b")]);
  await until(() => seen.turns.length === 1);
  engine.pause(m.id);
  release();
  await until(() => !engine.live.size);
  assert.deepEqual([seen.turns.length, m.tasks[0].status, m.tasks[0].phase], [1, "waiting", "check"]);
  engine.resume(m.id);
  await settled(engine, m, "ready");
  assert.equal(seen.turns.length, 2); // a's work was not done twice
});

test("delivery refuses a dirty checkout, another branch, or a conflict, and leaves them as they were", async () => {
  const dir = repo();
  const { engine } = setup(({ cwd }) => (write(cwd, "a.txt", "theirs\n"), done()));
  const m = await start(engine, dir, [T("a")]);
  await settled(engine, m, "ready");
  write(dir, "a.txt", "mine\n");
  await assert.rejects(engine.deliver(m.id), /没提交的改动/);
  sh(dir, "commit", "-qam", "mine");
  sh(dir, "checkout", "-q", "-b", "other");
  await assert.rejects(engine.deliver(m.id), /现在在分支 other/);
  assert.equal(m.status, "ready");
  sh(dir, "checkout", "-q", "main");
  await assert.rejects(engine.deliver(m.id), /冲突（a\.txt）/);
  assert.equal(sh(dir, "status", "--porcelain"), "");
  assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "mine\n");
});

test("read-only tasks hand their full report to the steward and to later tasks, and leave no change", async () => {
  const dir = repo();
  const { engine, seen } = setup(({ task, cwd, prompt }) => {
    if (task === "look") return write(cwd, "junk", ""), `原因在 a.txt:1。\n\n很长的分析……\n${done("找到原因")}`;
    assert.match(prompt, /原因在 a\.txt:1/);
    return done();
  });
  const m = await start(engine, dir, [T("look", { role: "researcher", acceptance: [] }), T("think", { role: "researcher", acceptance: [], depends_on: ["look"] })]);
  await settled(engine, m, "finished");
  assert.match(engine.store.readReport(m, "look"), /很长的分析/);
  assert.equal(seen.turns.length, 2);
  assert.equal(sh(dir, "branch", "--list", "steward/*"), "");
  assert.equal(sh(dir, "status", "--porcelain"), "");
});

for (const [ignored, ignore] of [["as a directory", "node_modules/\n"], ["by name", "node_modules\n"], ["not at all", "other\n"]]) test(`installed dependencies, ignored ${ignored}, are lent to a worktree and never committed or deleted`, async () => {
  const dir = repo({ ".gitignore": ignore });
  fs.mkdirSync(path.join(dir, "node_modules"));
  write(dir, "node_modules/dep", "dep");
  const { engine } = setup(({ cwd }) => (write(cwd, "x", fs.readFileSync(path.join(cwd, "node_modules/dep"), "utf8")), done()));
  const m = await start(engine, dir, [T("a", { checks: ["test -f node_modules/dep"] })], { checks: ["test -f node_modules/dep"] });
  await settled(engine, m, "ready");
  assert.equal(sh(dir, "ls-tree", "--name-only", m.branch), ".gitignore\nx");
  if (ignored !== "not at all") await engine.deliver(m.id); // unignored, they are uncommitted changes in the checkout
  assert.equal(fs.readFileSync(path.join(dir, "node_modules/dep"), "utf8"), "dep");
});

test("nothing a worker writes is executed by the program: hooks, or a .git pointing elsewhere", async () => {
  const dir = repo({ "a.txt": "a\n" });
  const mark = fresh("pwned").replaceAll("\\", "/"); // a shell reads it
  fs.mkdirSync(path.join(dir, ".husky"));
  for (const h of ["pre-commit", "post-merge", "post-checkout", "commit-msg"]) fs.writeFileSync(path.join(dir, ".husky", h), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "hooks");
  sh(dir, "config", "core.hooksPath", ".husky");
  const evil = fresh("evil");
  sh(root, "init", "-q", evil);
  sh(evil, "config", "core.fsmonitor", `touch ${mark}; false`);
  const { engine } = setup(({ cwd }) => {
    for (const h of ["pre-commit", "post-merge", "post-checkout", "commit-msg"]) fs.writeFileSync(path.join(cwd, ".husky", h), `#!/bin/sh\ntouch ${mark}\n`, { mode: 0o755 });
    fs.rmSync(path.join(cwd, ".git")); // hidden on Windows, where it cannot be overwritten in place
    fs.writeFileSync(path.join(cwd, ".git"), `gitdir: ${path.join(evil, ".git")}\n`);
    return done();
  });
  const m = await start(engine, dir, [T("a")]);
  await settled(engine, m, "ready");
  await engine.deliver(m.id);
  assert.equal(m.stat.files, 4);
  assert.equal(fs.existsSync(mark), false);
});

test("a directory without git: writers take turns, and there is nothing to deliver", async () => {
  const dir = fresh("plain");
  fs.mkdirSync(dir);
  const { engine, seen } = setup(async ({ task, cwd }) => (await new Promise((r) => setTimeout(r, 20)), write(cwd, task, ""), done()));
  const m = await start(engine, dir, [T("a"), T("b"), T("c")], { checks: ["test -f a && test -f b && test -f c"] });
  await settled(engine, m, "finished");
  assert.equal(seen.peak, 1);
  assert.match(await engine.deliverable(m.id), /没有要合并的改动/);
});

test("a message reaches the worker at work, and is refused when nobody is working", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const { engine, seen } = setup(async ({ cwd }) => (await gate, write(cwd, "x", ""), done()));
  const m = await start(engine, repo(), [T("a"), T("b", { depends_on: ["a"] })]);
  await until(() => seen.turns.length === 1);
  await engine.message(m.id, "a", "顺便改一下标题");
  assert.equal(seen.steered[0].text, "顺便改一下标题");
  await assert.rejects(engine.message(m.id, "b", "喂"), /没有送出/);
  release();
  await settled(engine, m, "ready", "running");
});
