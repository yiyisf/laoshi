#!/usr/bin/env node
// What waiting for a step costs the dsh host: a real dsh with many earlier chats and one step at
// work, waited for the way the engine does it (chunks of 15 seconds, each followed by a look at the
// step's commands). Prints calls per minute, the host's CPU time, and how long after the
// step ended the engine noticed. Not a pass/fail check: run it before and after a change.
//   LAOSHI_E2E_DSH=<dir> npx tsx adapters/dsh/e2e/perf.mjs [--root <laoshi checkout>] [--chats 100] [--seconds 40]
// Linux only (CPU time from /proc).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const { values: opt } = parseArgs({ options: { root: { type: "string" }, chats: { type: "string", default: "100" }, seconds: { type: "string", default: "30" } } });
const root = path.resolve(opt.root ?? path.join(here, "..", "..", ".."));
const seconds = Number(opt.seconds);
const out = fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-dsh-perf-"));
const [home, repo] = ["dsh-home", "repo"].map((d) => path.join(out, d));
for (const d of [home, repo]) fs.mkdirSync(d);
const dshPkg = path.join(path.resolve(process.env.LAOSHI_E2E_DSH ?? "."), "node_modules", "@deepseek-ai", "dsh");
const pkg = JSON.parse(fs.readFileSync(path.join(dshPkg, "package.json"), "utf8"));
const bin = path.join(dshPkg, typeof pkg.bin === "string" ? pkg.bin : pkg.bin.dsh);
const env = { ...process.env, HOME: out, DSH_HOME: home, LAOSHI_E2E_KEY: "e2e", DSH_TELEMETRY_DISABLED: "1" };
for (const k of Object.keys(env)) if (/_proxy$/i.test(k)) delete env[k];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const port = 43000 + Math.floor(Math.random() * 1000);
const model = spawn(process.execPath, [path.join(here, "step-model.mjs"), String(port), path.join(out, "model.log")], { stdio: "ignore" });
const added = spawnSync(process.execPath, [bin, "plugin", "--profile", "web", "add", `file:${path.join(root, "adapters", "dsh", "plugin")}`], { env, encoding: "utf8" });
if (added.status !== 0) throw new Error(added.stderr);
const provider = `- id: llm-pi-ai\n  config:\n    providers:\n      e2e:\n        apiKeyEnv: LAOSHI_E2E_KEY\n        api: openai-completions\n        baseURL: http://127.0.0.1:${port}/v1\n        models:\n          - id: step-1\n- id: agent-default-model\n  config:\n    provider: e2e\n    model: step-1\n`;
fs.writeFileSync(path.join(home, "profiles", "web", "cordis.patch.yml"), `${provider}- insert:\n    - id: laoshi-dsh\n      name: laoshi-dsh-plugin\n      config:\n        board: false\n`);
const hostLog = fs.openSync(path.join(out, "host.log"), "a");
const host = spawn(process.execPath, [bin, "--profile", "web", "--no-open", "--port", "0"], { cwd: repo, env, stdio: ["ignore", hostLog, hostLog], detached: true });

/** CPU seconds the host process has used. */
const cpu = () => {
  const f = fs.readFileSync(`/proc/${host.pid}/stat`, "utf8").split(") ")[1].split(" ");
  return (Number(f[11]) + Number(f[12])) / 100;
};

try {
  const { pluginClient, createRuntimeWithClient } = await import(pathToFileURL(path.join(root, "adapters", "dsh", "dsh-runtime.ts")).href);
  const { channelPaths } = await import(pathToFileURL(path.join(root, "adapters", "dsh", "plugin", "channel.mjs")).href);
  for (let i = 0; !fs.existsSync(channelPaths(home).token); i++) {
    if (i > 300) throw new Error(`dsh 没有启动，见 ${out}/host.log`);
    await sleep(200);
  }
  // Count calls at the socket, whatever the runtime under test does.
  const counts = {};
  const connect = net.connect;
  let counting = false;
  net.connect = (...a) => {
    const s = connect(...a);
    const write = s.write.bind(s);
    s.write = (data, ...r) => {
      const m = counting && /"method":"(\w+)"/.exec(String(data))?.[1];
      if (m) counts[m] = (counts[m] ?? 0) + 1;
      return write(data, ...r);
    };
    return s;
  };
  const call = pluginClient(env);
  const runtime = createRuntimeWithClient(call, () => undefined);
  let chat;
  for (let i = 0; i < Number(opt.chats); i++) chat = (await call("startSession", { cwd: repo, prompt: `第 ${i} 个对话：${"内容".repeat(200)}` })).sessionId;
  while ((await call("status", { sessionId: chat })).running) await sleep(500);
  // Until the host is quiet: the chats' own work must not count.
  for (let last = cpu(), quiet = 0; quiet < 3; ) {
    await sleep(1000);
    const now = cpu();
    quiet = now - last < 0.05 ? quiet + 1 : 0;
    last = now;
  }
  const once = Date.now();
  for (let i = 0; i < 10; i++) await call("status", { sessionId: chat });
  const statusMs = (Date.now() - once) / 10;

  const ended = path.join(repo, "ended");
  const step = await runtime.startAgent({ role: "builder", title: "perf", prompt: `E2E_RUN ${JSON.stringify({ command: `sleep ${seconds}; date +%s%3N > ${ended}`, timeout_ms: (seconds + 30) * 1000, timeout: (seconds + 30) * 1000 })}`, cwd: repo, labels: {}, parentAgentId: chat });
  await sleep(3000);
  counting = true;
  const [t0, c0] = [Date.now(), cpu()];
  let r;
  do {
    r = await step.wait(15_000);
    await runtime.toolCalls(step.id);
    if (r.status === "timeout") await runtime.runningTool(step.id);
  } while (r.status === "timeout");
  const took = (Date.now() - t0) / 1000;
  const used = cpu() - c0;
  const noticed = Date.now() - Number(fs.readFileSync(ended, "utf8"));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(JSON.stringify({ dsh: pkg.version, chats: Number(opt.chats), status: r.status, statusMs: Math.round(statusMs * 10) / 10, waitedSeconds: Math.round(took), callsPerMinute: Math.round((total / took) * 60), hostCpuMsPerMinute: Math.round((used / took) * 60_000), noticedAfterMs: noticed, counts }));
} finally {
  try {
    process.kill(-host.pid, "SIGTERM");
  } catch {}
  model.kill();
}
process.exit(0);
