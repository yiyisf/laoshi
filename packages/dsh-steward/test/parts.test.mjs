import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeTasks } from "../lib/graph.mjs";
import { lastJson, readVerdict, readWorkerReport } from "../lib/prompts.mjs";
import { resolveRoles } from "../lib/roles.mjs";
import { describeCall } from "../lib/trace.mjs";

const roles = resolveRoles();
const T = (id, extra = {}) => ({ id, title: id, brief: "一段足够长的任务说明文字", acceptance: ["可以核对"], ...extra });
const fails = (tasks, re, existing) => assert.throws(() => normalizeTasks(tasks, { roles, existing }), re);

test("a plan is checked as a whole, with every problem named", () => {
  assert.throws(
    () => normalizeTasks([T("A"), T("b", { brief: "短" }), T("c", { acceptance: [] }), T("d", { role: "boss" }), T("e", { depends_on: ["zz"] })], { roles }),
    (e) => e.problems.length === 5,
  );
  fails([], /至少要有一项/);
  fails([T("a"), T("a")], /重复/);
  fails([T("a", { depends_on: ["b"] }), T("b", { depends_on: ["a"] })], /成环：a → b → a/);
  fails([T("a", { role: "reviewer" })], /没有角色 reviewer/);
  fails(Array.from({ length: 25 }, (_, i) => T(`t${i}`)), /最多 24/);
  const [n] = normalizeTasks([T("n", { depends_on: ["old", "old"] })], { roles, existing: [{ id: "old", dependsOn: [] }] });
  assert.deepEqual([n.dependsOn, n.role, n.writes, n.review], [["old"], "builder", true, true]);
});

test("reports are read leniently, verdicts strictly", () => {
  assert.equal(readWorkerReport("都做完了").status, "done");
  assert.equal(readWorkerReport('问题\n```json\n{"status":"blocked","question":"选哪个"}\n```').question, "选哪个");
  assert.equal(lastJson('代码 ```js\nx\n``` 然后 ```json\n{"a":1}\n```').a, 1);
  assert.equal(lastJson('前面\n{"a":2}').a, 2);
  assert.equal(lastJson("没有"), null);
  for (const t of ["", "pass", '{"verdict":"maybe"}', '{"verdict":"pass'] ) assert.equal(readVerdict(t), null);
  assert.equal(readVerdict('{"verdict":"PASS"}').pass, true);
  assert.equal(readVerdict('{"verdict":"pass","findings":[{"severity":"high","what":"x"}]}').pass, false);
  assert.equal(readVerdict('{"verdict":"pass","findings":[{"severity":"minor","what":"x"}]}').pass, true);
});

test("roles take overrides, and a model needs its provider", () => {
  const r = resolveRoles({ reviewer: { provider: "p", model: "m", writes: true }, writer: { name: "文档", writes: true, notes: "写文档" } });
  assert.deepEqual([r.reviewer.model, r.reviewer.writes, r.writer.writes], [{ provider: "p", model: "m" }, false, true]);
  assert.throws(() => resolveRoles({ builder: { model: "m" } }), /一起写/);
});

test("activity lines never carry file contents", () => {
  assert.equal(describeCall({ name: "write", arguments: { file_path: "/a/b.js", content: "secret" } }), "改 b.js");
  assert.equal(describeCall({ name: "bash", arguments: { command: "npm test" } }), "运行 npm test");
  assert.equal(describeCall({ name: "odd", arguments: null }), "odd");
});
