// The map of a system, and where work in each repository starts, on real repositories and remotes.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createGit } from "../lib/git.mjs";
import { baseOf, checkSystem, deliveryOrder, draftSystem, findSystem, matches, newerBranch, readMap, reposOf, saveSystem } from "../lib/system.mjs";
import { fresh, sh, system } from "./kit.mjs";

const git = createGit({ noHooksDir: fresh("hooks") });

test("a map says what is wrong with it, all at once", () => {
  assert.throws(() => checkSystem({ repos: { "a b": { path: "x" }, c: {}, d: { path: "d", deliver: "mail", commit: "没有占位" }, e: { path: "other/d" } } }, "/s"), (e) => /“a b”/.test(e.message) && /c 没有写 path/.test(e.message) && /deliver/.test(e.message) && /\{title\}/.test(e.message) && /目录名/.test(e.message));
  const s = checkSystem({ name: "商城", branches: { base: "develop", protected: ["release/*"] }, commit: "[X-1] {title}", repos: { a: { path: "a" }, b: { path: "../b", branches: { base: "release/*" }, consumes: ["a", { id: "q", sure: false }] } } }, path.resolve("/s"));
  assert.deepEqual([s.repos.a.base, s.repos.b.base, s.repos.b.protected, s.repos.a.commit, s.repos.b.path], ["develop", "release/*", ["release/*"], "[X-1] {title}", path.resolve("/b")]);
  assert.deepEqual(s.repos.b.consumes.map((c) => c.sure), [true, false]);
});

test("branch rules: numbers count as numbers, and a pattern is only a pattern", () => {
  assert.deepEqual(["release/3.9", "release/3.10", "release/3.10.1", "release/2.99"].sort(newerBranch), ["release/3.10.1", "release/3.10", "release/3.9", "release/2.99"]);
  assert.deepEqual(["v20261220", "v20270105"].sort(newerBranch), ["v20270105", "v20261220"]);
  assert.deepEqual([matches("release/*", "release/1"), matches("release/*", "xrelease/1"), matches("v1.0", "v1x0")], [true, false, false]);
});

test("a fixed base is taken; a moving one or none is offered for the person to choose, from the remote as it is now", async () => {
  const s = system({ api: { "a.txt": "1" } });
  const at = s.api;
  sh(at, "push", "-q", "origin", "main:release/3.9", "main:release/3.10", "main:develop", "main:feature/x");
  sh(at, "update-ref", "-d", "refs/remotes/origin/release/3.10");
  const fixed = await baseOf(git, { path: at, base: "develop" });
  assert.deepEqual([fixed.choice, fixed.exists, fixed.live], ["develop", true, true]);
  assert.equal((await baseOf(git, { path: at, base: "nope" })).exists, false);
  const moving = await baseOf(git, { path: at, base: "release/*" });
  assert.deepEqual([moving.choice, moving.options], [null, ["release/3.10", "release/3.9"]]);
  const none = await baseOf(git, { path: at, base: "" });
  assert.deepEqual([none.choice, none.options], [null, ["main", "develop", "release/3.10", "release/3.9"]]);
  sh(at, "remote", "set-url", "origin", path.join(s.dir, "gone.git"));
  const offline = await baseOf(git, { path: at, base: "release/*" });
  assert.deepEqual([offline.live, offline.options], [false, ["release/3.9"]]);
});

test("a squash or a rebase on the server counts as merged; part of the work does not", async () => {
  const { api } = system({ api: { "a.txt": "1\n2\n3\n4\n5\n6\n7\n8\n9\n" } });
  const commit = (file, text) => (fs.writeFileSync(path.join(api, file), text), sh(api, "add", "-A"), sh(api, "commit", "-q", "-m", file), sh(api, "rev-parse", "HEAD"));
  sh(api, "checkout", "-q", "-b", "f");
  commit("b.txt", "b");
  const head = commit("c.txt", "c");
  sh(api, "checkout", "-q", "main");
  const part = commit("b.txt", "b");
  assert.equal(await git.contains(api, part, head), false);
  commit("other.txt", "someone else's");
  const all = commit("c.txt", "c");
  assert.equal(await git.contains(api, all, head), true);
  assert.equal(await git.isAncestor(api, head, all), false);
});

test("a push never overwrites someone else's branch, and a dry run changes nothing", async () => {
  const { api, remotes } = system({ api: { "a.txt": "1" } });
  const head = sh(api, "rev-parse", "HEAD");
  assert.equal((await git.push(api, "origin", head, "feature/x", { dry: true })).ok, true);
  assert.equal(sh(remotes.api, "branch", "--list", "feature/x"), "");
  assert.equal((await git.push(api, "origin", head, "feature/x")).ok, true);
  const other = sh(api, "commit-tree", "-m", "other", "HEAD^{tree}");
  const refused = await git.push(api, "origin", other, "feature/x");
  assert.equal(refused.ok, false);
  assert.match(refused.error, /rejected/);
  assert.equal(sh(remotes.api, "rev-parse", "feature/x"), head);
});

test("a draft is made from build files, interface files and code; it holds no address or password", async () => {
  const pom = (id, body = "") => `<project><groupId>com.mall</groupId><artifactId>${id}</artifactId>${body}</project>`;
  const dep = (id) => `<dependencies><dependency><groupId>com.mall</groupId><artifactId>${id}</artifactId></dependency></dependencies>`;
  const s = system({
    "mall-common": { "pom.xml": pom("mall-common") },
    "stock-service": {
      "pom.xml": pom("stock-service", dep("mall-common")),
      "application.yml": "spring:\n  application:\n    name: stock\n  datasource:\n    url: jdbc:mysql://10.0.0.1:3306/mall?user=root&password=s3cret\n",
      "Tx.java": 'kafkaTemplate.send("stock-changed", x);\n',
    },
    "order-service": {
      "pom.xml": pom("order-service", dep("mall-common")),
      "application.properties": "spring.application.name=order\nspring.datasource.url=jdbc:mysql://10.0.0.1:3306/mall\n",
      "Stock.java": '@FeignClient(name = "stock", contextId = "s2", path = "/x")\n@KafkaListener(topics = "stock-changed")\n',
    },
  });
  const { map, notes } = await draftSystem(git, s.dir);
  assert.deepEqual(map.repos["mall-common"].provides.map((p) => p.id), ["com.mall:mall-common"]);
  assert.deepEqual(map.repos["stock-service"].consumes, ["com.mall:mall-common"]);
  assert.deepEqual(map.repos["order-service"].consumes.map((c) => c.id ?? c), ["com.mall:mall-common", "stock", "topic:stock-changed"]);
  assert.match(notes.join(), /共用数据库 mall/);
  assert.doesNotMatch(JSON.stringify([map, notes]), /10\.0\.0\.1|s3cret/);

  map.repos["order-service"].role = "下单";
  map.repos.gateway = { path: "../elsewhere/gateway", role: "网关" };
  map.repos.common = { ...map.repos["mall-common"], provides: [{ id: "mine", kind: "file" }] };
  delete map.repos["mall-common"];
  saveSystem(s.dir, map);
  const again = await draftSystem(git, s.dir, readMap(findSystem(s.dir), s.dir));
  assert.equal(again.map.repos["order-service"].role, "下单");
  assert.deepEqual(Object.keys(again.map.repos).sort(), ["common", "gateway", "order-service", "stock-service"]);
  assert.deepEqual(again.map.repos.common.provides.map((p) => p.id), ["mine", "com.mall:mall-common"]);
  assert.equal(again.map.repos["order-service"].consumes.length, 3);
  assert.equal(findSystem(s["order-service"]).dir, s.dir);
  assert.deepEqual(deliveryOrder(Object.values(findSystem(s.dir).repos).reverse()), ["common", "gateway", "stock-service", "order-service"]);
});

test("without a map the repositories lying there are known by their directories", () => {
  const s = system({ a: { x: "1" }, b: { x: "1" } });
  assert.deepEqual(Object.keys(reposOf(s.dir).repos).sort(), ["a", "b"]);
  assert.deepEqual(Object.keys(reposOf(s.a).repos).sort(), ["a", "b"]);
  assert.deepEqual(reposOf(fresh("none")), { system: null, repos: {} });
});

test("repositories that need each other in a circle still get an order", () => {
  const r = (name, consumes) => ({ name, provides: [{ id: name }], consumes: consumes.map((id) => ({ id })) });
  assert.deepEqual(deliveryOrder([r("a", ["b"]), r("b", ["a"]), r("c", [])]), ["c", "a", "b"]);
  // What the map does not know, the tasks say; and removing something goes the other way round.
  const t = (id, repo, ...dependsOn) => ({ id, repo, dependsOn });
  assert.deepEqual(deliveryOrder([r("order", []), r("stock", [])], [t("api", "stock"), t("use", "order", "api")]), ["stock", "order"]);
  assert.deepEqual(deliveryOrder([r("stock", []), r("order", ["stock"])], [t("stop", "order"), t("drop", "stock", "stop")]), ["order", "stock"]);
});
