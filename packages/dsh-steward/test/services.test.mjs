import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { addressName, broke, findConfig, inspectCode, isolation, listening, mask, portIn, runOf, secretValues, settingsIn } from "../lib/services.mjs";
import { createGit } from "../lib/git.mjs";
import { checkSystem, draftSystem } from "../lib/system.mjs";
import { done, fresh, setup, settled, sh, start, system, T, until, write } from "./kit.mjs";

test("consumers are read from the code, with names from constants and settings", () => {
  const java = (args) => ["src/main/java/L.java", `class L { static final String G = "g-const";\n// @RocketMQMessageListener(consumerGroup = "commented", topic = "x")\n@RocketMQMessageListener(${args}) class A {} }`];
  const yml = ["src/main/resources/application.yml", "mq:\n  topic: stock-${mq.env:dev}\nspring:\n  application:\n    name: order-service\n"];
  const found = (args, given) => inspectCode([java(args), yml], given);
  assert.deepEqual(found('consumerGroup = Const.G, topic = "${mq.topic}", selectorExpression = "a || b"').listeners, [{ group: "g-const", topic: "stock-dev" }]);
  assert.equal(found('topic = "t", consumerGroup = "g"').service, "order-service");
  assert.deepEqual(found('topic = "t", consumerGroup = "${mq.group}"').unknown, ["L.java 的 @RocketMQMessageListener 读不出消费组"]);
  assert.deepEqual(found('topic = "t", consumerGroup = "${mq.group}"', { "mq.group": "g1" }).listeners, [{ group: "g1", topic: "t" }]);
  assert.equal(found('topic = "a" + X, consumerGroup = "g"').unknown.length, 1, "a name put together in code is not guessed");
});

test("what no setting holds back is named", () => {
  const d = (code, name = "src/main/java/A.java") => inspectCode([[name, code]]).dangers.join();
  assert.match(d("@Scheduled(cron = \"0 0 * * * ?\") void x() {}"), /定时任务.*A\.java/);
  assert.match(d("@XxlJob(\"a\")"), /XXL-JOB/);
  assert.match(d("new DefaultMQPushConsumer(\"g\")"), /抢消息/);
  assert.match(d("rocketMQTemplate.asyncSend(topic, m)"), /会发消息/);
  assert.match(d("select 1", "src/main/resources/db/migration/V1__a.sql"), /数据库脚本/);
  assert.equal(d("// @Scheduled\nclass A {}"), "");
});

test("a service is kept to itself, and a project's settings cannot undo that", () => {
  const s = isolation({ port: 1234, listeners: [{ group: "g.a", topic: "t" }], peers: { "stock-service": "http://127.0.0.1:5" }, properties: { "spring.flyway.enabled": true, "spring.cloud.nacos.discovery.register-enabled": true } });
  assert.equal(s["spring.cloud.nacos.discovery.register-enabled"], false);
  assert.equal(s["spring.flyway.enabled"], true);
  assert.equal(s["rocketmq.consumer.listeners[g.a][t]"], false);
  assert.equal(s["spring.cloud.discovery.client.simple.instances[stock-service][0].uri"], "http://127.0.0.1:5");
  assert.equal(s["stock-service.ribbon.listOfServers"], "127.0.0.1:5");
});

test("a log tells the port, and what a remote configuration turned on again", () => {
  assert.equal(portIn("Tomcat initialized with port(s): 1 (http)\nTomcat started on port(s): 9911 (http) with context path ''"), 9911);
  assert.equal(portIn("Tomcat started on port 8281 (http) with context path '/'"), 8281);
  assert.equal(portIn("starting"), null);
  assert.match(broke("nacos registry, DEFAULT_GROUP order-service 127.0.0.1:99 register finished"), /注册/);
  assert.match(broke("running container: DefaultRocketMQListenerContainer{consumerGroup='G1', namespace=''"), /G1/);
  assert.equal(broke("Started App in 3 seconds"), null);
});

test("passwords are found among settings and not shown", () => {
  const s = settingsIn("a.yml", "spring:\n  datasource:\n    password: p@ss1\n    url: jdbc:mysql://h/db\nredis: redis://:r3dis@h:1\nname: order\nak: ${AK}\n");
  assert.deepEqual(secretValues(s).sort(), ["p@ss1", "r3dis"]);
  assert.deepEqual(secretValues({ PLAIN: "value" }, ["PLAIN"]), ["value"]);
  assert.equal(mask("login p@ss1 failed", ["p@ss1"]), "login ****** failed");
  assert.deepEqual(settingsIn(".env", "export A='1'\n# x\nB=2\n"), { A: "1", B: "2" });
  assert.equal(addressName("stock-service"), "STOCK_SERVICE_URL");
});

test("the map says how to run a service, inside the repository only", () => {
  const problems = [];
  runOf("a", { start: "node a.js", config: ["../x.yml", "/etc/passwd"], env: ["A B"], ready: "health" }, problems);
  assert.equal(problems.length, 5);
  assert.equal(checkSystem({ repos: { a: { path: "a" } } }, "/x").repos.a.run, null);
  const own = fresh("own");
  fs.mkdirSync(path.join(own, "order"), { recursive: true });
  write(own, "app.yml", "");
  assert.equal(findConfig("conf/app.yml", { checkout: own, name: "order", own }), path.join(own, "app.yml"));
  write(path.join(own, "order"), "app.yml", "");
  assert.equal(findConfig("conf/app.yml", { checkout: own, name: "order", own }), path.join(own, "order", "app.yml"));
});

test("a scan finds the service and its settings that are not in git", async () => {
  const s = system({ order: { "pom.xml": "<project><groupId>g</groupId><artifactId>o</artifactId></project>", "App.java": "@SpringBootApplication class App {}", ".gitignore": "application-dev.yml\ntarget/\n" } });
  write(s.order, "application-dev.yml", "password: x\n");
  const { map } = await draftSystem(createGit({ noHooksDir: fresh("hooks") }), s.dir);
  assert.deepEqual(map.repos.order.run, { config: ["application-dev.yml"] });
});

// ---- in the engine, with small Node services

const server = (reply) => `import http from "node:http"; import fs from "node:fs";
const port = Number(process.argv[2]);
console.log("password is " + fs.readFileSync("dev.env", "utf8"));
http.createServer(async (q, r) => { try { r.end(await (${reply})()); } catch (e) { r.statusCode = 500; r.end(String(e)); } }).listen(port, "127.0.0.1");
`;
const ask = `node --input-type=module -e "const r = await fetch(process.env.ORDER_URL); const t = await r.text(); console.log(t, process.env.DB); process.exit(t === 'order+stock new' ? 0 : 1)"`;
const files = (reply) => ({ "server.mjs": server(reply), "say.txt": "old", ".gitignore": "dev.env\n" });
const both = () => {
  const s = system({ stock: files('async () => "stock " + fs.readFileSync("say.txt", "utf8")'), order: files('async () => "order+" + (await (await fetch(process.env.STOCK)).text())') });
  for (const n of ["stock", "order"]) write(s[n], "dev.env", "DB_PASSWORD=hunter22\n");
  return s;
};
const run = (extra = {}) => ({ service: "", module: ".", build: "", start: "node server.mjs {port}", ready: "", config: ["dev.env"], env: [], properties: {}, addresses: {}, ...extra });
const mission = (s, extra = {}) => ({ branch: "feature/x", repos: ["stock", "order"].map((name) => ({ name, path: s[name], baseBranch: "main", checks: [], taskChecks: [], standing: [], provides: [], consumes: [], run: run(name === "order" ? { addresses: { STOCK: "stock" } } : {}) })), contracts: [], unaffected: [], services: ["stock", "order"], accepted: [], checks: [ask], ...extra });

test("the changed services run together for the joint check, and are gone afterwards", async () => {
  const s = both();
  const { engine, ports } = setup(({ cwd }) => (write(cwd, "say.txt", "new"), done()), { baseline: false });
  const urls = [];
  const inner = ports.run;
  ports.run = (r) => (r.env?.ORDER_URL && urls.push(r.env.ORDER_URL, r.env.STOCK_URL), inner(r));
  const m = await start(engine, s.dir, [T("a", { repo: "stock" })], mission(s));
  await settled(engine, m, "ready", "attention");
  assert.equal(m.status, "ready", m.problem);
  assert.deepEqual(m.joint.services.map((x) => [x.repo, x.commit === m.repos.find((r) => r.name === x.repo).at]).sort(), [["order", true], ["stock", true]]);
  assert.equal(urls.length, 2);
  for (const u of urls) assert.equal(await listening(Number(new URL(u).port)), false, "stopped");
  for (const r of m.repos) assert.equal(fs.existsSync(path.join(r.tree.path, "dev.env")), false, "settings are taken away again");
  assert.equal(sh(s.stock, "diff", "--name-only", "main", "feature/x"), "say.txt");
  await engine.cancel(m.id);
});

test("a failing joint check shows the services' logs without their passwords", async () => {
  const s = both();
  const { engine, seen } = setup(({ cwd }) => (write(cwd, "say.txt", "wrong"), done()), { baseline: false });
  const m = await start(engine, s.dir, [T("a", { repo: "stock" })], mission(s));
  await settled(engine, m, "attention");
  await until(() => seen.notices.length, "the report");
  assert.match(seen.notices.join(), /password is DB_PASSWORD=\*{6}/);
  assert.doesNotMatch(JSON.stringify(m) + seen.notices.join(), /hunter22/);
  assert.equal(m.joint.ok, false);
  await engine.cancel(m.id);
});

test("a missing setting stops before anything starts, and only the check is repeated once it is there", async () => {
  const s = both();
  fs.renameSync(path.join(s.order, "dev.env"), path.join(s.order, "gone"));
  const { engine, seen } = setup(({ cwd }) => (write(cwd, "say.txt", "new"), done()), { baseline: false });
  const m = await start(engine, s.dir, [T("a", { repo: "stock" })], mission(s));
  await settled(engine, m, "attention");
  assert.match(m.problem, /order：找不到配置文件 dev\.env/);
  fs.renameSync(path.join(s.order, "gone"), path.join(s.order, "dev.env"));
  engine.recheck(m.id);
  await settled(engine, m, "ready");
  assert.equal(seen.turns.length, 1, "no worker was asked again");
  await engine.cancel(m.id);
});

test("a service that registers itself all the same is stopped at once", async () => {
  const s = both();
  const { engine } = setup(({ cwd }) => (write(cwd, "server.mjs", `${server('async () => ""')}\nconsole.log("nacos registry, DEFAULT_GROUP stock 1.1.1.1:1 register finished");`), done()), { baseline: false });
  const m = await start(engine, s.dir, [T("a", { repo: "stock" })], mission(s));
  await settled(engine, m, "attention");
  assert.match(m.problem, /stock 已经注册到 Nacos，已经停掉/);
  await engine.cancel(m.id);
});

test("code that could disturb others is not started before the person agreed", async () => {
  const s = both();
  const { engine } = setup(({ cwd }) => (write(cwd, "Job.java", "@Scheduled class Job {}"), write(cwd, "say.txt", "new"), done()), { baseline: false });
  const m = await start(engine, s.dir, [T("a", { repo: "stock" })], mission(s));
  await settled(engine, m, "attention");
  assert.match(m.problem, /还没有同意的情况[\s\S]*stock：有定时任务/);
  engine.recheck(m.id, (await engine.survey(m.repos[0], m.repos[0].at)).dangers);
  await settled(engine, m, "ready");
  await engine.cancel(m.id);
});

// ---- while the repositories are merged one after the other

/** The order service answers only when the stock service's words start the way it expects. */
const pair = () => {
  const s = system({
    stock: { ...files('async () => fs.readFileSync("say.txt", "utf8")') },
    order: { ...files('async () => { const t = await (await fetch(process.env.STOCK)).text(); if (!t.startsWith(fs.readFileSync("say.txt", "utf8"))) throw new Error("not understood: " + t); return t; }') },
  });
  for (const n of ["stock", "order"]) write(s[n], "dev.env", "X=1\n");
  return s;
};
const status = (code) => `node --input-type=module -e "const r = await fetch(process.env.ORDER_URL); console.log(await r.text()); process.exit(r.status === ${code} ? 0 : 1)"`;
const change = async (words, extra = {}) => {
  const s = pair();
  const { engine } = setup(({ task, cwd }) => (write(cwd, "say.txt", words[task]), done()), { baseline: false });
  const m = await start(engine, s.dir, [T("stock", { repo: "stock" }), T("order", { repo: "order", depends_on: ["stock"] })], mission(s, { checks: [status(200)], stepChecks: [status(200)], ...extra }));
  await settled(engine, m, "ready", "attention");
  assert.equal(m.status, "ready", m.problem);
  for (const n of ["stock", "order"]) assert.equal(sh(s[n], "worktree", "list").split("\n").length, 2, "only the merged result is left");
  assert.deepEqual(["before", "step"].filter((d) => fs.existsSync(engine.treeDir(m, d))), []);
  const said = engine.unproven(m);
  await engine.cancel(m.id);
  return { m, said };
};

test("a change that the old version understands works halfway", async () => {
  const { m, said } = await change({ stock: "old and more", order: "old and" });
  assert.deepEqual(m.steps.map((x) => [x.merged, x.waiting, x.ok]), [[["stock"], ["order"], true]]);
  assert.notEqual(m.steps[0].commits.order, m.repos.find((r) => r.name === "order").at);
  assert.doesNotMatch(said, /没合并时|合并到一半/);
});

test("one that the old version does not understand is reported, not sent back", async () => {
  const { m, said } = await change({ stock: "new", order: "new" });
  assert.equal(m.steps[0].ok, false);
  assert.match(m.steps[0].tail, /not understood: new/);
  assert.match(said, /stock 已合并、order 还没合并时，原来的用法不能用.*要么一起上线/);
});

test("a check that never held before proves nothing about the states in between", async () => {
  // At the end the order service fails as asked; before the change it did not.
  const { m, said } = await change({ stock: "new", order: "other" }, { checks: [status(500)], stepChecks: [status(500).replace("500", "501 || process.env.ORDER_URL && r.status === 500 && (await import('node:fs')).readFileSync('order/say.txt', 'utf8') === 'other'")] });
  assert.equal(m.steps[0].ok, null);
  assert.match(said, /没有检查成：同样的用法在改动之前就不通过/);
});
