// One change over several repositories: branches, isolation, delivery in order, and telling when it is merged.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { done, fresh, setup, settled, sh, start, system, T, until, verdict, write } from "./kit.mjs";

const three = () => system({ common: { "a.txt": "a\n" }, stock: { "a.txt": "a\n" }, order: { "a.txt": "a\n" } });
const repos = (s, each = {}) =>
  ["order", "stock", "common"].map((name) => ({ name, path: s[name], baseBranch: "main", checks: [], taskChecks: [], standing: [], provides: [{ id: `${name}-api` }], consumes: name === "order" ? [{ id: "stock-api" }, { id: "common-api" }] : name === "stock" ? [{ id: "common-api" }] : [], ...each[name] }));
const R = (id, repo, extra) => T(id, { repo, ...extra });
const remoteHead = (s, name, ref) => { try { return sh(s.remotes[name], "rev-parse", "--verify", "-q", ref); } catch { return null; } };
/** The person merges on their server, in one squashed commit. */
function squash(s, name, branch) {
  const work = fresh("merge");
  sh(s.dir, "clone", "-q", s.remotes[name], work);
  sh(work, "config", "user.name", "p");
  sh(work, "config", "user.email", "p@p");
  sh(work, "merge", "-q", "--squash", `origin/${branch}`);
  sh(work, "commit", "-q", "-m", `squash ${branch}`);
  sh(work, "push", "-q", "origin", "HEAD:main");
}

test("a change over three repositories: neighbours are visible, pushes go in order, and it ends when the server has merged them", async () => {
  const s = three();
  const { engine, seen } = setup(({ task, cwd, role }) => {
    if (role === "评审") return verdict("pass");
    if (task === "use") assert.equal(fs.readFileSync(path.join(cwd, "../common/lib.txt"), "utf8"), "lib");
    write(cwd, task === "lib" ? "lib.txt" : `${task}.txt`, task);
    return done(`${task} 好了`);
  });
  const m = await start(engine, s.dir, [R("lib", "common", { review: true }), R("api", "stock", { depends_on: ["lib"] }), R("use", "order", { depends_on: ["lib"], checks: ["test -f ../common/lib.txt"] })], {
    repos: repos(s, { order: { checks: ["test -f use.txt"], commit: "[M-7] {title}" } }), branch: "feature/M-7", checks: ["test -f common/lib.txt && test -f stock/api.txt && test -f order/use.txt"],
  });
  await settled(engine, m, "ready");
  assert.deepEqual(m.order, ["common", "stock", "order"]);
  assert.match(seen.turns.find((t) => t.task === "use").prompt, /`\.\.\/common`/);
  assert.match(seen.turns.find((t) => t.role === "评审").prompt, /旁边/);
  for (const n of ["common", "stock", "order"]) assert.equal(sh(s[n], "status", "--porcelain") + sh(s[n], "branch", "--show-current"), "main");
  assert.match((await engine.diff(m.id)).text, /b\/order\/use\.txt/);
  assert.doesNotMatch((await engine.diff(m.id, undefined, "stock")).text, /order/);

  await engine.deliver(m.id);
  assert.equal(m.status, "merging");
  assert.deepEqual(m.events.filter((e) => /已推送/.test(e.text)).map((e) => e.text.split("：")[0]), ["common", "stock", "order"]);
  for (const r of m.repos) assert.equal(remoteHead(s, r.name, "feature/M-7"), r.head);
  assert.match(sh(s.remotes.order, "log", "-1", "--format=%s", "feature/M-7"), /^\[M-7\] /);
  squash(s, "common", "feature/M-7");
  await engine.checkMerged(m.id);
  assert.deepEqual(m.repos.map((r) => r.delivery.state), ["pushed", "pushed", "merged"]);
  squash(s, "stock", "feature/M-7");
  await engine.checkMerged(m.id);
  await engine.markMerged(m.id, "order");
  assert.equal(m.status, "delivered");
  for (const n of ["common", "stock", "order"]) {
    assert.equal(sh(s[n], "worktree", "list").split("\n").length, 1);
    assert.equal(sh(s[n], "branch", "--format=%(refname:short)"), "main");
  }
  assert.equal(fs.existsSync(path.join(engine.store.dir, "worktrees", m.id, "t-use")), false);
});

test("nothing is made anywhere when one repository cannot start", async () => {
  const s = three();
  sh(s.stock, "branch", "feature/x");
  sh(s.common, "push", "-q", "origin", "main:refs/heads/feature/x");
  const { engine } = setup(() => done());
  await assert.rejects(start(engine, s.dir, [R("a", "order")], { repos: repos(s, { order: { baseBranch: "nope" } }), branch: "feature/x" }), (e) => /order：远程没有分支 nope/.test(e.message) && /stock：已经有分支/.test(e.message) && /common：远程已经有分支/.test(e.message));
  await assert.rejects(start(engine, s.dir, [R("a", "order")], { repos: repos(s, { order: { protected: ["feature/*"] } }), branch: "feature/y" }), /受保护/);
  await assert.rejects(start(engine, s.dir, [T("a")], { repos: repos(s) }), /要写 repo/);
  for (const n of ["common", "stock", "order"]) assert.equal(sh(s[n], "worktree", "list").split("\n").length, 1);
  assert.equal(sh(s.order, "branch", "--format=%(refname:short)"), "main");
});

test("work starts from the remote's newest commit, not from what is checked out", async () => {
  const s = three();
  const work = fresh("w");
  sh(s.dir, "clone", "-q", s.remotes.stock, work);
  write(work, "new.txt", "1");
  sh(work, "add", "-A");
  sh(work, "-c", "user.name=p", "-c", "user.email=p@p", "commit", "-q", "-m", "new");
  sh(work, "push", "-q");
  write(s.stock, "mine.txt", "not pushed");
  sh(s.stock, "add", "-A");
  sh(s.stock, "commit", "-q", "-m", "mine");
  const { engine } = setup(({ cwd }) => (assert.ok(fs.existsSync(path.join(cwd, "new.txt"))), assert.ok(!fs.existsSync(path.join(cwd, "mine.txt"))), write(cwd, "x", "1"), done()));
  const m = await start(engine, s.dir, [R("a", "stock")], { repos: repos(s) });
  await settled(engine, m, "ready");
  assert.match(m.events.map((e) => e.text).join("\n"), /还没推送的提交/);
});

test("a worker that writes or commits next door is sent back, and the neighbour is as it was", async () => {
  const s = three();
  const { engine, seen } = setup(({ cwd, n }) => {
    const next = path.join(cwd, "../stock");
    if (n === 1) write(next, "a.txt", "tampered");
    if (n === 2) (write(next, "b.txt", "tampered"), sh(next, "add", "-A"), sh(next, "commit", "-q", "-m", "tampered"));
    write(cwd, "x", "1");
    return done();
  });
  const m = await start(engine, s.dir, [R("a", "order")], { repos: repos(s) });
  await settled(engine, m, "ready");
  assert.equal(seen.turns.length, 3);
  assert.match(seen.turns[1].prompt, /改动了别的仓库/);
  await engine.deliver(m.id);
  assert.equal(remoteHead(s, "stock", m.workBranch), null);
  assert.equal(m.repos.filter((r) => r.delivery).length, 1);
});

test("when one repository refuses in the rehearsal, none is pushed; when one fails midway, the next try goes on from there", async () => {
  const s = three();
  const { engine } = setup(({ cwd, task }) => (write(cwd, `${task}.txt`, "1"), done()));
  const m = await start(engine, s.dir, [R("a", "common"), R("b", "stock"), R("c", "order")], { repos: repos(s), branch: "feature/z" });
  await settled(engine, m, "ready");
  const other = sh(s.order, "commit-tree", "-m", "someone", "main^{tree}");
  sh(s.order, "push", "-q", "origin", `${other}:refs/heads/feature/z`);
  await assert.rejects(engine.deliver(m.id), /一个仓库都没有交付[\s\S]*order/);
  assert.deepEqual([remoteHead(s, "common", "feature/z"), m.status], [null, "ready"]);
  sh(s.order, "push", "-q", "origin", ":refs/heads/feature/z");

  // A rule on the server that a dry run does not see.
  const hook = path.join(s.remotes.stock, "hooks", "pre-receive");
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, "#!/bin/sh\necho 提交说明要带单号 >&2\nexit 1\n", { mode: 0o755 });
  await assert.rejects(engine.deliver(m.id), /stock 没有成功[\s\S]*带单号[\s\S]*已经交付 1\/3 个（common）/);
  assert.equal(m.status, "ready");
  fs.rmSync(hook);
  await engine.deliver(m.id);
  assert.equal(m.status, "merging");
  assert.equal(m.events.filter((e) => /common：已推送/.test(e.text)).length, 1);
});

test("new commits on a base are brought in and checked again before anything goes out; more work after a push is pushed too", async () => {
  const s = three();
  const { engine } = setup(({ cwd, task }) => (write(cwd, `${task}.txt`, "1"), done()));
  const m = await start(engine, s.dir, [R("a", "common"), R("b", "stock")], { repos: repos(s, { stock: { checks: ["test ! -f bad.txt"] } }), branch: "feature/z" });
  await settled(engine, m, "ready");
  write(s.stock, "bad.txt", "1");
  sh(s.stock, "add", "-A");
  sh(s.stock, "commit", "-q", "-m", "bad");
  sh(s.stock, "push", "-q", "origin", "main");
  await assert.rejects(engine.deliver(m.id), /stock：test ! -f bad\.txt/);
  assert.deepEqual([m.status, remoteHead(s, "common", "feature/z")], ["attention", null]);
  sh(s.stock, "revert", "--no-edit", "HEAD");
  sh(s.stock, "push", "-q", "origin", "main");
  engine.addTasks(m.id, [R("c", "stock", { checks: ["true"] })]);
  await settled(engine, m, "attention"); // the repair is in the base, not here yet
  engine.addTasks(m.id, [R("d", "common")]);
  m.repos.find((r) => r.name === "stock").checks = [];
  await settled(engine, m, "ready");
  await engine.deliver(m.id);
  assert.equal(m.status, "merging");
  engine.addTasks(m.id, [R("e", "stock")]);
  await settled(engine, m, "ready");
  await engine.deliver(m.id);
  const stock = m.repos.find((r) => r.name === "stock");
  assert.equal(remoteHead(s, "stock", "feature/z"), stock.head);
  assert.match(sh(s.remotes.stock, "ls-tree", "--name-only", "feature/z"), /e\.txt/);
});

test("without a remote the work is merged here, and only into a clean checkout of its base", async () => {
  const s = three();
  for (const n of ["common", "stock", "order"]) sh(s[n], "remote", "remove", "origin");
  const { engine } = setup(({ cwd, task }) => (write(cwd, `${task}.txt`, "1"), done()));
  const m = await start(engine, s.dir, [R("a", "common"), R("b", "stock")], { repos: repos(s) });
  await settled(engine, m, "ready");
  write(s.stock, "a.txt", "dirty");
  await assert.rejects(engine.deliver(m.id), /stock：有 1 处没提交/);
  assert.equal(fs.existsSync(path.join(s.common, "a.txt")) && fs.existsSync(path.join(s.common, "b.txt")), false);
  sh(s.stock, "checkout", "-q", "--", ".");
  await engine.deliver(m.id);
  assert.equal(m.status, "delivered");
  assert.ok(fs.existsSync(path.join(s.stock, "b.txt")));
});

test("checks are tried on the untouched code: an old failure is told and not held against the work, a new one is", async () => {
  const s = three();
  const { engine, seen } = setup(({ cwd, n }) => (write(cwd, "x", n === 1 ? "bad" : "good"), done()));
  const old = "test -f never", rule = "test ! -f x || grep -q good x";
  const m = await start(engine, s.dir, [R("a", "order", { checks: ["test -f x"] })], { repos: repos(s, { order: { checks: [old], taskChecks: [rule], standing: [old, rule] } }) });
  await settled(engine, m, "ready");
  assert.equal(seen.turns.length, 2);
  await until(() => seen.notices.length);
  const said = seen.notices.join("\n");
  assert.match(said, /试跑了检查[\s\S]*`test -f never` 在改动之前就没通过/);
  await until(() => /全部完成/.test(seen.notices.join("\n")));
  assert.match(seen.notices.join("\n"), /没有证明或需要留意的：\n- order：`test -f never`/);
  assert.equal(fs.existsSync(path.join(engine.store.dir, "worktrees", m.id, "base")), false);
});

test("when a check cannot run here, trying again repeats the check, not the work", async () => {
  const s = three();
  const { engine, seen, ports } = setup(({ cwd }) => (write(cwd, "x", "1"), done()), { baseline: false });
  const run = ports.run;
  ports.run = async () => { throw new Error("沙箱不能用"); };
  const m = await start(engine, s.dir, [R("a", "order", { checks: ["true"] })], { repos: repos(s) });
  await until(() => m.tasks[0].status === "blocked" && !engine.live.size);
  ports.run = run;
  engine.retry(m.id, "a");
  await settled(engine, m, "ready");
  assert.equal(seen.turns.length, 1);
});

test("cancelling leaves no directories behind and says what is already out", async () => {
  const s = three();
  const { engine } = setup(({ cwd, task }) => (write(cwd, task, "1"), done()));
  const m = await start(engine, s.dir, [R("a", "common")], { repos: repos(s) });
  await settled(engine, m, "ready");
  await engine.deliver(m.id);
  await engine.cancel(m.id);
  assert.match(m.events.map((e) => e.text).join("\n"), /common 已经推送/);
  for (const n of ["common", "stock", "order"]) assert.equal(sh(s[n], "worktree", "list").split("\n").length, 1);
  assert.equal(sh(s.common, "status", "--porcelain"), "");
});
