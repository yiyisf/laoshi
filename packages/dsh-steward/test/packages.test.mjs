import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { dropLinks, goWork, lentDir, installCommand, LENT, localRepository, markTouched, mavenOptions, modulesIn, neededBy } from "../lib/packages.mjs";
import { done, fresh, root, setup, settled, sh, start, system, T, until, verdict, write } from "./kit.mjs";

const pom = (id, { deps = [], modules = [], version = "1.0-SNAPSHOT", parent = "" } = {}) =>
  `<project>${parent ? `<parent><groupId>com.mall</groupId><artifactId>${parent}</artifactId><version>${version}</version></parent>` : "<groupId>com.mall</groupId>"}<artifactId>${id}</artifactId><version>${version}</version>${modules.map((m) => `<modules><module>${m}</module></modules>`).join("")}<dependencies>${deps.map((d) => `<dependency><groupId>com.mall</groupId><artifactId>${d}</artifactId><version>1.0</version></dependency>`).join("")}</dependencies></project>`;
const files = (dir, all) => {
  for (const [f, t] of Object.entries(all)) (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), write(dir, f, t));
  return dir;
};
const git = { files: async (dir, [name]) => fs.readdirSync(dir, { recursive: true }).map((f) => f.split(path.sep).join("/")).filter((f) => path.posix.basename(f) === name).sort() };
const read = async (repo, all, touched = []) => markTouched(await modulesIn(git, files(fresh("mod"), all)), touched).map((m) => ({ ...m, repo }));

test("two services that use each other's API package need the packages, not each other", async () => {
  const service = (own, other) => ({ "pom.xml": pom(own, { modules: ["api", "app"] }), "api/pom.xml": pom(`${own}-api`, { parent: own }), "app/pom.xml": pom(`${own}-app`, { parent: own, deps: [`${own}-api`, `${other}-api`] }) });
  const order = await read("order", service("order", "user"), ["api/A.java"]);
  const user = await read("user", service("user", "order"), ["api/B.java", "app/C.java"]);
  const all = [...order, ...user];
  assert.deepEqual(neededBy(order, all).map((m) => m.id), ["com.mall:user-api"]);
  assert.deepEqual(neededBy(user, all).map((m) => m.id), ["com.mall:order-api"]);
  assert.equal(installCommand(order.find((m) => m.dir === "api"), order, "mvn"), "mvn -q -B -DskipTests -pl api -am install");
  assert.equal(installCommand(order.find((m) => m.dir === "."), order, "mvn"), "mvn -q -B -DskipTests -N install");
});

test("a package is needed through another one, and comes first; what the change did not touch is not built", async () => {
  const base = await read("base", { "pom.xml": pom("base") }, ["src/B.java"]);
  const mid = await read("mid", { "pom.xml": pom("mid", { deps: ["base"] }) }, ["src/M.java"]);
  const idle = await read("idle", { "pom.xml": pom("idle", { deps: ["base"] }) });
  const app = await read("app", { "pom.xml": pom("app", { deps: ["mid", "idle"] }) });
  assert.deepEqual(neededBy(app, [...app, ...mid, ...idle, ...base]).map((m) => m.id), ["com.mall:base", "com.mall:mid"]);
});

test("a build outside the root build is run by its own file", async () => {
  const m = await read("r", { "pom.xml": pom("r"), "libs/pom.xml": pom("libs", { modules: ["x"] }), "libs/x/pom.xml": pom("x") });
  assert.equal(installCommand(m.find((x) => x.id === "com.mall:x"), m, "mvn"), "mvn -q -B -DskipTests -f libs/pom.xml -pl x -am install");
});

test("Maven's own words name the local repository; its settings keep what was there", () => {
  assert.equal(localRepository("[DEBUG] Reading user settings\n[DEBUG] Using local repository at D:\\maven\\repo\r\n[INFO] x"), "D:\\maven\\repo");
  assert.equal(localRepository("[DEBUG] Using manager EnhancedLocalRepositoryManager with priority 10.0 for /home/a/.m2/repository\n"), "/home/a/.m2/repository");
  assert.equal(localRepository("sh: mvn: not found"), null);
  assert.equal(mavenOptions("/t/m2", "/h/m2", { before: "-Xmx1g", platform: "linux" }), "-Xmx1g -Dmaven.repo.local=/t/m2 -Dmaven.repo.local.tail=/h/m2");
  assert.equal(mavenOptions("C:\\t t\\m2", null, { before: "", platform: "win32" }), '"-Dmaven.repo.local=C:\\t t\\m2"');
  assert.throws(() => mavenOptions("/t t/m2", null, { before: "", platform: "linux" }), /空格/);
});

test("a Go workspace has the newest version its modules ask for", async () => {
  const [lib] = await read("lib", { "go.mod": "module git.corp.com/mall/lib\n\ngo 1.21\n" });
  const [svc] = await read("svc", { "go.mod": "module git.corp.com/mall/svc\n\ngo 1.9\n\nrequire (\n\tgit.corp.com/mall/lib v1.2.0 // x\n)\n" });
  assert.deepEqual(svc.refs.map((r) => r.id), ["git.corp.com/mall/lib"]);
  assert.equal(goWork([{ ...svc, at: "/w/svc" }, { ...lib, at: "/w/lib" }]), 'go 1.21\n\nuse (\n\t"/w/svc"\n\t"/w/lib"\n)\n');
});

test("links left where the program writes are removed, not followed", { skip: process.platform === "win32" && "links need a right there" }, () => {
  const [tree, away] = [files(fresh("tree"), { "a.txt": "" }), files(fresh("away"), { "keep.txt": "kept" })];
  fs.symlinkSync(away, path.join(tree, LENT));
  const dir = lentDir(tree);
  assert.equal(fs.lstatSync(dir).isSymbolicLink(), false);
  fs.mkdirSync(path.join(dir, "m2/com"), { recursive: true });
  fs.symlinkSync(away, path.join(dir, "m2/com/mall"));
  dropLinks(path.join(dir, "m2"));
  assert.deepEqual(fs.readdirSync(path.join(dir, "m2/com")), []);
  assert.deepEqual(fs.readdirSync(away), ["keep.txt"]);
});

// ---- in the engine, with a stand-in for Maven: `install` copies lib.txt into the repository it is told to use

const bin = path.join(root, "bin");
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "mvn"), `#!/bin/sh
case "$*" in *validate*) echo "[DEBUG] Using local repository at ${root}/personal"; exit 0;; esac
repo=$(echo "$MAVEN_OPTS" | tr ' ' '\\n' | sed -n 's/^-Dmaven.repo.local=//p')
echo "$PWD $*" >> ${root}/mvn.log
grep -q broken lib.txt && { echo "COMPILATION ERROR"; exit 1; }
mkdir -p "$repo" && cp lib.txt "$repo/lib.txt" && echo built > target.txt
`, { mode: 0o755 });
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
const uses = 'r=$(echo "$MAVEN_OPTS" | tr " " "\\n" | sed -n "s/^-Dmaven.repo.local=//p"); grep -q new "$r/lib.txt"';
const lib = { "pom.xml": pom("common"), "lib.txt": "old\n" };
const app = { "pom.xml": pom("order", { deps: ["common"] }), "a.txt": "a\n" };
const mission = (s, extra = {}) => ({ branch: "feature/x", repos: ["common", "order"].map((name) => ({ name, path: s[name], baseBranch: "main", checks: name === "order" ? [uses] : [], taskChecks: [], standing: [], provides: [], consumes: [] })), contracts: [], unaffected: [], ...extra });
const posix = { skip: process.platform === "win32" && "the stand-in is a POSIX script" };

test("a changed package reaches the check, the worker and the reviewer next door, and nothing of it is committed", posix, async () => {
  const s = system({ common: lib, order: app });
  const { engine, seen } = setup(({ task, role, cwd }) => {
    if (role === "评审") return verdict("pass");
    write(cwd, task === "lib" ? "lib.txt" : "a.txt", "new\n");
    return done();
  }, { baseline: false });
  const m = await start(engine, s.dir, [T("lib", { repo: "common" }), T("use", { repo: "order", depends_on: ["lib"], checks: [uses], review: true })], mission(s, { checks: [uses] }));
  await settled(engine, m, "ready");
  const use = seen.turns.filter((t) => t.task === "use");
  assert.equal(use.length, 2);
  for (const t of use) assert.match(t.prompt, new RegExp(`MAVEN_OPTS.*-Dmaven\\.repo\\.local=${t.cwd}/${LENT}/m2 -Dmaven\\.repo\\.local\\.tail=${root}/personal`));
  assert.doesNotMatch(seen.turns.find((t) => t.task === "lib").prompt, /MAVEN_OPTS/);
  assert.equal(fs.readFileSync(path.join(root, "mvn.log"), "utf8").trim().split("\n").filter((l) => l.includes(m.id)).length, 1, "built once for one commit");
  assert.equal(fs.existsSync(path.join(root, "personal")), false);
  for (const r of m.repos) assert.deepEqual(sh(s[r.name], "diff", "--name-only", "main", "feature/x").split("\n"), [r.name === "common" ? "lib.txt" : "a.txt"]);
  assert.deepEqual(m.shared, [{ id: "com.mall:common", kind: "maven", version: "1.0-SNAPSHOT", repo: "common", users: ["order"] }]);
  await until(() => seen.notices.length, "the report");
  assert.match(seen.notices.join("\n"), /公共包 com\.mall:common 1\.0-SNAPSHOT 还没有正式发布/);
  const at = path.dirname(path.dirname(m.repos[0].tree.path));
  await engine.cancel(m.id);
  assert.equal(fs.existsSync(path.join(at, "main")), false, "nothing is left behind");
});

test("a package that does not build stops the one who needs it, with the reason", posix, async () => {
  const s = system({ common: lib, order: app });
  const { engine, seen } = setup(({ task, cwd }) => (write(cwd, task === "lib" ? "lib.txt" : "a.txt", "broken\n"), done()), { baseline: false });
  const m = await start(engine, s.dir, [T("lib", { repo: "common" }), T("use", { repo: "order", depends_on: ["lib"] })], mission(s));
  await settled(engine, m, "running");
  const t = m.tasks.find((x) => x.id === "use");
  assert.equal(t.status, "blocked");
  assert.match(t.problem.text, /公共包 com\.mall:common（common）没有构建成功[\s\S]*COMPILATION ERROR/);
  assert.equal(seen.turns.filter((x) => x.task === "use").length, 0, "no worker was started for nothing");
  await engine.cancel(m.id);
});

test("without Maven on this machine the work goes on, and the result says what was not shown", posix, async () => {
  const s = system({ common: lib, order: app });
  const { engine, seen, ports } = setup(({ task, cwd }) => (write(cwd, task === "lib" ? "lib.txt" : "a.txt", "new\n"), done()), { baseline: false });
  const run = ports.run;
  ports.run = async (r) => (r.command.startsWith("mvn") ? { ok: false, code: 127, output: "sh: mvn: not found" } : run(r));
  const m = await start(engine, s.dir, [T("lib", { repo: "common" }), T("use", { repo: "order", depends_on: ["lib"] })], { ...mission(s), repos: mission(s).repos.map((r) => ({ ...r, checks: [] })) });
  await settled(engine, m, "ready");
  assert.doesNotMatch(seen.turns.map((t) => t.prompt).join(), /MAVEN_OPTS/);
  assert.match(engine.unproven(m), /order 检查时用的是已发布的旧版本/);
  await engine.cancel(m.id);
});
