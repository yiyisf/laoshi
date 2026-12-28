#!/usr/bin/env node
// Runs check commands through lib/checks.mjs inside a real dsh host, in a throwaway DSH_HOME; no
// model and no browser. Made for Windows machines without PowerShell, and runs anywhere.
//   node e2e/checks.mjs --dsh <dir with node_modules/@deepseek-ai/dsh>
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values: opt } = parseArgs({ options: { dsh: { type: "string" } } });
if (!opt.dsh) {
  console.error("需要 --dsh <装有 @deepseek-ai/dsh 的目录>");
  process.exit(2);
}
const lib = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../lib/checks.mjs");
const dshPkg = path.join(path.resolve(opt.dsh), "node_modules/@deepseek-ai/dsh");
const pkg = JSON.parse(fs.readFileSync(path.join(dshPkg, "package.json"), "utf8"));
const bin = path.join(dshPkg, typeof pkg.bin === "string" ? pkg.bin : pkg.bin.dsh);
// Next to the home directory, not in the temp directory: the sandbox lets commands write there.
const out = fs.mkdtempSync(path.join(os.homedir(), "steward-checks-"));
const [home, repo] = ["home", "my repo"].map((d) => path.join(out, d));
for (const d of [home, repo]) fs.mkdirSync(d);
const resultFile = path.join(out, "results.json");
fs.writeFileSync(path.join(repo, "package.json"), '{ "name": "x", "type": "module", "scripts": { "test": "node ok.js", "unit": "node --test" } }\n');
fs.writeFileSync(path.join(repo, "ok.js"), 'console.log("ran ok.js");\n');
fs.writeFileSync(path.join(repo, "a.test.js"), 'import { test } from "node:test";\ntest("one", () => {});\n');

const commands = {
  plain: `node -e "console.log('a  b')" && echo 中文`,
  code: 'node -e "process.exit(3)"',
  npm: "npm test",
  inside: `node -e "require('fs').writeFileSync('made.txt','x')"`,
  outside: `node -e "require('fs').writeFileSync('../outside.txt','x')"`,
  missing: "no-such-program-here",
  nodeTest: "npm run unit",
  bash: 'bash -c "echo hi"',
  slow: 'node -e "setTimeout(()=>{},60000)"',
};
const env = { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: "1" };
execFileSync(process.execPath, [bin, "--profile", "web", "--dump-config"], { env, cwd: repo, stdio: "ignore" });
const profile = path.join(home, "profiles", "web");
const probe = path.join(profile, "node_modules", "check-probe");
fs.mkdirSync(probe, { recursive: true });
fs.writeFileSync(path.join(probe, "package.json"), '{ "name": "check-probe", "version": "1.0.0", "type": "module", "main": "index.mjs" }');
fs.writeFileSync(
  path.join(probe, "index.mjs"),
  `import fs from "node:fs";
import { runCheck, usesCmd } from ${JSON.stringify(pathToFileURL(lib).href)};
export const name = "check-probe";
export const inject = ["shell", "subprocess", "sandbox"];
export function apply(ctx) {
  (async () => {
    const out = { usesCmd: usesCmd(ctx), "workspace-write": {}, "danger-full-access": {} };
    const cwd = ${JSON.stringify(repo)};
    for (const mode of ["workspace-write", "danger-full-access"])
      for (const [id, command] of Object.entries(${JSON.stringify(commands)}))
        out[mode][id] = await runCheck(ctx, { command, cwd, timeoutMs: id === "slow" ? 3000 : 60000, signal: new AbortController().signal, sandboxPolicy: { mode, workspaceRoot: cwd } }).catch((e) => ({ error: String(e.message ?? e) }));
    return out;
  })().catch((e) => ({ error: String(e.stack) })).then((o) => { fs.writeFileSync(${JSON.stringify(resultFile + ".tmp")}, JSON.stringify(o)); fs.renameSync(${JSON.stringify(resultFile + ".tmp")}, ${JSON.stringify(resultFile)}); });
}
`,
);
fs.writeFileSync(path.join(profile, "cordis.patch.yml"), "- insert:\n    - id: check-probe\n      name: 'check-probe'\n");

const logFile = path.join(out, "host.log");
const log = fs.openSync(logFile, "a");
const host = spawn(process.execPath, [bin, "--profile", "web", "--no-open", "--port", "0"], { cwd: repo, env, stdio: ["ignore", log, log] });
const end = Date.now() + 240_000;
while (!fs.existsSync(resultFile) && Date.now() < end && host.exitCode === null) await new Promise((r) => setTimeout(r, 200));
const gone = host.exitCode !== null || new Promise((r) => host.once("exit", r));
host.kill();
await Promise.race([gone, new Promise((r) => setTimeout(r, 8000))]);

let failed = 0;
const check = (name, ok, detail) => {
  failed += ok ? 0 : 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` — ${JSON.stringify(detail)}`}`);
};
if (!fs.existsSync(resultFile)) {
  check("dsh 里没有得到结果", false, fs.readFileSync(logFile, "utf8").slice(-3000));
} else {
  const all = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  if (all.error) check("检查没有跑完", false, all.error);
  else {
    check(`执行方式：${all.usesCmd ? "cmd.exe" : "dsh 的 shell"}`, all.usesCmd === (process.platform === "win32"), all.usesCmd);
    for (const mode of ["workspace-write", "danger-full-access"]) {
      const r = all[mode];
      check(`${mode}：引号、&& 和中文`, r.plain.ok && /a  b/.test(r.plain.output) && /中文/.test(r.plain.output), r.plain);
      check(`${mode}：退出码`, r.code.code === 3 && !r.code.ok, r.code);
      check(`${mode}：npm test`, r.npm.ok && /ran ok\.js/.test(r.npm.output), r.npm);
      check(`${mode}：能写工作目录`, r.inside.ok, r.inside);
      check(`${mode}：${mode === "workspace-write" ? "不能" : "能"}写工作目录以外`, r.outside.ok === (mode !== "workspace-write"), r.outside);
      check(`${mode}：找不到的命令算没通过`, r.missing.ok === false && !r.missing.error, r.missing);
      check(`${mode}：超时`, r.slow.timedOut === true, r.slow);
      // dsh's Windows sandbox refuses both (Git Bash only until one runs outside it): that must be said, not reported as failed code.
      const refused = (x) => process.platform === "win32" && mode === "workspace-write" && /和代码对不对无关/.test(x.error ?? "");
      for (const id of ["nodeTest", "bash"]) check(`${mode}：${commands[id]}${refused(r[id]) ? "（沙箱不允许，已说明）" : ""}`, r[id].ok || refused(r[id]), r[id]);
    }
  }
}
console.log(`dsh ${pkg.version}，Node ${process.version}，${process.platform}`);
if (!failed) fs.rmSync(out, { recursive: true, force: true, maxRetries: 5 });
else console.log(`输出：${out}`);
process.exit(failed ? 1 : 0);
