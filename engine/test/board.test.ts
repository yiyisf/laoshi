import assert from "node:assert/strict";
import { test } from "node:test";
import type { RequirementView } from "../../ui/shared/view-model.js";
import { createBoardServer } from "../src/board.js";

const SAMPLE: RequirementView[] = [
  {
    key: "repo::demo",
    repo: "/work/repo",
    project: "demo-app",
    featureDir: "docs/features/20261121-demo",
    title: "支持批量导出",
    branch: "feature/20261121-demo",
    type: null,
    profile: "standard",
    stage: "等待确认方案",
    status: "waiting_for_approval",
    attention: "approval",
    running: false,
    updatedAt: "2026-11-21T08:00:00.000Z",
    current: [],
    waiting: { since: "2026-11-21T08:00:00.000Z", questions: [] },
  },
];

test("createBoardServer 提供看板页面、详情/文件接口与受令牌保护的操作接口", async () => {
  const ran: Array<{ action: string; repo: string; featureDir: string }> = [];
  const { server, csrfToken } = createBoardServer({
    platformName: "dsh",
    handlers: {
      list: () => SAMPLE,
      sessions: () => [],
      detail: (repo, feature) => ({ repo, feature, files: ["preview.md", "spec.md"] }),
      file: (_repo, _feature, file) => ({ file, content: `# ${file}\n测试正文` }),
      run: (input) => {
        ran.push({ action: input.action, repo: input.repo, featureDir: input.featureDir });
        return { ok: true, message: `已执行 ${input.action}` };
      },
    },
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /laoshi · 需求看板/);
    assert.match(html, /支持批量导出/);
    assert.match(html, /需要你处理/);

    const listRes = await fetch(`${base}/api/list`);
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { items: RequirementView[] };
    assert.equal(listJson.items.length, 1);

    const detailRes = await fetch(`${base}/api/detail?repo=/work/repo&feature=docs/features/20261121-demo`);
    assert.equal(detailRes.status, 200);
    const detailJson = (await detailRes.json()) as { files: string[] };
    assert.deepEqual(detailJson.files, ["preview.md", "spec.md"]);

    // History endpoint not enabled -> 404
    const noHist = await fetch(`${base}/api/history?repo=/work/repo&feature=docs/features/20261121-demo`);
    assert.equal(noHist.status, 404);

    // Empty change text -> 400
    const emptyChange = await fetch(`${base}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ action: "change", repo: "/work/repo", featureDir: "docs/features/20261121-demo", text: "   " }),
    });
    assert.equal(emptyChange.status, 400);

    // Empty handover target -> 400
    const emptyHo = await fetch(`${base}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ action: "handover", repo: "/work/repo", featureDir: "docs/features/20261121-demo", to: "" }),
    });
    assert.equal(emptyHo.status, 400);

    // Valid change & handover actions allowed
    const chAct = await fetch(`${base}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ action: "change", repo: "/work/repo", featureDir: "docs/features/20261121-demo", text: "增加 Excel 导出" }),
    });
    assert.equal(chAct.status, 200);
    assert.equal(((await chAct.json()) as { ok: boolean }).ok, true);

    const hoAct = await fetch(`${base}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ action: "handover", repo: "/work/repo", featureDir: "docs/features/20261121-demo", to: "wangwu", note: "请跟进" }),
    });
    assert.equal(hoAct.status, 200);
    assert.equal(((await hoAct.json()) as { ok: boolean }).ok, true);

    const fileRes = await fetch(`${base}/api/file?repo=/work/repo&feature=docs/features/20261121-demo&file=preview.md`);
    assert.equal(fileRes.status, 200);
    const fileJson = (await fileRes.json()) as { content: string };
    assert.match(fileJson.content, /测试正文/);

    // Missing CSRF token -> 403
    const noToken = await fetch(`${base}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "approve", repo: "/work/repo", featureDir: "docs/features/20261121-demo" }),
    });
    assert.equal(noToken.status, 403);

    // Invalid action -> 400
    const badAct = await fetch(`${base}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ action: "rm-rf", repo: "/work/repo", featureDir: "docs/features/20261121-demo" }),
    });
    assert.equal(badAct.status, 400);

    // Valid action with CSRF token -> 200
    const okAct = await fetch(`${base}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ action: "approve", repo: "/work/repo", featureDir: "docs/features/20261121-demo" }),
    });
    assert.equal(okAct.status, 200);
    const okJson = (await okAct.json()) as { ok: boolean; message: string };
    assert.equal(okJson.ok, true);
    assert.deepEqual(
      ran.map((r) => r.action),
      ["change", "handover", "approve"],
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("createBoardServer 只读模式拒绝全部 POST /api/action", async () => {
  const { server, csrfToken } = createBoardServer({
    readOnly: true,
    handlers: {
      list: () => SAMPLE,
      sessions: () => [],
      detail: () => ({}),
      file: () => ({}),
      run: () => ({ ok: true, message: "should not run" }),
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ action: "approve", repo: "/work/repo", featureDir: "docs/features/20261121-demo" }),
    });
    assert.equal(res.status, 403);
    const chRes = await fetch(`http://127.0.0.1:${addr.port}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ action: "change", repo: "/work/repo", featureDir: "docs/features/20261121-demo", text: "改一下" }),
    });
    assert.equal(chRes.status, 403);
    const hoRes = await fetch(`http://127.0.0.1:${addr.port}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ action: "handover", repo: "/work/repo", featureDir: "docs/features/20261121-demo", to: "lisi" }),
    });
    assert.equal(hoRes.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("createBoardServer 验收工作台支持读取清单、一键试用与提交验收结论", async () => {
  const calls: string[] = [];
  const { server, csrfToken } = createBoardServer({
    handlers: {
      list: () => SAMPLE,
      sessions: () => [],
      detail: () => ({ files: ["preview.md"] }),
      file: () => ({ content: "ok" }),
      run: () => ({ ok: true, message: "ok" }),
      acceptance: () => ({
        checklist: {
          title: "支持批量导出",
          specVersion: "1",
          reportVerdict: "已完成",
          items: [{ id: "AC-1.1", kind: "criterion", title: "可导出 CSV", details: [], required: true, pipeline: "pass", evidence: "AC-1.1 通过" }],
          notes: ["测试账号：demo"],
        },
        howTo: ["怎么跑起来：", "npm run dev"],
        hasAcceptanceRecord: false,
      }),
      tryRun: async ({ stop }) => {
        calls.push(stop ? "try:stop" : "try:start");
        return { ok: true, message: stop ? "已停止" : "已启动", services: stop ? [] : [{ name: "web", url: "http://127.0.0.1:4100", running: true, output: null }], howTo: [], stopped: stop };
      },
      submitAcceptance: ({ answers, reviewer }) => {
        calls.push(`accept:${reviewer}:${answers.length}`);
        if (answers.length === 0) return { ok: false, missing: ["AC-1.1"], message: "还有 1 条必验项未勾选" };
        return { ok: true, verdict: "通过", committed: true, message: "验收结论「通过」已写入 acceptance.md并提交。" };
      },
    },
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const acc = await fetch(`${base}/api/acceptance?repo=/work/repo&feature=docs/features/20261121-demo`);
    assert.equal(acc.status, 200);
    const accJson = (await acc.json()) as { checklist: { items: Array<{ id: string }> }; howTo: string[] };
    assert.equal(accJson.checklist.items[0].id, "AC-1.1");
    assert.ok(accJson.howTo.includes("npm run dev"));

    const tryStart = await fetch(`${base}/api/try`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ repo: "/work/repo", featureDir: "docs/features/20261121-demo", stop: false }),
    });
    assert.equal(tryStart.status, 200);
    const tryJson = (await tryStart.json()) as { ok: boolean; services: Array<{ url: string }> };
    assert.equal(tryJson.services[0].url, "http://127.0.0.1:4100");

    const missing = await fetch(`${base}/api/acceptance`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ repo: "/work/repo", featureDir: "docs/features/20261121-demo", reviewer: "测试同事", answers: [] }),
    });
    assert.equal(missing.status, 400);

    const submitted = await fetch(`${base}/api/acceptance`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Laoshi-Token": csrfToken },
      body: JSON.stringify({ repo: "/work/repo", featureDir: "docs/features/20261121-demo", reviewer: "测试同事", answers: [{ id: "AC-1.1", mark: "pass", note: "核对无误" }] }),
    });
    assert.equal(submitted.status, 200);
    const subJson = (await submitted.json()) as { ok: boolean; verdict: string };
    assert.equal(subJson.ok, true);
    assert.equal(subJson.verdict, "通过");
    assert.deepEqual(calls, ["try:start", "accept:测试同事:0", "accept:测试同事:1"]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("createBoardServer /api/history 返回变更记录、commit 与负责人信息", async () => {
  const { server } = createBoardServer({
    handlers: {
      list: () => SAMPLE,
      sessions: () => [],
      detail: () => ({ files: [] }),
      file: () => ({ content: "" }),
      run: () => ({ ok: true, message: "ok" }),
      history: () => ({
        specVersion: "2",
        changes: [{ title: "2026-11-23 调整导出", body: "- 支持 Excel" }],
        commits: [{ commit: "abc1234", date: "2026-11-23T10:00:00Z", author: "dev", subject: "v2", diff: "+Excel", truncated: false }],
        owner: { owner: "lisi", history: [] },
      }),
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/history?repo=/work/repo&feature=docs/features/20261121-demo`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as { specVersion: string; changes: Array<{ title: string }>; owner: { owner: string } };
    assert.equal(json.specVersion, "2");
    assert.equal(json.changes[0].title, "2026-11-23 调整导出");
    assert.equal(json.owner.owner, "lisi");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("createBoardServer 支持代理前缀、dsh 内嵌标记、主题参数与执行记录跳转脚本", async () => {
  const vm = await import("node:vm");
  const { server } = createBoardServer({
    platformName: "dsh",
    handlers: {
      list: () => SAMPLE,
      sessions: () => ["sess-origin-1", "sess-child-1"],
      detail: () => ({ files: ["spec.md"] }),
      file: () => ({ content: "" }),
      run: () => ({ ok: true, message: "ok" }),
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/?theme=light`, {
      headers: { "x-laoshi-prefix": "/laoshi/", "x-laoshi-host": "dsh" },
    });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /data-theme="light"/);
    assert.match(html, /"apiBase":"\/laoshi\/api"/);
    assert.match(html, /"embedHost":"dsh"/);
    assert.match(html, /laoshi:open-session/);
    assert.match(html, /查看执行记录 ↗/);
    assert.match(html, /打开需求对话 ↗/);
    assert.match(html, /laoshi:open-requirement/);
    assert.match(html, /id="rk-detail-view"/);
    assert.match(html, /返回需求列表/);
    assert.match(html, /data-nav="stats"/);
    assert.match(html, /data-nav="config"/);
    assert.match(html, /renderMarkdownHtml/);
    assert.match(html, /renderTsvTableNode/);

    const m = /<script>([\s\S]*?)<\/script>/.exec(html);
    assert.ok(m, "看板 HTML 包含内联脚本");
    assert.doesNotThrow(() => new vm.Script(m[1]), "内联脚本语法应合法");

    // Extract and execute the Markdown renderer helpers in isolation to verify regex escaping and XSS sanitization.
    const declEnd = m[1].indexOf("let activeGroup");
    const escStart = m[1].indexOf("function escHtml(");
    const escEnd = m[1].indexOf("function fmtMinutes(");
    const mdStart = m[1].indexOf("function formatInlineMd(");
    const mdEnd = m[1].indexOf("function renderTsvTableNode(");
    const mdScript = `${m[1].slice(0, declEnd)}
${m[1].slice(escStart, escEnd)}
${m[1].slice(mdStart, mdEnd)}
globalThis.__mdOut = renderMarkdownHtml("# 标题\\n\\n**粗体**与 \`code\` 与 <script>alert(1)</script>\\n\\n| A | B |\\n| --- | --- |\\n| 1 | 2 |\\n\\n\`\`\`ts\\nconst x = 1;\\n\`\`\`");`;
    const mdCtx = vm.createContext({ globalThis: {} });
    vm.runInContext(mdScript, mdCtx);
    const mdHtml = String((mdCtx.globalThis as Record<string, unknown>).__mdOut);
    assert.match(mdHtml, /<h1>标题<\/h1>/);
    assert.match(mdHtml, /<strong>粗体<\/strong>/);
    assert.match(mdHtml, /<code>code<\/code>/);
    assert.match(mdHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(mdHtml, /<table class="rk-table"><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead>/);
    assert.match(mdHtml, /<pre><code>const x = 1;<\/code><\/pre>/);

    // Optional handlers return 404 when unconfigured.
    assert.equal((await fetch(`http://127.0.0.1:${addr.port}/api/stats`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${addr.port}/api/governance`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${addr.port}/api/config`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${addr.port}/api/review-url?repo=/r&feature=f&page=code`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${addr.port}/api/review-url?repo=/r&feature=f&page=bogus`)).status, 400);

    const missingSession = await fetch(`http://127.0.0.1:${addr.port}/api/session-requirement`);
    assert.equal(missingSession.status, 400);

    const originMatch = await fetch(`http://127.0.0.1:${addr.port}/api/session-requirement?sessionId=sess-origin-1`).then((r) => r.json()) as Record<string, unknown>;
    assert.equal(originMatch.matched, true);
    assert.equal(originMatch.key, SAMPLE[0].key);
    assert.equal(originMatch.featureDir, SAMPLE[0].featureDir);

    const stepMatch = await fetch(`http://127.0.0.1:${addr.port}/api/session-requirement?sessionId=sess-child-1`).then((r) => r.json()) as Record<string, unknown>;
    assert.equal(stepMatch.matched, true);
    assert.equal(stepMatch.key, SAMPLE[0].key);

    const unknownMatch = await fetch(`http://127.0.0.1:${addr.port}/api/session-requirement?sessionId=sess-none`).then((r) => r.json()) as Record<string, unknown>;
    assert.equal(unknownMatch.matched, false);

    const bad = await fetch(`http://127.0.0.1:${addr.port}/`, {
      headers: { "x-laoshi-prefix": "//evil.example" },
    });
    const badHtml = await bad.text();
    assert.match(badHtml, /"apiBase":"\/api"/, "非法前缀被忽略");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("createBoardServer /api/stats、/api/config 与 /api/review-url 返回正确数据与参数校验", async () => {
  const { server } = createBoardServer({
    readOnly: true,
    handlers: {
      list: () => SAMPLE,
      sessions: () => [],
      detail: () => ({}),
      file: () => ({ content: "" }),
      run: () => ({ ok: true, message: "ok" }),
      stats: ({ since, month }) => ({ active: 3, period: since ?? month ?? "30d" }),
      governance: ({ since, month, user, project, category }) => ({
        schema: 1,
        since: since ?? null,
        month: month ?? null,
        filters: { user: user ?? null, project: project ?? null, category: category ?? null },
        summary: { requirementsTotal: 2, compliantCount: 1, complianceRate: 0.5 },
      }),
      config: (repo) => ({ repo: repo ?? null, groups: [] }),
      reviewUrl: async ({ repo, featureDir, page, readOnly }) => ({ url: `http://127.0.0.1:6781/${page}/${featureDir}?ro=${readOnly}&repo=${encodeURIComponent(repo)}` }),
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  try {
    const st = await fetch(`http://127.0.0.1:${addr.port}/api/stats?month=2026-11`).then((r) => r.json()) as Record<string, unknown>;
    assert.equal(st.active, 3);
    assert.equal(st.period, "2026-11");

    const cfg = await fetch(`http://127.0.0.1:${addr.port}/api/config?repo=/tmp/demo`).then((r) => r.json()) as Record<string, unknown>;
    assert.equal(cfg.repo, "/tmp/demo");

    const revBad = await fetch(`http://127.0.0.1:${addr.port}/api/review-url?feature=f`);
    assert.equal(revBad.status, 400);

    const revOk = await fetch(`http://127.0.0.1:${addr.port}/api/review-url?repo=/tmp/demo&feature=feat-1&page=code`).then((r) => r.json()) as Record<string, unknown>;
    assert.equal(revOk.url, "http://127.0.0.1:6781/code/feat-1?ro=true&repo=%2Ftmp%2Fdemo");

    const govOk = await fetch(`http://127.0.0.1:${addr.port}/api/governance?since=30d&user=alice&project=orders&category=security`).then((r) => r.json()) as Record<string, unknown>;
    assert.equal(govOk.schema, 1);
    assert.equal(govOk.since, "30d");
    assert.deepEqual(govOk.filters, { user: "alice", project: "orders", category: "security" });

    const govBadCat = await fetch(`http://127.0.0.1:${addr.port}/api/governance?category=invalid`);
    assert.equal(govBadCat.status, 400);

    const html = await fetch(`http://127.0.0.1:${addr.port}/`).then((r) => r.text());
    assert.match(html, /合规与安全/);
    assert.match(html, /\/governance\?/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("看板实时更新（O-U1）：/api/events 在需求变化时推送 change（带变化的需求），/api/overview 返回新的列表片段", async () => {
  let items: RequirementView[] = SAMPLE.map((i) => ({ ...i }));
  const { server } = createBoardServer({
    liveIntervalMs: 30,
    handlers: {
      list: () => items,
      sessions: () => [],
      detail: () => ({}),
      file: () => ({}),
      run: () => ({ ok: true, message: "" }),
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;
  const controller = new AbortController();
  try {
    const res = await fetch(`${base}/api/events`, { signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const readUntil = async (pattern: RegExp) => {
      const deadline = Date.now() + 3000;
      while (!pattern.test(text) && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
      return pattern.test(text);
    };
    assert.ok(await readUntil(/event: ready/));
    items = [{ ...items[0], stage: "开发中", status: "running", attention: null, running: true }];
    assert.ok(await readUntil(/event: change\ndata: \{"keys":\["repo::demo"\]\}/), text);

    const overview = (await (await fetch(`${base}/api/overview`)).json()) as { html: string; items: Array<{ key: string; stage: string }> };
    assert.equal(overview.items[0].stage, "开发中");
    assert.match(overview.html, /rk-kpi-grid/);
    assert.doesNotMatch(overview.html, /<main|<script/);
  } finally {
    controller.abort();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("看板页面（O-U1）：操作后局部刷新而不是整页重新加载，并订阅实时更新", async () => {
  const { renderBoardHtml } = await import("../../ui/web/board.js");
  const html = renderBoardHtml(SAMPLE, { apiBase: "/api", csrfToken: "t" });
  assert.match(html, /new EventSource\(CFG\.apiBase \+ "\/events"\)/);
  assert.match(html, /setTimeout\(refreshAfterAction, 900\)/);
  assert.equal((html.match(/window\.location\.reload\(\)/g) ?? []).length, 1, "只在没有接口时整页刷新");
});

test("现在在做什么（O-U2）：运行中的步骤、轮次、已进行的时间和上一步的结论；没在运行时为空", async () => {
  const { nowTextOf } = await import("../src/api.js");
  const now = Date.parse("2026-12-03T10:30:00Z");
  const base = { status: "running", pid: process.pid, type: null, joint: null, waitingPermission: null } as const;
  const rec = (key: string, stepId: string, round: number | null, outcome: string, startedAt: string, result: Record<string, unknown> | null = null) =>
    ({ key, stepId, round, attempt: 1, agentId: "a", startedAt, endedAt: null, outcome, followUps: 0, result, error: null });
  const state = {
    ...base,
    history: [rec("implement", "implement", null, "completed", "2026-12-03T10:00:00Z", { status: "done" }), rec("code_review-r2", "code_review", 2, "running", "2026-12-03T10:18:00Z")],
  };
  const text = nowTextOf(state as never, now) ?? "";
  assert.match(text, /正在进行「代码评审（第 2 轮）」（已进行 12 分钟）/);
  assert.match(text, /上一步「代码实现」：完成/);
  assert.equal(nowTextOf({ ...state, status: "completed" } as never, now), null);
  assert.equal(nowTextOf(null, now), null);
});

test("验收证据接口（O-U4）：只为列表中的需求提供文件", async () => {
  const asked: string[] = [];
  const { server } = createBoardServer({
    handlers: {
      list: () => SAMPLE,
      sessions: () => [],
      detail: () => ({}),
      file: () => ({}),
      run: () => ({ ok: true, message: "" }),
      evidence: (repo, feature, file) => {
        asked.push(`${repo}|${feature}|${file}`);
        return { contentType: "image/png", data: Buffer.from("png") };
      },
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const ok = await fetch(`${base}/api/evidence?repo=/work/repo&feature=docs/features/20261121-demo&path=evidence/a.png`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/png");
    const other = await fetch(`${base}/api/evidence?repo=/etc&feature=x&path=passwd`);
    assert.equal(other.status, 404);
    assert.deepEqual(asked, ["/work/repo|docs/features/20261121-demo|evidence/a.png"]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("通知链接（O-U3）：配置了看板地址时，通知带上直接打开这个需求的链接", async () => {
  const { requirementLink } = await import("../src/notifiers.js");
  assert.equal(requirementLink(null, "k"), null);
  assert.equal(requirementLink("http://127.0.0.1:7788/", "/work/repo::docs/features/x"), "http://127.0.0.1:7788/?open=%2Fwork%2Frepo%3A%3Adocs%2Ffeatures%2Fx");
  assert.equal(requirementLink("http://127.0.0.1:9000/laoshi/?theme=dark", "k"), "http://127.0.0.1:9000/laoshi/?theme=dark&open=k");
  const templatePath: string = "../../notifiers/im-template.mjs";
  const template = (await import(templatePath)) as { default: (e: unknown, o: unknown) => Promise<unknown> };
  const logs: string[] = [];
  const orig = console.log;
  console.log = (m: string) => void logs.push(m);
  const saved = process.env.REQ_KIT_NOTIFY_TEST;
  process.env.REQ_KIT_NOTIFY_TEST = "1";
  try {
    await template.default(
      { schema: 1, type: "approval", at: "", kitVersion: "", feature: { dir: "docs/features/x", name: "x", title: "演示" }, repo: "/r", branch: null, profile: "standard", originAgentId: null, text: "请确认", details: { previewPath: "p" }, links: { requirement: "http://board/?open=k" } },
      {},
    );
  } finally {
    console.log = orig;
    if (saved === undefined) delete process.env.REQ_KIT_NOTIFY_TEST;
    else process.env.REQ_KIT_NOTIFY_TEST = saved;
  }
  assert.match(logs.join("\n"), /在看板中打开：http:\/\/board\/\?open=k/);
});
