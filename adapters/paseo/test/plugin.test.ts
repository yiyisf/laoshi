// laoshi's Paseo plugin (adapters/paseo/plugin, ported from paseo-req-kit): its daemon side runs
// `laoshi api`, and `laoshi plugin` installs it. Its app side (React Native) is compiled by Paseo and
// checked by hand.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const PLUGIN = path.join(ROOT, "adapters", "paseo", "plugin");

// The plugin is compiled by Paseo (bundler-style imports, its SDK as a dev dependency), so the
// repository's own typecheck does not follow into it: load its daemon side at run time.
type ReqError = Error & { code: string };
type Runner = (args: string[], options?: { timeoutMs?: number }) => Promise<unknown>;
interface ReqModule {
  activeReq(kitHome: string): string;
  coalesce<T>(ms: number, run: () => Promise<T>): () => Promise<T>;
  kitHomeOf(configured: string, here?: string): string;
  reqApi(kitHome: () => string, options?: { serve?: boolean }): Runner;
  closeApiServers(): void;
}
interface HandlersModule {
  createHandlers(input: { req: Runner; kitHome: () => string; readOnly: () => Promise<boolean> }): {
    list(): Promise<unknown[]>;
    history(input: { repo: string; featureDir: string }): Promise<unknown>;
    governance(input: { since?: string; month?: string; user?: string; project?: string; category?: "deviation" | "security" | "policy" }): Promise<unknown>;
    run(input: { action: string; repo: string; featureDir: string; verifyEnv?: string; text?: string; to?: string; note?: string }): Promise<{ ok: boolean; message: string }>;
    setAgents(input: { builder: object; reviewer: object; fallback: object | null }): Promise<{ ok: boolean; message: string }>;
  };
}
interface PluginCli {
  refreshPlugin(input: { kitRoot?: string; env?: NodeJS.ProcessEnv; log?: (message: string) => void }): boolean;
}
const load = <T>(file: string): Promise<T> => import(pathToFileURL(path.join(ROOT, file)).href) as Promise<T>;
const { activeReq, closeApiServers, coalesce, kitHomeOf, reqApi } = await load<ReqModule>("adapters/paseo/plugin/server/req.ts");
const { createHandlers } = await load<HandlersModule>("adapters/paseo/plugin/server/handlers.ts");

function kitHomeWith(root: string | null): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-plugin-home-"));
  if (root) fs.writeFileSync(path.join(home, "install.json"), JSON.stringify({ version: PKG.version, root, platform: "paseo" }));
  return home;
}

test("插件的清单与 laoshi 一致：同一个版本、同样的 Paseo 范围；代码只在 client/server/shared 中", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, "paseo-plugin.json"), "utf8"));
  assert.equal(manifest.id, "laoshi");
  assert.equal(manifest.requirements.paseo, PKG.reqKit.paseo);
  assert.equal(JSON.parse(fs.readFileSync(path.join(PLUGIN, "package.json"), "utf8")).version, PKG.version);
  assert.ok(PKG.files.includes("adapters/paseo/plugin/"));
  const rootCode = fs.readdirSync(PLUGIN).filter((f) => /\.(ts|tsx)$/.test(f));
  assert.deepEqual(rootCode.sort(), ["index.client.tsx", "index.server.ts"]);
  for (const dir of ["client", "shared"]) {
    for (const f of fs.readdirSync(path.join(PLUGIN, dir))) {
      const text = fs.readFileSync(path.join(PLUGIN, dir, f), "utf8");
      assert.doesNotMatch(text, /from "node:|from "\.\.\/server/, `${dir}/${f} 不能用 Node 或 server 的代码`);
      assert.doesNotMatch(text, /\b(document|window|localStorage|navigator)\.|className=|onClick=/, `${dir}/${f} 不能用 DOM`);
    }
  }
  // Paseo refuses the whole plugin when an RPC name breaks its rule (packages/plugin/src/rpc.ts).
  const contracts = fs.readFileSync(path.join(PLUGIN, "shared", "contracts.ts"), "utf8");
  const names = [...contracts.matchAll(/defineRpc\(\{\s*name:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(names.length >= 9);
  for (const name of names) assert.match(name, /^[a-z][a-z0-9._-]*$/, `RPC 名称 ${name} 不符合 Paseo 的规则（只能用小写字母、数字、. _ -）`);
  assert.equal(new Set(names).size, names.length, "RPC 名称不能重复");
  for (const f of fs.readdirSync(path.join(PLUGIN, "server"))) {
    assert.doesNotMatch(fs.readFileSync(path.join(PLUGIN, "server", f), "utf8"), /from "\.\.\/client|from "react/, `server/${f} 不能用 client 的代码`);
  }
});

test("插件后台（O-S1）：读取类调用走常驻的 laoshi api serve；改动类命令和没有 serve 的旧版本照旧每次一个进程", async () => {
  try {
    const home = kitHomeWith(ROOT);
    const served = reqApi(() => home);
    const first = Date.now();
    assert.equal(((await served(["version"])) as { kitVersion: string }).kitVersion, PKG.version);
    const warm = Date.now();
    for (let i = 0; i < 3; i++) assert.equal(((await served(["version"])) as { apiSchema: number }).apiSchema, 1);
    // Three warm calls together cost less than the cold one (which started node and compiled the engine).
    assert.ok(Date.now() - warm < warm - first, `warm ${Date.now() - warm}ms vs cold ${warm - first}ms`);
    await assert.rejects(served(["status", "nope", "--repo", os.tmpdir()]), (e: ReqError) => e.code === "not_found");

    // An older laoshi: `api serve` is an unknown command there; the plugin falls back by itself.
    const old = fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-old-kit-"));
    fs.mkdirSync(path.join(old, "bin"));
    fs.writeFileSync(
      path.join(old, "bin", "req.mjs"),
      `const a = process.argv.slice(3);\nconsole.log(JSON.stringify(a[0] === "serve" ? { schema: 1, error: { code: "bad_arguments", message: "没有 serve" } } : { schema: 1, data: { args: a } }));\n`,
    );
    const oldReq = reqApi(() => kitHomeWith(old));
    assert.deepEqual(await oldReq(["list", "--all"]), { args: ["list", "--all"] });
    assert.deepEqual(await oldReq(["list"]), { args: ["list"] });
  } finally {
    closeApiServers();
  }
});

test("插件后台：用本机安装的 laoshi 运行 laoshi api；找不到 laoshi、需求不存在时给出说明", async () => {
  const home = kitHomeWith(ROOT);
  const req = reqApi(() => home);
  const info = (await req(["version"])) as { kitVersion: string; apiSchema: number };
  assert.equal(info.kitVersion, PKG.version);
  assert.equal(info.apiSchema, 1);
  await assert.rejects(req(["status", "nope", "--repo", os.tmpdir()]), (e: ReqError) => e.code === "not_found");

  const none = reqApi(() => kitHomeWith(null));
  await assert.rejects(none(["version"]), (e: ReqError) => e.code === "no_kit" && /没有找到 laoshi/.test(e.message));
  assert.throws(() => activeReq(kitHomeWith("/no/such/dir")), /程序不在了/);
  assert.equal(kitHomeOf("~/x"), path.join(os.homedir(), "x"));
  // Installed by laoshi plugin install, the plugin sits in <install root>/paseo-plugin: it finds that root itself.
  const saved = process.env.LAOSHI_HOME;
  delete process.env.LAOSHI_HOME;
  try {
    assert.equal(kitHomeOf("", path.join(home, "paseo-plugin", "server")), home);
    // Bundled server runtimes (esbuild CJS eval in Paseo) have no import.meta.url, so here can be undefined.
    assert.equal(kitHomeOf("", undefined), path.join(os.homedir(), ".laoshi"));
    process.env.LAOSHI_HOME = home;
    assert.equal(kitHomeOf(undefined as unknown as string, undefined), home);
  } finally {
    if (saved !== undefined) process.env.LAOSHI_HOME = saved;
    else delete process.env.LAOSHI_HOME;
  }
});

test("插件后台：只读时拒绝管理操作；操作转成 laoshi api run；列表在短时间内共用一次查询", async () => {
  const calls: string[][] = [];
  let readOnly = true;
  const handlers = createHandlers({
    req: async (args) => {
      calls.push(args);
      return args[0] === "run" ? { ok: true, message: "已在后台启动", command: args[1] } : [];
    },
    kitHome: () => "/kit",
    readOnly: async () => readOnly,
  });
  const refused = await handlers.run({ action: "approve", repo: "/repo", featureDir: "docs/features/a" });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /只读/);
  assert.equal(calls.length, 0);
  readOnly = false;
  assert.deepEqual(await handlers.run({ action: "verify", repo: "/repo", featureDir: "docs/features/a", verifyEnv: "deployed" }), { ok: true, message: "已在后台启动" });
  assert.deepEqual(calls.at(-1), ["run", "verify", "docs/features/a", "--repo", "/repo", "--verify-env", "deployed"]);

  // 1.12: the inbox's answers become req api run reply with the text; an empty one is refused.
  await handlers.run({ action: "reply", repo: "/repo", featureDir: "docs/features/a", text: " 1. 只有新订单 " } as never);
  assert.deepEqual(calls.at(-1), ["run", "reply", "docs/features/a", "--repo", "/repo", "1. 只有新订单"]);
  assert.equal((await handlers.run({ action: "reply", repo: "/repo", featureDir: "docs/features/a", text: "  " } as never)).ok, false);

  // X5: change -> req api run reply --change; handover -> req api run handover; history -> req api history.
  await handlers.run({ action: "change", repo: "/repo", featureDir: "docs/features/a", text: " 新增批量导出 " });
  assert.deepEqual(calls.at(-1), ["run", "reply", "docs/features/a", "--repo", "/repo", "--change", "新增批量导出"]);
  assert.equal((await handlers.run({ action: "change", repo: "/repo", featureDir: "docs/features/a", text: " " })).ok, false);

  await handlers.run({ action: "handover", repo: "/repo", featureDir: "docs/features/a", to: " zhangsan ", note: " 请跟进验证 " });
  assert.deepEqual(calls.at(-1), ["run", "handover", "docs/features/a", "--repo", "/repo", "zhangsan", "--note", "请跟进验证"]);
  assert.equal((await handlers.run({ action: "handover", repo: "/repo", featureDir: "docs/features/a", to: " " })).ok, false);

  await handlers.history({ repo: "/repo", featureDir: "docs/features/a" });
  assert.deepEqual(calls.at(-1), ["history", "docs/features/a", "--repo", "/repo"]);

  readOnly = true;
  assert.equal((await handlers.run({ action: "change", repo: "/repo", featureDir: "docs/features/a", text: "改一下" })).ok, false);
  assert.equal((await handlers.run({ action: "handover", repo: "/repo", featureDir: "docs/features/a", to: "lisi" })).ok, false);
  readOnly = false;

  // 1.12: the model settings page writes through req api set-agents; read-only refuses it too.
  const agents = { builder: { provider: "claude/x" }, reviewer: { provider: "codex/y" }, fallback: null };
  readOnly = true;
  assert.equal((await handlers.setAgents(agents)).ok, false);
  // 0.4 G3: governance read RPC works even when readOnly is enabled.
  await handlers.governance({ since: "30d", user: "alice", project: "orders", category: "security" });
  assert.deepEqual(calls.at(-1), ["governance", "--since", "30d", "--user", "alice", "--project", "orders", "--category", "security"]);
  readOnly = false;
  await handlers.setAgents(agents);
  assert.deepEqual(calls.at(-1), ["set-agents", "--json", JSON.stringify(agents)]);

  await Promise.all([handlers.list(), handlers.list(), handlers.list()]);
  assert.equal(calls.filter((c) => c[0] === "list").length, 1);

  let n = 0;
  const shared = coalesce(1_000, async () => ++n);
  assert.equal(await shared(), 1);
  assert.equal(await shared(), 1);
});

function reqPlugin(home: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  return spawnSync(process.execPath, [path.join(ROOT, "adapters", "paseo", "plugin-cmd.mjs"), ...args], {
    encoding: "utf8",
    env: { ...process.env, LAOSHI_HOME: home, ...env },
    input: "",
  });
}

test("laoshi plugin：经同意才打开 Paseo 的插件总开关；安装、再次运行即更新、启用新版本时跟着更新、移除", { skip: process.platform === "win32" ? "用 sh 写的假 paseo 命令" : false }, async () => {
  const home = kitHomeWith(ROOT);
  const bin = path.join(home, "paseo");
  fs.writeFileSync(bin, `#!/bin/sh\nexec node "${path.join(ROOT, "adapters", "paseo", "test", "fake-paseo.mjs")}" "$@"\n`, { mode: 0o755 });
  const state = path.join(home, "paseo-state.json");
  const env = { LAOSHI_PASEO_BIN: bin, FAKE_PASEO_CONFIG: state, FAKE_PASEO_LOG: path.join(home, "paseo.log") };
  const paseoState = () => JSON.parse(fs.readFileSync(state, "utf8"));

  // No terminal and no --yes: nothing is switched on.
  const declined = reqPlugin(home, env, "install");
  assert.equal(declined.status, 1, declined.stdout + declined.stderr);
  assert.match(declined.stdout, /插件总开关（pluginsEnabled）是关着的/);
  assert.match(declined.stdout, /没有安装/);
  assert.ok(!fs.existsSync(state) || paseoState().pluginsEnabled !== true);

  const installed = reqPlugin(home, env, "install", "--yes");
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);
  assert.match(installed.stdout, /已打开 Paseo 的插件总开关/);
  assert.match(installed.stdout, /laoshi 插件已安装，正在运行/);
  const staged = path.join(home, "paseo-plugin");
  assert.ok(fs.existsSync(path.join(staged, "index.client.tsx")));
  assert.deepEqual(paseoState().plugins.map((p: { id: string; path: string }) => [p.id, p.path]), [["laoshi", staged]]);

  const again = reqPlugin(home, env, "install");
  assert.equal(again.status, 0, again.stdout);
  assert.match(again.stdout, /已更新/);
  assert.equal(reqPlugin(home, env, "status").status, 0);

  // Activating a version refreshes the staged files and reloads the plugin.
  fs.rmSync(path.join(staged, "OVERVIEW.md"));
  const { refreshPlugin } = await load<PluginCli>("adapters/paseo/plugin-cmd.mjs");
  const notes: string[] = [];
  assert.equal(refreshPlugin({ kitRoot: ROOT, env: { ...process.env, LAOSHI_HOME: home, ...env }, log: (m: string) => notes.push(m) }), true);
  assert.ok(fs.existsSync(path.join(staged, "OVERVIEW.md")));
  assert.match(notes.join("\n"), /已更新到这个版本/);
  const log = fs.readFileSync(path.join(home, "paseo.log"), "utf8");
  assert.equal((log.match(/"reload","laoshi"/g) ?? []).length, 2);

  const removed = reqPlugin(home, env, "remove");
  assert.equal(removed.status, 0, removed.stdout);
  assert.deepEqual(paseoState().plugins, []);
  assert.equal(paseoState().pluginsEnabled, true, "移除插件不动总开关");
  assert.ok(!fs.existsSync(staged));
  assert.equal(refreshPlugin({ kitRoot: ROOT, env: { ...process.env, LAOSHI_HOME: home, ...env } }), false, "没装过插件时不做任何事");

  // No paseo command (the desktop app's daemon): manual steps.
  const manual = reqPlugin(home, { ...env, LAOSHI_PASEO_BIN: "" }, "install");
  assert.equal(manual.status, 1);
  assert.match(manual.stdout, /Plugin source 中填/);
});
