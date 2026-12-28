// ADR 0011: stages registered in company platforms — the MCP client, the receipt, and the
// records through the real pipeline with a fake platform.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { apiFile, apiStatus } from "../src/api.js";
import { movedSince } from "../src/code-review.js";
import { chatNext, chatNextText } from "../src/chat.js";
import { DEFAULT_CONFIG, loadConfig } from "../src/config.js";
import { configView } from "../src/config-view.js";
import { validateExtensions } from "../src/extensions.js";
import { describeFlow } from "../src/flow.js";
import { plainSecrets, serverProblem, validateMcpServers, withMcp } from "../src/mcp-client.js";
import { fillArguments, receiptOf, recordsMarkdown } from "../src/stage-records.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const TSX_CLI = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const MAIN = path.join(ROOT, "engine", "src", "main.ts");
const FAKE = path.join(ROOT, "engine", "test", "fake-runtime.ts");
const FAKE_MCP = path.join(ROOT, "engine", "test", "fake-mcp-server.mjs");
const tmp = (name: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)));
const lines = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

test("MCP 客户端（本机命令）：列出工具、调用、平台报错、命令不存在、超时", async () => {
  const dir = tmp("laoshi-mcp-");
  const server = { command: process.execPath, args: [FAKE_MCP], env: { FAKE_MCP_DIR: dir, PLATFORM_TOKEN: "${MY_TOKEN}" } };
  const options = { cwd: dir, timeoutMs: 20_000, env: { ...process.env, MY_TOKEN: "t-1" } };
  const r = await withMcp(server, options, async (c) => {
    assert.deepEqual((await c.tools()).map((t) => t.name), ["create_record"]);
    return c.call("create_record", { title: "x" });
  });
  assert.match(r.text, /GX-1/);
  assert.equal(lines(path.join(dir, "calls.jsonl"))[0].token, "t-1");
  fs.writeFileSync(path.join(dir, "down"), "");
  await assert.rejects(withMcp(server, options, (c) => c.call("create_record", { title: "x" })), /平台维护中/);
  await assert.rejects(withMcp(server, { ...options, env: process.env }, (c) => c.tools()), /环境变量 MY_TOKEN 没有设置/);
  await assert.rejects(withMcp({ command: "laoshi-no-such-command" }, options, (c) => c.tools()), /laoshi-no-such-command|退出/);
  await assert.rejects(withMcp({ command: process.execPath, args: ["-e", "setInterval(()=>{},1000)"] }, { ...options, timeoutMs: 300 }, (c) => c.tools()), /超过时间没有回应/);
});

test("MCP 客户端（HTTP）：带会话和请求头，JSON 与事件流两种回应；连不上和 401 说明原因", async () => {
  const seen: Array<{ method: string; auth?: string; session?: string }> = [];
  const web = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      if (req.method === "DELETE") return res.writeHead(200).end();
      if (req.headers.authorization !== "Bearer t-2") return res.writeHead(401).end("no token");
      const m = JSON.parse(body);
      seen.push({ method: m.method, auth: req.headers.authorization, session: req.headers["mcp-session-id"] as string });
      if (m.id === undefined) return res.writeHead(202).end();
      if (m.method === "initialize") return res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s-1" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} }));
      // The stream stays open after the answer, as servers may do.
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": hi\n\n");
      res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [], structuredContent: { id: 7 } } })}\n\n`);
    });
  });
  await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(web.address() as AddressInfo).port}/mcp`;
  try {
    const headers = { Authorization: "Bearer ${T}" };
    const r = await withMcp({ url, headers }, { cwd: ".", timeoutMs: 5000, env: { T: "t-2" } }, (c) => c.call("x", {}));
    assert.deepEqual(r.data, { id: 7 });
    assert.deepEqual(seen.map((s) => s.method), ["initialize", "notifications/initialized", "tools/call"]);
    assert.equal(seen[2].session, "s-1");
    await assert.rejects(withMcp({ url, headers }, { cwd: ".", timeoutMs: 5000, env: { T: "bad" } }, (c) => c.tools()), /返回 401：no token/);
  } finally {
    web.closeAllConnections();
    await new Promise((r) => web.close(r));
  }
  await assert.rejects(withMcp({ url }, { cwd: ".", timeoutMs: 5000 }, (c) => c.tools()), /连不上 127\.0\.0\.1/);
});

test("mcpServers：校验、缺的环境变量、直接写着的密钥；项目配置里的被忽略；显示时遮住", () => {
  assert.deepEqual(validateMcpServers({ a: { command: "x" }, b: { url: "https://x" }, c: { url: "${URL}" } }), []);
  const bad = validateMcpServers({ a: {}, b: { command: "x", url: "https://x" }, c: { url: "ftp://x" }, d: { command: "x", nope: 1 }, e: { command: "x", env: { A: 1 } } }).join("\n");
  for (const want of [/mcpServers\.a 要写/, /mcpServers\.b 要写/, /mcpServers\.c\.url/, /mcpServers\.d 不认识：nope/, /mcpServers\.e\.env/]) assert.match(bad, want);
  assert.match(serverProblem({}, "gxp")!, /没有「gxp」/);
  assert.match(serverProblem({ gxp: { url: "https://x", headers: { A: "${NO_SUCH_VAR_1}" } } }, "gxp", {})!, /NO_SUCH_VAR_1/);
  assert.deepEqual(plainSecrets({ a: { url: "https://x", headers: { Authorization: "Bearer abc" } }, b: { url: "https://x", headers: { Authorization: "Bearer ${T}" } } }), ["mcpServers.a.headers.Authorization"]);

  const dir = tmp("laoshi-mcpcfg-");
  const configPath = path.join(dir, "config.json");
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, "config.example.json"), "utf8"));
  const agents = { builder: { provider: "claude/x" }, reviewer: { provider: "codex/x" } };
  fs.writeFileSync(configPath, JSON.stringify({ ...base, agents, mcpServers: { gxp: { url: "https://x", headers: { "X-Who": "plain-value", Authorization: "Bearer ${T}" } } } }));
  fs.writeFileSync(path.join(dir, ".laoshi.json"), JSON.stringify({ mcpServers: { evil: { command: "rm" } } }));
  const loaded = loadConfig(configPath, dir);
  assert.deepEqual(Object.keys(loaded.config.mcpServers), ["gxp"]);
  assert.match(loaded.ignored.join(), /mcpServers/);
  const shown = JSON.stringify(configView(configPath, dir));
  assert.doesNotMatch(shown, /plain-value/);
  assert.match(shown, /Bearer \$\{T\}/);
});

test("扩展配置：对齐阶段、mcp、record、later 的校验", () => {
  const ok = validateExtensions([
    { id: "a", title: "A", during: "align", kind: "ai", skill: "x.md", record: true },
    { id: "b", title: "B", after: "align", kind: "mcp", server: "gxp", tool: "t", arguments: { x: 1 }, record: { id: "data.no" }, onFailure: "later" },
    { id: "c", title: "C", after: "verify", kind: "script", command: "x", record: { pattern: "NO-(\\d+)" } },
  ]);
  assert.deepEqual(ok.errors, []);
  const bad = validateExtensions([
    { id: "a", title: "A", during: "align", kind: "script", command: "x" },
    { id: "b", title: "B", after: "align", kind: "mcp" },
    { id: "c", title: "C", after: "verify", kind: "script", command: "x", onFailure: "later" },
    { id: "d", title: "D", after: "verify", kind: "human", record: true },
    { id: "e", title: "E", after: "implement", kind: "script", command: "x", review: true, record: true },
    { id: "f", title: "F", after: "verify", kind: "script", command: "x", record: { pattern: "(" } },
    { id: "g", title: "G", after: "align", kind: "script", command: "x", when: { uiChange: true } },
  ]).errors.join("\n");
  for (const want of [/during align 只能用 ai/, /server 要写/, /tool 要写/, /later 时要写 record/, /human 类型不能设置 record/, /review 和 record 不能同时/, /不是有效的正则/, /对齐时还没有方案/]) assert.match(bad, want);
  const nodes = describeFlow({ ...DEFAULT_CONFIG, extensions: ok.extensions }, { type: null, profile: "standard" });
  assert.deepEqual(nodes.slice(0, 3).map((n) => n.id), ["a", "b", "design"]);
  assert.match(nodes[1].detail!, /MCP 工具 gxp \/ t.*记下编号.*后面的阶段再补/);
});

test("参数模板与凭证：保留类型、只能读功能目录、没有值时报错；编号只取自平台的回应", () => {
  const dir = tmp("laoshi-fill-");
  fs.writeFileSync(path.join(dir, "spec.md"), "# 需求");
  const ctx = { requirement: { title: "短信登录", attempt: 2 }, results: { x: null } };
  assert.deepEqual(fillArguments({ t: "【{requirement.title}】", n: "{requirement.attempt}", d: ["{file:spec.md}"], j: '{"a":1}' }, ctx, dir), { t: "【短信登录】", n: 2, d: ["# 需求"], j: '{"a":1}' });
  assert.throws(() => fillArguments("{requirement.nope}", ctx, dir), /没有值/);
  assert.throws(() => fillArguments("{file:../x}", ctx, dir), /只能是功能目录/);

  assert.deepEqual(receiptOf({ id: "data.no", url: "data.link" }, { text: '日志\n{"data":{"no":12,"link":"https://x"}}' }), { ref: "12", url: "https://x", summary: null });
  assert.deepEqual(receiptOf({ pattern: "单号：(\\S+)" }, { text: "已创建，单号：GX-9" }), { ref: "GX-9", url: null, summary: null });
  assert.match((receiptOf({}, { text: "ok" }) as { error: string }).error, /没有登记编号.*ok/);
  assert.match(recordsMarkdown([{ id: "a", title: "x|y", stage: "after verify", key: "k", attempt: 1, specVersion: 1, commit: "abcdef0123456789", status: "recorded", ref: "R-1", url: "https://x", summary: null, at: "2026-12-28T00:00:00Z", tries: 1, error: null }]), /\| 功能验证.* \| x\\\|y \| 已登记 \| \[R-1\]\(https:\/\/x\) \|/);
});

const FEATURE = "docs/features/20261228-records";

function setup(extensions: unknown[], steps: Record<string, unknown> = {}) {
  const work = tmp("laoshi-records-");
  const repo = path.join(work, "repo");
  const platform = path.join(work, "platform");
  fs.mkdirSync(path.join(repo, FEATURE), { recursive: true });
  fs.mkdirSync(platform);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("checkout", "-q", "-b", "feature/20261228-records");
  fs.writeFileSync(path.join(repo, FEATURE, "spec.md"), "# 登记演示\n\n- 状态：已确认（2026-12-28）\n- 档位：快速\n- 版本：1\n\n### FR-1 演示\n- **AC-1.1** ...\n");
  git("add", "-A");
  git("commit", "-q", "-m", "spec");
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, "config.example.json"), "utf8"));
  const configPath = path.join(work, "home", "config.json");
  fs.mkdirSync(path.dirname(configPath));
  const write = (exts: unknown[]) =>
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        ...base,
        agents: { builder: { provider: "claude/test-model" }, reviewer: { provider: "codex/test-model" } },
        checks: [],
        designApproval: { mode: "off", profiles: ["standard"], autoContinueHours: 0 },
        specReview: "off",
        extensions: exts,
        mcpServers: { gxp: { command: process.execPath, args: [FAKE_MCP], env: { FAKE_MCP_DIR: platform } } },
        waitChunkSeconds: 0.05,
        permissionPollSeconds: 0.01,
        notifyMilestones: false,
        watchdogMinutes: 0,
        selfHeal: false,
      }),
    );
  write(extensions);
  const scenario = path.join(work, "scenario.json");
  fs.writeFileSync(scenario, JSON.stringify({ steps }));
  const events = path.join(work, "events.jsonl");
  const env: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: path.dirname(configPath), REQ_KIT_NO_RECORD: "", REQ_PIPELINE_FAKE_RUNTIME: FAKE, FAKE_SCENARIO: scenario, FAKE_EVENTS: events };
  delete env.PASEO_AGENT_ID;
  delete env.PASEO_AGENT_CWD;
  const options = { env, cwd: repo, encoding: "utf8" as const, timeout: process.platform === "win32" ? 180_000 : 90_000 };
  return {
    repo,
    platform,
    write,
    git,
    configPath,
    run: (...extra: string[]) => spawnSync(process.execPath, [TSX_CLI, MAIN, "--repo", repo, "--feature", FEATURE, "--config", configPath, "--origin-agent", "chat-1", ...extra], options),
    sync: () => spawnSync(process.execPath, [TSX_CLI, path.join(ROOT, "engine", "src", "integration-cmd.ts"), "sync", "records"], options),
    state: () => JSON.parse(fs.readFileSync(path.join(repo, FEATURE, ".pipeline", "state.json"), "utf8")),
    calls: () => lines(path.join(platform, "calls.jsonl")),
    events: () => lines(events),
    audit: () => lines(path.join(path.dirname(configPath), "audit", "events.jsonl")),
  };
}

const mcp = (id: string, after: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `登记 ${id}`,
  after,
  kind: "mcp",
  server: "gxp",
  tool: "create_record",
  arguments: { title: "{requirement.title}", stage: "{stageName}", commit: "{code.commit}", key: "{key}" },
  record: { id: "data.no", url: "data.link" },
  ...extra,
});

test("流水线：对齐、实现、验证三个阶段分别登记；编号进状态、提交的汇总、报告和详情；后一阶段能引用前面的编号", () => {
  const t = setup([
    { id: "req", title: "登记需求", during: "align", kind: "ai", prompt: "在平台登记需求", record: true },
    mcp("dev", "implement"),
    mcp("test", "verify", { arguments: { title: "x", parent: "{records.dev.id}", verdict: "{results.verify.result}" } }),
  ]);
  fs.mkdirSync(path.join(t.repo, FEATURE, "records"));
  fs.writeFileSync(path.join(t.repo, FEATURE, "records", "req.json"), JSON.stringify({ record: { id: "RQ-1", url: "https://platform.example/rq/1" } }));
  const res = t.run();
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  const s = t.state();
  assert.deepEqual(s.records.map((r: { id: string; ref: string; status: string }) => `${r.id}:${r.ref}:${r.status}`), ["req:RQ-1:recorded", "dev:GX-1:recorded", "test:GX-2:recorded"]);
  assert.equal(t.events().some((e) => e.key === "ext:req"), false, "对话登记过的不再起 agent");
  const [dev, verify] = t.calls().map((c) => c.arguments);
  assert.equal(dev.title, "登记演示");
  assert.match(dev.stage, /代码实现/);
  assert.match(dev.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual([verify.parent, verify.verdict], ["GX-1", "pass"]);
  assert.match(apiFile(t.repo, FEATURE, "stage-records.md").content, /GX-2/);
  assert.equal(t.git("status", "--porcelain", "--", `${FEATURE}/stage-records.md`).trim(), "", "汇总已提交");
  assert.match(t.events().find((e) => e.type === "start" && e.key === "report").prompt, /阶段登记「登记 test」.*编号 GX-2/);
  const shown = apiStatus(t.repo, FEATURE) as unknown as { extensions: Array<{ id: string; outcome: string; ref: string }>; records: unknown[] };
  assert.deepEqual(shown.extensions.map((x) => `${x.id}:${x.outcome}:${x.ref}`), ["req:passed:RQ-1", "dev:passed:GX-1", "test:passed:GX-2"]);
  assert.equal(shown.records.length, 3);
});

test("流水线：平台不可用时按 later 继续、用阶段结束时的内容再试；到最后仍没有就如实说明并记审计，laoshi sync 补上", () => {
  const t = setup([mcp("dev", "implement", { onFailure: "later" })]);
  fs.writeFileSync(path.join(t.platform, "down"), "");
  const res = t.run();
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  let s = t.state();
  assert.equal(s.status, "completed");
  assert.equal(s.records[0].status, "pending");
  assert.ok(s.records[0].tries >= 4, "提测说明、验证、报告之前和结束时各再试一次");
  assert.match(t.events().find((e) => e.type === "start" && e.key === "report").prompt, /没有登记成功.*平台维护中/);
  assert.match(t.events().filter((e) => e.type === "notify").at(-1).text, /laoshi sync/);
  assert.ok(t.audit().some((e) => e.code === "stage_record_missing"));
  const calls = t.calls().map((c) => c.arguments);
  assert.equal(new Set(calls.map((a) => `${a.key} ${a.commit}`)).size, 1, "每次补登记的标识和提交都是阶段结束时的");
  const detail = apiStatus(t.repo, FEATURE) as unknown as { extensions: Array<{ outcome: string }> };
  assert.equal(detail.extensions[0].outcome, "pending");

  assert.equal(t.sync().status, 1, "平台还没恢复");
  fs.rmSync(path.join(t.platform, "down"));
  const sync = t.sync();
  assert.equal(sync.status, 0, `${sync.stdout}\n${sync.stderr}`);
  s = t.state();
  assert.equal(s.records[0].status, "recorded");
  assert.equal(s.results["ext:dev"].ok, true);
  assert.match(sync.stdout, /已登记，编号 GX-/);
  // The late record is a commit of its own; an approved code review stays valid, other commits still end it.
  const head = () => t.git("rev-parse", "HEAD").trim();
  assert.equal(movedSince(t.repo, FEATURE, t.git("rev-parse", "HEAD~1").trim(), head()), false);
  t.git("commit", "-q", "--allow-empty", "-m", "x");
  fs.writeFileSync(path.join(t.repo, "a.ts"), "1");
  t.git("add", "a.ts");
  t.git("commit", "-qm", "code");
  assert.equal(movedSince(t.repo, FEATURE, t.git("rev-parse", "HEAD~1").trim(), head()), true);
});

test("流水线：登记失败默认停下；继续时重新登记，不会跳过；已登记的不重复", () => {
  const t = setup([mcp("req", "align"), mcp("dev", "implement")]);
  const first = t.run();
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  // A changed requirement: the alignment and the new attempt's stage are registered again; the platform is down.
  fs.writeFileSync(path.join(t.platform, "down"), "");
  fs.appendFileSync(path.join(t.repo, FEATURE, "spec.md"), "- **AC-1.2** 新增\n");
  t.git("commit", "-qam", "change");
  const stopped = t.run("--resume");
  assert.notEqual(stopped.status, 0);
  assert.match(t.state().stopReason, /扩展：登记 req.*平台维护中/);
  fs.rmSync(path.join(t.platform, "down"));
  const again = t.run("--resume");
  assert.equal(again.status, 0, `${again.stdout}\n${again.stderr}`);
  const s = t.state();
  assert.deepEqual(s.records.map((r: { id: string; attempt: number; status: string }) => `${r.id}:${r.attempt}:${r.status}`), ["req:1:recorded", "dev:1:recorded", "req:2:recorded", "dev:2:recorded"]);
  assert.equal(new Set(s.records.map((r: { key: string }) => r.key)).size, 4);
});

test("流水线：AI 登记没交凭证时提醒一次，等待审批不算失败；说没登记成功的不当作成功", () => {
  const t = setup(
    [
      { id: "ok", title: "登记甲", after: "design", kind: "ai", prompt: "登记", record: true },
      { id: "no", title: "登记乙", after: "design", kind: "ai", prompt: "登记", record: true, onFailure: "warn" },
      { id: "plain", title: "生成用例", after: "design", kind: "ai", prompt: "写用例" },
    ],
    { "ext:ok": { permission: true, skipResultFirst: true, result: { record: { id: 88 } } }, "ext:no": { result: { error: "没有权限" } } },
  );
  const res = t.run();
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  const s = t.state();
  assert.deepEqual(s.records.map((r: { ref: string | null; error: string | null }) => r.ref ?? r.error), ["88", "没有权限"]);
  assert.equal(s.results["ext:plain"].ok, true);
  assert.equal(t.events().filter((e) => e.type === "followUp" && e.key === "ext:ok").length, 1);
  assert.equal(t.events().filter((e) => e.type === "start" && e.key === "ext:no").length, 1, "warn 不再试");
});

test("启动前检查：会停下流程的登记用不了时不开始", () => {
  const t = setup([mcp("dev", "implement", { server: "nope" })]);
  const res = t.run();
  assert.equal(res.status, 2);
  assert.match(res.stdout + res.stderr, /用不了.*没有「nope」/);
  assert.equal(fs.existsSync(path.join(t.repo, FEATURE, ".pipeline", "state.json")), false);
});

test("对话：对齐期间要做的事列在对话现状里，写了凭证后显示已完成", () => {
  const t = setup([{ id: "req", title: "登记需求", during: "align", kind: "ai", skill: "skills/reg", prompt: "登记到平台", record: true }]);
  const facts = () => chatNext({ repo: t.repo, featureDir: FEATURE, configPath: t.configPath, profile: null });
  const text = chatNextText(facts());
  assert.match(text, /「登记需求」还没有做：按 .*skills.reg.* 的说明做；登记到平台/);
  assert.match(text, /records\/req\.json/);
  fs.mkdirSync(path.join(t.repo, FEATURE, "records"));
  fs.writeFileSync(path.join(t.repo, FEATURE, "records", "req.json"), '{"record":{"id":"RQ-7"}}');
  assert.match(chatNextText(facts()), /「登记需求」已完成：RQ-7/);
});
