#!/usr/bin/env node
// End-to-end check on a real dsh web host in a throwaway DSH_HOME; only the model is scripted.
//   node e2e/run.mjs --dsh <dir with node_modules/@deepseek-ai/dsh> [--out <dir>] [--playwright <dir with node_modules/playwright-core>] [--pace <ms>]
// --scenario multi plays one change over several repositories (multi.mjs) instead of person.mjs.
// With --playwright the person's side goes through the real page, and screenshots land in <out>/shots.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { makeRequirement } from "./requirement.mjs";

const { values: opt } = parseArgs({ options: { dsh: { type: "string" }, out: { type: "string" }, playwright: { type: "string" }, pace: { type: "string", default: "300" }, scenario: { type: "string", default: "person" } } });
if (!opt.dsh || !opt.playwright) {
  console.error("需要 --dsh <装有 @deepseek-ai/dsh 的目录> 和 --playwright <装有 playwright-core 的目录>");
  process.exit(2);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const plugin = path.resolve(here, "..");
const out = path.resolve(opt.out ?? fs.mkdtempSync(path.join(os.tmpdir(), "steward-e2e-")));
const dshPkg = path.join(path.resolve(opt.dsh), "node_modules/@deepseek-ai/dsh");
const pkg = JSON.parse(fs.readFileSync(path.join(dshPkg, "package.json"), "utf8"));
const bin = path.join(dshPkg, typeof pkg.bin === "string" ? pkg.bin : pkg.bin.dsh);
const [home, repo, shots, other] = ["home", "repo", "shots", "shop"].map((d) => path.join(out, d));
for (const d of [home, repo, shots, other]) fs.mkdirSync(d, { recursive: true });
const profile = path.join(home, "profiles", "web");
const env = { ...process.env, DSH_HOME: home, STEWARD_E2E_KEY: "x", DSH_TELEMETRY_DISABLED: "1", LAOSHI_HOME: path.join(out, "laoshi"), PATH: `${path.join(out, "bin")}${path.delimiter}${process.env.PATH}` };
for (const k of Object.keys(env)) if (/_proxy$/i.test(k)) delete env[k]; // everything here is local
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Stands in for Maven in multi.mjs: installs a repository's api.json where it is told to.
fs.mkdirSync(path.join(out, "bin"), { recursive: true });
fs.writeFileSync(path.join(out, "bin", "mvn"), `#!/bin/sh
case "$*" in *validate*) echo "[DEBUG] Using local repository at ${out}/personal"; exit 0;; esac
to=$(echo "$MAVEN_OPTS" | tr ' ' '\\n' | sed -n 's/^-Dmaven.repo.local=//p')
mkdir -p "$to" && cp api.json "$to/api.json"
`, { mode: 0o755 });
const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
const checks = [];
const began = Date.now();
const check = (name, ok, detail = "") => {
  checks.push(Boolean(ok));
  console.log(`${ok ? "✓" : "✗"} ${((Date.now() - began) / 1000).toFixed(0).padStart(3)}s ${name}${detail ? ` — ${String(detail).slice(0, 300)}` : ""}`);
};
const until = async (fn, what, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`等不到：${what}`);
    await sleep(150);
  }
};

git("init", "-q", "-b", "main");
git("config", "user.name", "e2e");
git("config", "user.email", "e2e@localhost");
fs.writeFileSync(path.join(repo, "package.json"), '{ "name": "todo", "type": "module" }\n');
fs.writeFileSync(path.join(repo, "store.js"), "export function add(todos, title) { return [...todos, { title }]; }\n");
fs.writeFileSync(path.join(repo, "README.md"), "# todo\n");
git("add", "-A");
git("commit", "-q", "-m", "base");

const kitRoot = path.resolve(plugin, "../..");
const withLaoshi = fs.existsSync(path.join(kitRoot, "bin", "req.mjs"));
if (withLaoshi) makeRequirement({ kitRoot, laoshiHome: env.LAOSHI_HOME, dshHome: home, repo: other });

const port = 43000 + Math.floor(Math.random() * 2000);
const modelLog = path.join(out, "model.log");
const model = spawn(process.execPath, [path.join(here, "model.mjs"), String(port), modelLog, opt.pace], { stdio: "inherit" });

// What `dsh plugin --profile web add` does, without needing pnpm: the package, and its bundle in the list.
execFileSync(process.execPath, [bin, "--profile", "web", "--dump-config"], { env, cwd: repo, stdio: "ignore" });
const manifestFile = path.join(profile, "package.json");
const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
manifest.dsh.profile.bundles.push("dsh-steward");
manifest.dependencies = { ...manifest.dependencies, "dsh-steward": `file:${plugin}` };
fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
const target = path.join(profile, "node_modules", "dsh-steward");
fs.mkdirSync(target, { recursive: true });
for (const f of ["package.json", ...JSON.parse(fs.readFileSync(path.join(plugin, "package.json"), "utf8")).files]) if (fs.existsSync(path.join(plugin, f))) fs.cpSync(path.join(plugin, f), path.join(target, f), { recursive: true });
fs.writeFileSync(
  path.join(profile, "cordis.patch.yml"),
  `- id: llm-pi-ai
  config:
    providers:
      e2e:
        apiKeyEnv: STEWARD_E2E_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:${port}/v1
        models:
          - id: scripted
- id: agent-default-model
  config:
    provider: e2e
    model: scripted
`,
);

let host;
function boot() {
  const file = path.join(out, "host.log");
  fs.writeFileSync(file, "");
  host = spawn(process.execPath, [bin, "--profile", "web", "--no-open", "--port", "0"], { cwd: repo, env, stdio: ["ignore", fs.openSync(file, "a"), fs.openSync(file, "a")], detached: true });
  return until(() => /https?:\/\/\S+token=\S+/.exec(fs.readFileSync(file, "utf8"))?.[0], "dsh 启动");
}
const halt = async () => {
  if (!host) return;
  const gone = new Promise((r) => host.once("exit", r));
  try {
    process.kill(-host.pid, "SIGTERM");
  } catch {}
  await Promise.race([gone, sleep(8000)]);
};
/** The nth mission, oldest first, as it is on disk. */
const mission = (n = 0) => {
  const dir = path.join(home, "steward", "missions");
  const all = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  return all.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))[n] ?? null;
};
const modelCalls = () => fs.readFileSync(modelLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));

let browser;
let page;
try {
  let url = await boot();
  const { chromium } = createRequire(path.join(path.resolve(opt.playwright), "x.js"))("playwright-core");
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, env: { ...process.env, ...(process.env.STEWARD_E2E_LIBS ? { LD_LIBRARY_PATH: process.env.STEWARD_E2E_LIBS } : {}) } });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", colorScheme: "light" });
  page.setDefaultTimeout(8_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => /slot entry crashed|dsh-steward/.test(m.text()) && errors.push(m.text()));
  const shot = (n) => page.screenshot({ path: path.join(shots, `${n}.png`) });
  await page.goto(url);
  globalThis.page = page;
  await import(`./${opt.scenario === "multi" ? "multi" : "person"}.mjs`).then((p) => p.run({ out, page, shot, until, sleep, check, mission, modelCalls, git, repo, home, halt, boot, withLaoshi }));
  check("页面没有报错", !errors.length, errors.join("\n"));
} catch (e) {
  check("端到端检查没有完成", false, e.stack);
  await page?.screenshot({ path: path.join(shots, "failed.png") }).catch(() => {});
} finally {
  await browser?.close().catch(() => {});
  await halt();
  model.kill();
}
console.log(`dsh ${pkg.version}，Node ${process.version}；输出：${out}`);
process.exit(checks.every(Boolean) ? 0 : 1);
