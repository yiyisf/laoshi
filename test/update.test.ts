// `laoshi update` / `laoshi upgrade` (bin/update.mjs, ADR 0009): versions side by side, what is
// installed without asking, switching back, and what is cleaned up. npm and paseo are stand-ins;
// every "version" is this checkout with another version number.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cleanUp } from "../bin/update.mjs";
import { newer, rootOfProgram, versionDirOf } from "../bin/versions.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const NAME = PKG.name as string;
const LONG_AGO = "2026-01-01T00:00:00.000Z";

const COPY_KIT = `
export function copyKit(dest, version, patch = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(${JSON.stringify(ROOT)}, dest, { recursive: true, filter: (src) => !/[\\\\/](\\.git|node_modules|evals|site|site-dist|docs|design|test|e2e|dist-expert|dist-intranet)$/.test(src) });
  fs.symlinkSync(${JSON.stringify(path.join(ROOT, "node_modules"))}, path.join(dest, "node_modules"), "junction");
  for (const f of ["package.json", "adapters/paseo/plugin/package.json", "adapters/dsh/plugin/package.json"]) {
    const file = path.join(dest, f);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), version, ...(f === "package.json" ? patch : {}) }));
  }
}
`;

// registry.json: { tags: { latest, beta }, versions: { "<v>": { publishedAt, manifest, broken } } }
const FAKE_NPM = `import fs from "node:fs";
import path from "node:path";
${COPY_KIT}
const args = process.argv.slice(2).filter((a) => a !== "--json");
fs.appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
const registry = JSON.parse(fs.readFileSync(process.env.FAKE_REGISTRY, "utf8"));
const fail = (text) => { console.error(text); process.exit(1); };
if (registry.down) fail("npm error code ENOTFOUND");
const resolve = (spec) => { const v = spec.slice(spec.lastIndexOf("@") + 1); return registry.tags[v] ?? v; };
if (args[0] === "view" && args[2] === "dist-tags") console.log(JSON.stringify(registry.tags));
else if (args[0] === "view") {
  const v = resolve(args[1]);
  if (!registry.versions[v]) fail("npm error code E404");
  const time = Object.fromEntries(Object.entries(registry.versions).filter(([, i]) => i.publishedAt).map(([k, i]) => [k, i.publishedAt]));
  console.log(JSON.stringify({ version: v, engines: { node: ">=22" }, laoshiUpdate: ${JSON.stringify(PKG.laoshiUpdate)}, ...registry.versions[v].manifest, time }));
} else if (args[0] === "install") {
  const v = resolve(args.at(-1));
  const kit = path.join(args[args.indexOf("--prefix") + 1], "node_modules", ...${JSON.stringify(NAME)}.split("/"));
  copyKit(kit, v);
  if (registry.versions[v].broken) fs.writeFileSync(path.join(kit, "bin", "req.mjs"), "throw new Error('broken build');");
} else if (args[0] === "config") console.log("https://registry.npmjs.org/");
else process.exit(1);
`;

type Registry = { down?: boolean; tags: Record<string, string>; versions: Record<string, { publishedAt?: string | null; manifest?: object; broken?: boolean }> };

/** A machine with 1.0.0 installed the way npm does, for Paseo. */
function machine(installArgs: string[] = [], version = "1.0.0") {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-update-")));
  const user = path.join(base, "user");
  const home = path.join(user, ".laoshi");
  fs.mkdirSync(user);
  const npm = path.join(base, "fake-npm.mjs");
  fs.writeFileSync(npm, FAKE_NPM);
  const global = path.join(base, "global", "lib", "node_modules", ...NAME.split("/"));
  const copier = path.join(base, "copy.mjs");
  fs.writeFileSync(copier, `import fs from "node:fs";\nimport path from "node:path";\n${COPY_KIT}\ncopyKit(process.argv[2], process.argv[3]);`);
  assert.equal(spawnSync(process.execPath, [copier, global, version]).status, 0);
  const windows = process.platform === "win32";
  const paseo = path.join(base, windows ? "paseo.cmd" : "paseo");
  const fake = path.join(ROOT, "adapters", "paseo", "test", "fake-paseo.mjs");
  fs.writeFileSync(paseo, windows ? `@echo off\r\n"${process.execPath}" "${fake}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: user,
    USERPROFILE: user,
    LAOSHI_NPM: npm,
    FAKE_NPM_LOG: path.join(base, "npm.log"),
    FAKE_REGISTRY: path.join(base, "registry.json"),
    LAOSHI_PASEO_BIN: paseo,
    FAKE_PASEO_CONFIG: path.join(base, "paseo.json"),
  };
  for (const key of ["LAOSHI_HOME", "REQ_KIT_HOME", "LAOSHI_UPDATE", "CI", "PASEO_AGENT_ID", "DSH_HOME"]) delete env[key];
  const run = (script: string, args: string[], extra: NodeJS.ProcessEnv = {}) => {
    const r = spawnSync(process.execPath, [script, ...args], { env: { ...env, ...extra }, cwd: base, encoding: "utf8", timeout: 120_000 });
    return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
  };
  const json = (file: string) => JSON.parse(fs.readFileSync(path.join(home, file), "utf8"));
  const m = {
    base,
    user,
    home,
    global,
    env,
    json,
    /** The `laoshi` command on PATH: the copy npm installed first. */
    laoshi: (...args: string[]) => run(path.join(global, "bin", "req.mjs"), args, { LAOSHI_UPDATE: "off" }),
    /** What the background check does, now. */
    auto: (extra: NodeJS.ProcessEnv = {}) => run(path.join(json("install.json").root, "bin", "update.mjs"), ["--auto"], extra),
    publish: (r: Registry) => fs.writeFileSync(path.join(base, "registry.json"), JSON.stringify(r)),
    setUpdate: (update: object) => fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ ...json("config.json"), update })),
    current: () => json("install.json").version as string,
    state: () => json("update.json"),
    log: () => (fs.existsSync(path.join(home, "logs", "update.log")) ? fs.readFileSync(path.join(home, "logs", "update.log"), "utf8") : ""),
    npmCalls: () => (fs.existsSync(path.join(base, "npm.log")) ? fs.readFileSync(path.join(base, "npm.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; cwd: string }) : []),
    skill: () => fs.readFileSync(path.join(user, ".agents", "skills", "laoshi", "SKILL.md"), "utf8"),
    kitOf: (v: string) => path.join(home, "versions", v, "node_modules", ...NAME.split("/")),
  };
  const installed = run(path.join(global, "bin", "install.mjs"), ["--platform", "paseo", ...installArgs]);
  assert.equal(installed.code, 0, installed.out);
  return m;
}

const release = (latest: string, more: Partial<Registry["versions"][string]> = {}): Registry => ({ tags: { latest }, versions: { [latest]: { publishedAt: LONG_AGO, ...more } } });
const run1 = (m: ReturnType<typeof machine>, extra: NodeJS.ProcessEnv) => {
  const r = spawnSync(process.execPath, [path.join(m.global, "bin", "req.mjs"), "index"], { env: { ...m.env, LAOSHI_UPDATE: "off", ...extra }, encoding: "utf8" });
  return `${r.stdout}${r.stderr}`;
};
const slash = (p: string) => p.split(path.sep).join("/");

test("版本比较与安装位置", () => {
  assert.ok(newer("0.5.0", "0.5.0-beta.1") && !newer("0.4.1", "0.5.0-beta.1"));
  assert.ok(newer("0.5.0-beta.10", "0.5.0-beta.2") && newer("0.10.0", "0.9.9") && newer("1.0.0-beta.1", "1.0.0-beta"));
  assert.ok(!newer("1.0.0", "1.0.0") && !newer("unknown", "1.0.0"));
  assert.equal(rootOfProgram("/r/versions/1.0.0/node_modules/@a/b"), "/r");
  assert.equal(rootOfProgram("/r/npm/lib/node_modules/@a/b"), "/r");
  assert.equal(rootOfProgram("/home/u/.nvm/versions/node/v22.1.0/lib/node_modules/@a/b"), null, "nvm 的目录不是安装根");
  assert.equal(versionDirOf("/r/npm/lib/node_modules/@a/b"), null);
});

test("发布信息：状态格式的版本与引擎一致，更新程序随安装包提供", () => {
  assert.equal(PKG.laoshiUpdate.auto, true);
  assert.match(fs.readFileSync(path.join(ROOT, "engine", "src", "state.ts"), "utf8"), new RegExp(`STATE_VERSION = ${PKG.laoshiUpdate.stateVersion};`));
});

test("自动更新：程序、skill、插件一起换到新版本；PATH 上的命令跟着换；换回后不再自动装回", () => {
  const m = machine();
  m.publish(release("1.1.0"));
  const r = m.auto();
  assert.equal(r.code, 0, m.log());
  assert.equal(m.current(), "1.1.0", m.log());
  assert.equal(m.json("install.json").root, m.kitOf("1.1.0"));
  assert.ok(m.skill().includes(slash(m.kitOf("1.1.0"))), "skill 指向新版本");
  assert.equal(m.json("paseo-plugin/package.json").version, "1.1.0");
  assert.equal(m.state().status, "updated");
  assert.ok(m.npmCalls().every((c) => fs.realpathSync(c.cwd) === m.home), "npm 不在项目目录中运行，不读项目的 .npmrc");
  assert.ok(fs.existsSync(path.join(m.global, "package.json")), "原来的版本还在");

  assert.doesNotMatch(run1(m, { LAOSHI_NO_NOTICE: "1" }), /已自动更新/, "由别的命令调用时不提示");
  const first = m.laoshi("index");
  assert.match(first.out, /已自动更新到 1\.1\.0（原来是 1\.0\.0）/);
  assert.doesNotMatch(m.laoshi("index").out, /已自动更新/, "只提示一次");
  assert.match(m.laoshi("version").out, /laoshi 1\.1\.0/);
  assert.equal(JSON.parse(m.laoshi("api", "version").stdout).data.update.status, "updated");

  // What a command starts (a pipeline, its agents) finds the version in use through PATH too.
  const probe = path.join(m.kitOf("1.1.0"), "bin", "install.mjs.probe");
  const doctor = path.join(m.kitOf("1.1.0"), "bin", "req-doctor.mjs");
  const original = fs.readFileSync(doctor, "utf8");
  fs.writeFileSync(doctor, `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(probe)}, String(process.env.LAOSHI_NO_FORWARD ?? ""));\n`);
  m.laoshi("doctor");
  fs.writeFileSync(doctor, original);
  assert.equal(fs.readFileSync(probe, "utf8"), "", "转发的标记不传给子进程");

  const back = m.laoshi("update", "rollback");
  assert.equal(back.code, 0, back.out);
  assert.equal(m.current(), "1.0.0");
  assert.ok(m.skill().includes(slash(m.global)));
  assert.equal(m.json("paseo-plugin/package.json").version, "1.0.0");
  m.auto();
  assert.equal(m.current(), "1.0.0", "换回的版本不会再自动装上");
  assert.equal(m.state().status, "held");
  m.publish(release("1.2.0"));
  m.auto();
  assert.equal(m.current(), "1.2.0", "更新的版本照常自动安装");
});

test("不满足条件时不自动安装，并说明原因", () => {
  const m = machine();
  const project = path.join(m.base, "shop");
  fs.mkdirSync(path.join(m.home, "index"), { recursive: true });
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(m.home, "index", "a.json"), JSON.stringify({ repo: project, featureDir: "docs/features/x" }));
  const cases: Array<[string, Registry, string, RegExp]> = [
    ["发布不满 24 小时", release("1.1.0", { publishedAt: new Date(Date.now() - 3_600_000).toISOString() }), "waiting", /不满 24 小时/],
    ["镜像没有发布时间：从第一次看到算起", release("1.1.1", { publishedAt: null }), "waiting", /不满 24 小时/],
    ["不建议使用", release("1.1.2", { manifest: { deprecated: "bad" } }), "blocked", /不建议使用/],
    ["需要人工升级", release("1.1.3", { manifest: { laoshiUpdate: { auto: false, stateVersion: PKG.laoshiUpdate.stateVersion } } }), "blocked", /需要人工升级/],
    ["状态格式不同", release("1.1.4", { manifest: { laoshiUpdate: { auto: true, stateVersion: 99 } } }), "blocked", /状态格式不同/],
    ["不支持本机的平台", release("1.1.5", { manifest: { reqKit: { paseo: ">=9.0.0" } } }), "blocked", /不支持本机的 paseo 0\.11\.2/],
    ["Node.js 太旧", release("1.1.6", { manifest: { engines: { node: ">=99" } } }), "blocked", /需要 Node\.js/],
    ["没有更新的版本：不降级", release("0.9.0"), "current", /已是最新/],
  ];
  for (const [name, registry, status, message] of cases) {
    m.publish(registry);
    m.auto();
    assert.equal(m.state().status, status, `${name}：${m.log()}`);
    assert.match(m.state().message, message, name);
  }
  fs.writeFileSync(path.join(project, ".laoshi.json"), JSON.stringify({ requiredVersion: ">=1.0.0 <1.1.0" }));
  m.publish(release("1.1.7"));
  m.auto();
  assert.match(m.state().message, /项目 shop要求 laoshi/);

  m.publish({ ...release("1.1.8"), down: true });
  assert.equal(m.auto().code, 1);
  assert.ok(Date.parse(m.state().nextCheckAt) > Date.now() + 3_600_000, "断网后几小时再试，不会每次都试");

  fs.rmSync(path.join(project, ".laoshi.json"));
  m.setUpdate({ mode: "notify" });
  m.publish(release("1.1.9"));
  m.auto();
  assert.match(m.laoshi("index").out, /有新版本 1\.1\.9（当前 1\.0\.0）.*laoshi update now/);
  m.auto();
  assert.doesNotMatch(m.laoshi("index").out, /有新版本/, "同一个版本只提醒一次");
  assert.equal(m.current(), "1.0.0");
  assert.equal(m.npmCalls().some((c) => c.args[0] === "install"), false);
});

test("新版本不能启动时不切换；切换后插件不能运行时换回原来的版本和配置", () => {
  const m = machine();
  m.publish(release("1.1.0", { broken: true }));
  m.auto();
  assert.equal(m.current(), "1.0.0");
  assert.match(m.state().message, /不能正常启动/);
  assert.deepEqual(fs.readdirSync(path.join(m.home, "versions")), [], "不留下装坏的版本");
  assert.equal(m.state().hold, "1.1.0");

  m.publish(release("1.2.0"));
  const config = fs.readFileSync(path.join(m.home, "config.json"), "utf8");
  m.auto({ FAKE_PASEO_BAD_PLUGIN: "1.2.0" });
  assert.equal(m.current(), "1.0.0", m.log());
  assert.match(m.state().message, /Paseo 插件没有运行（cannot load）。已换回 1\.0\.0/);
  assert.equal(m.json("paseo-plugin/package.json").version, "1.0.0");
  assert.ok(m.skill().includes(slash(m.global)));
  assert.equal(fs.readFileSync(path.join(m.home, "config.json"), "utf8"), config);
  assert.match(m.laoshi("index").out, /自动更新到 1\.2\.0 没有成功/);
  assert.ok(!fs.existsSync(path.join(m.home, "update.lock")));
});

test("更新中途断电：下次先恢复到原来的版本", () => {
  const m = machine();
  m.publish(release("1.1.0"));
  m.auto();
  assert.equal(m.current(), "1.1.0", m.log());
  // Cut off right after the new version's installer wrote its record.
  fs.writeFileSync(path.join(m.home, "update.json"), JSON.stringify({ status: "switching", latest: "1.1.0", hold: "1.1.0", switching: { from: { root: m.global, version: "1.0.0" }, to: { root: m.kitOf("1.1.0"), version: "1.1.0" } } }));
  fs.writeFileSync(path.join(m.home, "update.lock"), JSON.stringify({ pid: 999999999 }));
  m.auto();
  assert.equal(m.current(), "1.0.0");
  assert.match(m.log(), /上次更新中途断了，恢复到 1\.0\.0/);
});

test("升级沿用安装时的选择：--no-plugin 不装插件也不开总开关，--target 的目录一起更新", () => {
  const extra = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-target-")), "skills");
  const m = machine(["--no-plugin", "--target", extra]);
  m.publish(release("1.1.0"));
  m.auto();
  assert.equal(m.current(), "1.1.0", m.log());
  assert.equal(fs.existsSync(path.join(m.home, "paseo-plugin")), false);
  assert.equal(fs.existsSync(path.join(m.base, "paseo.json")), false, "没有碰 Paseo 的插件设置");
  assert.ok(fs.readFileSync(path.join(extra, "laoshi", "SKILL.md"), "utf8").includes(slash(m.kitOf("1.1.0"))));

  m.publish({ tags: { latest: "1.1.0", beta: "1.2.0-beta.1" }, versions: { "1.1.0": { publishedAt: LONG_AGO }, "1.2.0-beta.1": { publishedAt: LONG_AGO } } });
  const up = m.laoshi("upgrade", "beta");
  assert.equal(up.code, 0, up.out);
  assert.equal(m.current(), "1.2.0-beta.1");
  assert.equal(fs.existsSync(path.join(m.home, "paseo-plugin")), false);
  const same = m.laoshi("upgrade");
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /不降级/);
  assert.equal(m.current(), "1.2.0-beta.1", "测试版不会被“升级”回旧的正式版");
  const down = m.laoshi("upgrade", "1.1.0");
  assert.equal(down.code, 0, down.out);
  assert.equal(m.current(), "1.1.0", "写明版本时可以换回旧版本");
});

test("清理：两周不用才删；还在用的不删；写着旧路径的命令转到当前版本", () => {
  const m = machine();
  m.publish(release("1.1.0"));
  m.auto();
  m.publish(release("1.2.0"));
  m.auto();
  m.publish(release("1.3.0"));
  m.auto();
  assert.equal(m.current(), "1.3.0", m.log());
  const later = Date.now() + 20 * 24 * 3_600_000;
  const program = path.join(m.kitOf("1.1.0"), "package.json");
  assert.deepEqual(cleanUp(m.home), [], "刚换下来的先留着");
  const users = path.join(m.home, "versions", "1.1.0", ".users");
  fs.mkdirSync(users, { recursive: true });
  fs.writeFileSync(path.join(users, String(process.pid)), "");
  assert.deepEqual(cleanUp(m.home, later), [], "有进程在用");
  assert.ok(fs.existsSync(program));
  fs.rmSync(path.join(users, String(process.pid)));
  assert.deepEqual(cleanUp(m.home, later), ["1.1.0"], "当前版本和上一个版本不删");
  assert.ok(!fs.existsSync(program));
  const old = spawnSync(process.execPath, [path.join(m.kitOf("1.1.0"), "bin", "req.mjs"), "version"], { encoding: "utf8", env: { ...m.env, LAOSHI_UPDATE: "off" } });
  assert.match(old.stdout, /laoshi 1\.3\.0/, old.stderr);
});

test("后台检查：命令结束后按需启动，关闭时不启动；同时只有一个更新", async () => {
  const m = machine();
  m.publish(release("1.1.0"));
  const command = () => spawnSync(process.execPath, [path.join(m.global, "bin", "req.mjs"), "index"], { env: m.env, encoding: "utf8" });
  m.setUpdate({ mode: "off" });
  command();
  await new Promise((r) => setTimeout(r, 1_000));
  assert.equal(fs.existsSync(path.join(m.home, "update.json")), false);

  m.setUpdate({ mode: "auto" });
  const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]);
  fs.writeFileSync(path.join(m.home, "update.lock"), JSON.stringify({ pid: holder.pid }));
  const busy = m.laoshi("update", "now");
  assert.equal(busy.code, 1);
  assert.match(busy.out, /另一个更新正在进行/);
  holder.kill("SIGKILL");
  await new Promise((r) => holder.on("exit", r));

  command();
  for (let i = 0; i < 120 && m.current() !== "1.1.0"; i += 1) await new Promise((r) => setTimeout(r, 500));
  for (let i = 0; i < 60 && fs.existsSync(path.join(m.home, "update.lock")); i += 1) await new Promise((r) => setTimeout(r, 500));
  assert.equal(m.current(), "1.1.0", m.log());
  assert.equal(m.state().status, "updated");
});
