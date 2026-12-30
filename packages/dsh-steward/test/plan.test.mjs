// What the repositories of a change agree on: confirmed words on both sides, interfaces that keep
// working, the project's documents at hand, and nothing secret written down.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { normalizeContracts, overlooked } from "../lib/contracts.mjs";
import { createGit } from "../lib/git.mjs";
import { secretsAdded, secretsIn } from "../lib/secrets.mjs";
import { draftSystem, findSystem, mapHome, readMap, saveSystem, SPECS } from "../lib/system.mjs";
import { done, fresh, setup, settled, sh, start, system, T, until, write } from "./kit.mjs";

const git = createGit({ noHooksDir: fresh("hooks") });
const API = (param) => `@RestController\n@RequestMapping("/stock")\nclass StockApi { @GetMapping("/{id}") public StockVO get(@PathVariable String id${param}) { return null; } }\n`;
const VO = (fields) => `public class StockVO { ${fields} }\n`;
const CLIENT = '@FeignClient("stock")\ninterface StockClient { @GetMapping("/stock/{id}") StockVO get(@PathVariable("id") String id); }\n';
const mall = () => system({ common: { "StockVO.java": VO("String sku; int count;") }, stock: { "StockApi.java": API("") }, order: { "StockClient.java": CLIENT }, [SPECS]: { "README.md": "# 资料\n" } });
const repos = (s, names = ["common", "stock", "order"]) => names.map((name) => ({ name, path: s[name], baseBranch: "main", checks: [], taskChecks: [], standing: [], provides: [{ id: name }], consumes: [] }));
const R = (id, repo, extra) => T(id, { repo, ...extra });
const C = (extra) => ({ id: "query", title: "按仓库查库存", provider: "stock", consumers: ["order"], detail: "GET /stock/{id} 增加可选参数 warehouse，不传时返回合计", compat: "compatible", ...extra });
const open = (engine, s, tasks, extra) => start(engine, s.dir, tasks, { repos: repos(s), specs: { name: SPECS, path: s[SPECS] }, ...extra });

test("a change that breaks callers is sent back with what breaks; done compatibly it goes through", async () => {
  const s = mall();
  const { engine, seen } = setup(({ cwd, n }) => (write(cwd, "StockApi.java", API(n === 1 ? ", @RequestParam String warehouse" : ", @RequestParam(required = false) String warehouse")), done()));
  const m = await open(engine, s, [R("a", "stock")]);
  await settled(engine, m, "ready");
  assert.equal(seen.turns.length, 2);
  assert.match(seen.turns[1].prompt, /增加了必填参数 warehouse/);
  assert.deepEqual([m.interfaces.repos[0].breaks, m.interfaces.calls], [[], []]);
});

test("a field taken out of the shared library is noticed at the interface that returns it", async () => {
  const s = mall();
  const { engine, seen } = setup(({ cwd }) => (write(cwd, "StockVO.java", VO("String sku;")), done()));
  const m = await open(engine, s, [R("a", "common")]);
  await settled(engine, m, "ready");
  // Said once; insisting is not a loop, but it stays in the result.
  assert.equal(seen.turns.length, 2);
  assert.match(seen.turns[1].prompt, /stock：GET \/stock\/\{id\}：StockVO 去掉了字段 count/);
  await until(() => /需要留意的：[\s\S]*stock 的接口不兼容/.test(seen.notices.join("\n")));
});

test("what was agreed to break does not send anyone back; the caller that was left behind is named", async () => {
  const s = mall();
  const { engine, seen } = setup(({ cwd }) => (write(cwd, "StockApi.java", API(", @RequestParam String warehouse")), done()));
  const m = await open(engine, s, [R("a", "stock")], { contracts: [C({ compat: "breaking", transition: "订单先上线" })] });
  await settled(engine, m, "ready");
  assert.equal(seen.turns.length, 1);
  assert.match(m.interfaces.calls.join(), /order → stock：.*没有传必填参数 warehouse/);
});

test("both sides read the same agreement; a changed one reaches who is at work, and names who is done", async () => {
  const s = mall();
  let go;
  const held = new Promise((r) => (go = r));
  const { engine, seen } = setup(async ({ task, cwd }) => {
    if (task === "b") await held;
    write(cwd, `${task}.txt`, "1");
    return done();
  });
  const m = await open(engine, s, [R("a", "stock"), R("b", "order"), R("c", "common")], { contracts: [C()] });
  await until(() => m.tasks[0].status === "done" && seen.turns.length === 3);
  const prompt = (id) => seen.turns.find((t) => t.task === id).prompt;
  assert.match(prompt("a"), /你是提供方。[\s\S]*参数 warehouse/);
  assert.match(prompt("b"), /你是使用方。[\s\S]*参数 warehouse/);
  assert.doesNotMatch(prompt("c"), /warehouse/);
  const old = await engine.changeContract(m.id, C({ detail: "GET /stock/{id} 增加可选参数 wh，不传时返回合计，例 ?wh=1" }));
  assert.deepEqual(old.map((t) => t.id), ["a"]);
  assert.match(seen.steered[0].text, /\?wh=1/);
  go();
  await settled(engine, m, "ready");
});

test("the project's documents lie beside every repository, to read only, and leave nothing behind", async () => {
  const s = mall();
  const { engine, seen } = setup(({ cwd, n }) => {
    assert.equal(fs.readFileSync(path.join(cwd, "..", SPECS, "README.md"), "utf8"), "# 资料\n");
    if (n === 1) write(path.join(cwd, "..", SPECS), "README.md", "改了");
    write(cwd, "x", "1");
    return done();
  });
  const m = await open(engine, s, [R("a", "stock")]);
  await settled(engine, m, "ready");
  assert.equal(seen.turns.length, 2);
  assert.match(seen.turns[0].prompt, /整个项目的资料库/);
  await engine.cancel(m.id);
  assert.equal(sh(s[SPECS], "status", "--porcelain") + sh(s[SPECS], "worktree", "list").split("\n").length, "1");
});

test("a password in the documents is sent back without being repeated", async () => {
  const s = mall();
  const { engine, seen } = setup(({ cwd, n }) => (write(cwd, "联调.md", n === 1 ? "# 联调\n\npassword: Mall@2026x\n" : "# 联调\n\npassword: ${DB_PASSWORD}，向管理员申请\n"), done()));
  const m = await open(engine, s, [R("a", SPECS)], { repos: repos(s, ["stock", SPECS]) });
  await settled(engine, m, "ready");
  assert.equal(seen.turns.length, 2);
  assert.match(seen.turns[1].prompt, /联调\.md:3 写明的密码或密钥/);
  assert.doesNotMatch(JSON.stringify(m.events) + seen.turns[1].prompt, /Mall@2026x/);
});

test("secrets: certain ones anywhere, written-out passwords in documents, placeholders never", () => {
  const strict = (t) => secretsIn(t, { strict: true }).length;
  for (const t of ["-----BEGIN RSA PRIVATE KEY-----", `key AKIA${"A".repeat(16)}`]) assert.equal(secretsIn(t).length, 1, t);
  for (const t of ["jdbc:mysql://h/db?user=a&password=abc123", "redis://:p4ss@h", "http://root:hunter2@h/x", "| 密码 | Abc12345 |", 'db_password = "Abc12345"', '"token": "a1b2c3d4e5"']) assert.equal(strict(t), 1, t);
  for (const t of ["password: ${DB_PASSWORD}", "密码：向管理员申请", "password: <密码>", "token: YOUR_TOKEN", "http://user:${PWD}@h", "口令 见密码库", "spring.datasource.password=DB_PASSWORD"]) assert.equal(strict(t), 0, t);
  assert.equal(secretsIn('password: "Test1234"').length, 0);
  assert.deepEqual(secretsAdded("+++ b/a.md\n@@ -1,2 +4,3 @@\n x\n-password: old12345\n+password: new12345\n", { strict: true }), ["a.md:5 写明的密码或密钥"]);
});

test("an agreement says enough to be worked from; whoever uses what changes has to be judged", () => {
  assert.throws(() => normalizeContracts([C({ provider: "x", detail: "加参数", compat: "breaking" })], ["stock", "order"]), (e) => /x 不在 repos/.test(e.message) && /detail/.test(e.message) && /transition/.test(e.message));
  const r = (name, consumes = []) => ({ name, provides: [{ id: `${name}-api` }], consumes });
  const map = { stock: r("stock"), order: r("order", [{ id: "stock-api", sure: true }]), web: r("web", [{ id: "stock", sure: false }]), other: r("other") };
  const ask = (repos_, unaffected) => overlooked({ system: map, repos: repos_, tasks: [{ repo: "stock" }], unaffected }).map((x) => [x.name, x.sure]);
  assert.deepEqual(ask(["stock"]), [["order", true], ["web", false]]);
  assert.deepEqual(ask(["stock", "order"], [{ name: "web", why: "只用了另一个接口，见 api.js:3" }]), []);
  assert.deepEqual(ask(["stock", "order"], [{ name: "web", why: "" }]), [["web", false]]);
});

test("the map lives with the documents; one kept beside them moves over with its paths; Go modules are read", async () => {
  const s = system({ api: { "go.mod": "module git.corp/mall/api\n\ngo 1.22\n\nrequire (\n\tgit.corp/mall/kit v1.2.0 // indirect\n\tgithub.com/x/y v1.0.0\n)\n" }, kit: { "go.mod": "module git.corp/mall/kit\n" } });
  saveSystem(s.dir, (await draftSystem(git, s.dir)).map);
  assert.deepEqual(findSystem(s.dir).repos.api.consumes.map((c) => c.id), ["git.corp/mall/kit"]);
  sh(s.dir, "clone", "-q", s.remotes.kit, SPECS);
  const home = mapHome(s.dir);
  assert.equal(home, path.join(s.dir, SPECS));
  const { map } = await draftSystem(git, s.dir, readMap(findSystem(s.dir), home), home);
  assert.equal(map.repos.api.path, "../api");
  saveSystem(home, map);
  for (const from of [s.dir, s.api, home]) {
    const found = findSystem(from);
    assert.deepEqual([found.root, found.repos.api.path, path.dirname(path.dirname(found.file))], [s.dir, s.api, home]);
  }
  assert.equal(findSystem(s.dir).ignored, path.join(s.dir, ".laoshi", "system.json"));
});
