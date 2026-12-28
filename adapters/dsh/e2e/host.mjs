#!/usr/bin/env node
// What the pipeline check (run-e2e.mjs) does not reach, on a real dsh host whose plugins
// `laoshi install --platform dsh --steward` put there: both plugins load, scheduled messages,
// interrupting a step, a refused escalation, the board behind dsh's sign-in, and (with --playwright) the
// entries people click. Only the model is scripted. Takes under a minute.
//   LAOSHI_E2E_DSH=<dir with node_modules/@deepseek-ai/dsh> node adapters/dsh/e2e/host.mjs [--out <dir>]
//     [--playwright <dir with node_modules/playwright-core>]   (CHROMIUM=<browser>, STEWARD_E2E_LIBS=<its libraries>)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { makeRequirement } from "../../../packages/dsh-steward/e2e/requirement.mjs";
import { channelPaths } from "../plugin/channel.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..", "..");
const { values: opt } = parseArgs({ options: { out: { type: "string" }, playwright: { type: "string" } } });
const dshPkg = process.env.LAOSHI_E2E_DSH && path.join(path.resolve(process.env.LAOSHI_E2E_DSH), "node_modules", "@deepseek-ai", "dsh");
if (!dshPkg || !fs.existsSync(path.join(dshPkg, "package.json"))) {
  console.error("请用 LAOSHI_E2E_DSH 指定装有 @deepseek-ai/dsh 的目录");
  process.exit(2);
}
const pkg = JSON.parse(fs.readFileSync(path.join(dshPkg, "package.json"), "utf8"));
const bin = path.join(dshPkg, typeof pkg.bin === "string" ? pkg.bin : pkg.bin.dsh);
const out = path.resolve(opt.out ?? fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-dsh-host-")));
const [home, repo, laoshiHome] = ["dsh-home", "repo", "laoshi-home"].map((d) => path.join(out, d));
for (const d of [home, repo, laoshiHome]) fs.mkdirSync(d, { recursive: true });
const env = { ...process.env, DSH_HOME: home, LAOSHI_HOME: laoshiHome, LAOSHI_UPDATE: "off", LAOSHI_E2E_KEY: "e2e", DSH_TELEMETRY_DISABLED: "1" };
for (const k of Object.keys(env)) if (/_proxy$/i.test(k)) delete env[k]; // everything here is local

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const began = Date.now();
const check = (name, ok, detail = "") => {
  checks.push(Boolean(ok));
  console.log(`${ok ? "✓" : "✗"} ${((Date.now() - began) / 1000).toFixed(0).padStart(3)}s ${name}${detail ? ` — ${String(detail).slice(0, 300)}` : ""}`);
};
const until = async (fn, what, ms = 20_000) => {
  for (const end = Date.now() + ms; ; await sleep(200)) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`等不到：${what}`);
  }
};
const paths = channelPaths(home);
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const socket = net.connect(paths.socket);
    let buffer = "";
    socket.setEncoding("utf8").on("error", reject).on("data", (chunk) => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      socket.end();
      const reply = JSON.parse(buffer);
      reply.ok ? resolve(reply.result) : reject(new Error(`${method}：${reply.error}`));
    });
    socket.write(`${JSON.stringify({ id: 1, token: fs.readFileSync(paths.token, "utf8").trim(), method, params })}\n`);
  });

const port = 42000 + Math.floor(Math.random() * 1000);
const modelLog = path.join(out, "model.log");
const model = spawn(process.execPath, [path.join(here, "step-model.mjs"), String(port), modelLog], { stdio: "ignore" });
const heard = (text) => fs.readFileSync(modelLog, "utf8").includes(text);
let host;
let browser;
try {
  const installed = spawnSync(process.execPath, [path.join(root, "bin", "install.mjs"), "--platform", "dsh", "--dsh-home", home, "--dsh-bin", bin, "--steward"], { env, encoding: "utf8", timeout: 180_000 });
  fs.writeFileSync(path.join(out, "install.log"), `${installed.stdout}${installed.stderr}`);
  check("laoshi install --steward：两个插件都用 dsh plugin add 装好", installed.status === 0 && (installed.stdout.match(/已用 dsh plugin add/g) ?? []).length === 2, (installed.stdout.match(/^.*(?:总管|laoshi 的插件|plugin add).*$/gm) ?? []).join(" / "));

  makeRequirement({ kitRoot: root, laoshiHome, dshHome: home, repo });
  const profile = path.join(home, "profiles", "web");
  const patch = path.join(profile, "cordis.patch.yml");
  fs.writeFileSync(patch, `- id: llm-pi-ai\n  config:\n    providers:\n      e2e:\n        apiKeyEnv: LAOSHI_E2E_KEY\n        api: openai-completions\n        baseURL: http://127.0.0.1:${port}/v1\n        models:\n          - id: step-1\n- id: agent-default-model\n  config:\n    provider: e2e\n    model: step-1\n${fs.readFileSync(patch, "utf8")}`);
  const hostLog = path.join(out, "host.log");
  fs.writeFileSync(hostLog, "");
  fs.rmSync(paths.info, { force: true });
  host = spawn(process.execPath, [bin, "--profile", "web", "--no-open", "--port", "0"], { cwd: repo, env, stdio: ["ignore", fs.openSync(hostLog, "a"), fs.openSync(hostLog, "a")], detached: process.platform !== "win32" });
  const url = await until(() => /https?:\/\/\S+token=\S+/.exec(fs.readFileSync(hostLog, "utf8"))?.[0], "dsh 启动", 60_000);
  await until(() => fs.existsSync(paths.info) && fs.existsSync(paths.token), "laoshi 的插件启动");
  check(`dsh ${pkg.version} 带着两个插件启动`, true, fs.readFileSync(hostLog, "utf8").split("\n").filter((l) => /error|warn/i.test(l)).join(" / ") || "日志没有报错");

  const origin = new URL(url).origin;
  const login = await fetch(url, { redirect: "manual" });
  const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const get = async (p, signedIn = true) => fetch(origin + p, { headers: signedIn ? { cookie } : {} });
  await until(async () => (await call("board")).running, "看板启动");
  const outside = await Promise.all(["/laoshi/", "/laoshi/api/list", "/steward/api/overview"].map((p) => get(p, false)));
  check("没有登录打不开看板和总管的接口", outside.every((r) => r.status === 401 || r.status === 403), outside.map((r) => r.status).join(" "));
  const page_ = await get("/laoshi/");
  const list = await (await get("/laoshi/api/list")).json();
  check("登录后看板可用，列出需求", page_.status === 200 && /需求/.test(await page_.text()) && list.items.length === 1, list.items.map((i) => i.title).join("、"));

  const { sessionId: chat } = await call("startSession", { cwd: repo, prompt: "这是 laoshi 端到端检查的对话。" });
  await until(async () => !(await call("status", { sessionId: chat })).running && (await call("lastMessage", { sessionId: chat })).text === "收到", "对话回答");
  check("新建对话、读到回答", true, chat);

  await call("schedule", { sessionId: chat, title: "e2e", prompt: "E2E_AT 到点了", at: new Date(Date.now() + 3000).toISOString() });
  const cron = { sessionId: chat, title: "e2e", prompt: "E2E_CRON", cron: "0 3 * * *", timeZone: "Asia/Shanghai" };
  const made = await call("schedule", cron);
  await call("cancelSchedule", { sessionId: chat, id: made.id });
  const again = await call("cancelSchedule", { sessionId: chat, id: made.id }).then(() => "再次取消没有报错", (e) => e.message);
  const own = await call("scheduleAgent", { ...cron, cwd: repo });
  await call("cancelSchedule", { sessionId: own.sessionId, id: own.id });
  check("周期任务、独立会话的周期任务能建立和取消", made.id && own.id && own.sessionId !== chat, again);
  await until(() => heard("E2E_AT"), "定时消息");
  check("定时消息到点发进对话", true);

  const spawnStep = (label, args) => call("spawn", { parent: chat, label, prompt: `E2E_RUN ${JSON.stringify(args)}`, cwd: repo });
  const { childId } = await spawnStep("[e2e] 长命令", { command: "sleep 50" });
  await until(async () => (await call("toolCalls", { sessionId: childId })).calls.some((c) => c.kind === "shell" && c.text === "sleep 50" && c.status === "running"), "看到正在运行的命令");
  check("看得到步骤正在运行的命令", true);
  const t = Date.now();
  await call("interrupt", { sessionId: childId, text: "E2E_STOP 换个做法" });
  await until(async () => heard("E2E_STOP") && !(await call("status", { sessionId: childId })).running, "打断后接着做");
  check("能打断步骤并给它新的说明", Date.now() - t < 15_000, `${Date.now() - t} ms`);

  // dsh pins every subagent to "never ask": a step that wants out of the sandbox is refused at once, nobody is prompted.
  const { childId: asks } = await spawnStep("[e2e] 越权", { command: "echo out > ../outside.txt", sandbox_permissions: "danger-full-access", justification: "端到端检查" });
  await until(async () => (await call("status", { sessionId: asks })).running === false, "越权的步骤结束");
  check("步骤的越权请求被 dsh 直接拒绝，不会卡住", !fs.existsSync(path.join(out, "outside.txt")), (await call("lastMessage", { sessionId: asks })).text);

  if (opt.playwright) {
    const state = path.join(repo, "docs/features/20261220-sms-login/.pipeline/state.json");
    fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, "utf8")), originSessionId: chat, originAgentId: chat }));
    const { chromium } = createRequire(path.join(path.resolve(opt.playwright), "x.js"))("playwright-core");
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM, env: { ...process.env, ...(process.env.STEWARD_E2E_LIBS ? { LD_LIBRARY_PATH: process.env.STEWARD_E2E_LIBS } : {}) } });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", colorScheme: "light" });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => /slot entry crashed|laoshi|steward/.test(m.text()) && m.type() === "error" && errors.push(m.text()));
    const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
    try {
      await page.goto(url);
      await page.getByRole("button", { name: "继续" }).click();
      await page.getByRole("button", { name: "需求看板" }).first().click();
      await page.frameLocator('iframe[title="需求看板"]').getByText("短信验证码登录").first().waitFor();
      await shot("board");
      check("左侧栏的「需求看板」在 dsh 里打开", true);

      const board = page.frameLocator('iframe[title="需求看板"]');
      await board.getByText("查看详情").first().click();
      await board.getByText(/打开需求对话/).first().click();
      const entry = page.locator("[data-laoshi-requirement-entry]");
      await entry.waitFor();
      await shot("chat");
      check("看板里的「打开需求对话」跳到这个对话", true);
      await entry.click();
      await board.getByText(/打开需求对话/).locator("visible=true").first().waitFor(); // only a requirement's own page has it
      check("对话顶部的「需求：…」打开看板里的这个需求", true);
      await page.getByRole("button", { name: /^总管|件事等你处理/ }).first().click();
      await page.locator(".stw-page").getByText("短信验证码登录").first().waitFor();
      await shot("steward");
      check("「总管」页在，并列出 laoshi 的需求", true);
      check("页面没有报错", !errors.length, errors.join(" / "));
    } catch (e) {
      await shot("failed");
      throw e;
    }
  }
} catch (e) {
  check("检查没有完成", false, e.stack);
} finally {
  await browser?.close().catch(() => {});
  if (host) {
    const gone = new Promise((r) => host.once("exit", r));
    try {
      if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(host.pid), "/T", "/F"], { stdio: "ignore" });
      else process.kill(-host.pid, "SIGTERM");
    } catch {}
    await Promise.race([gone, sleep(8000)]);
  }
  model.kill();
}
console.log(`${checks.filter(Boolean).length}/${checks.length}，dsh ${pkg.version}，Node ${process.version}；输出：${out}`);
process.exit(checks.every(Boolean) ? 0 : 1);
