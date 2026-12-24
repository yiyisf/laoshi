import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { locateQuote } from "../src/survey/cite.js";
import { appendLabel, confirmQueue, drawTrial, evidenceHash, type HumanLabel, type ModelLabel, modelResult, readLabels, type Reply } from "../src/survey/labels.js";
import { createSurveyServer } from "../src/survey/page.js";
import { type Answer, type Answers, classify, QUESTION_IDS, unanswerable } from "../src/survey/questions.js";
import { surveyDir } from "../src/survey/store.js";
import { loadHistories, type Trace } from "../src/survey/trace.js";
import { readEvidence, readTraces } from "../src/survey/work.js";
import { readSurvey } from "../src/survey/store.js";
import { type KnownRepo, knownRepo } from "./survey-repo.js";

const MAIN = path.resolve(import.meta.dirname, "../src/survey/main.ts");
let known: KnownRepo;
let home: string;
let dir: string;
let server: Server | undefined;

function run(...args: string[]) {
  const r = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), MAIN, ...args], { cwd: known.dir, encoding: "utf8", env: { ...process.env, LAOSHI_HOME: home } });
  return { code: r.status, out: r.stdout + r.stderr };
}

/** Six answers from "是否?是…": y, n, u per question. */
const answers = (s: string): Answers => Object.fromEntries(QUESTION_IDS.map((q, i) => [q, ({ y: "是", n: "否", u: "无法判断" } as Record<string, Answer>)[s[i]]])) as Answers;
const model = (id: string, pass: 1 | 2, a: string, evidence: string, more: Partial<Record<string, Partial<Reply>>> = {}): ModelLabel => ({ who: "model", id, at: "", pass, prompt: "p", evidence, model: "m", seconds: 1, replies: Object.fromEntries(Object.entries(answers(a)).map(([q, answer]) => [q, { answer, ...more[q] }])) as ModelLabel["replies"] });

before(() => {
  known = knownRepo();
  home = fs.mkdtempSync(path.join(os.tmpdir(), "survey-home-"));
  dir = surveyDir(known.dir, { LAOSHI_HOME: home });
  const imported = run("import", known.csv, "--requirements", known.requirements, "--yes");
  assert.equal(imported.code, 0, imported.out);
  const traced = run("trace", "--ignore", known.commits.format);
  assert.equal(traced.code, 0, traced.out);
});
after(() => server?.close());

test("source: the first 是 decides, the others are kept, an open question before it is flagged", () => {
  const c = (s: string, era: "近期变更" | "历史遗留" | "无法判断" = "近期变更") => classify(answers(s), era);
  assert.equal(c("nyyyyy").source, "非本系统缺陷");
  assert.equal(c("yynnnn").source, "环境或发布");
  assert.deepEqual(c("ynyyyn"), { source: "影响旧功能", also: ["特殊条件", "需求未写明"], pending: false });
  assert.deepEqual(c("ynnyyn"), { source: "特殊条件", also: ["需求未写明"], pending: false });
  assert.equal(c("ynnnyn").source, "需求遗漏");
  assert.equal(c("ynnnny").source, "实现错误");
  assert.equal(c("ynnnnn", "历史遗留").source, "历史逻辑缺陷");
  assert.equal(c("ynnnnn", "近期变更").source, "无法判断");
  assert.equal(c("ynuynn").pending, true);
  assert.equal(c("ynnyun").pending, false);
});

test("missing material: the questions that need it are not asked", () => {
  const seg = (key: string) => ({ key, title: "", text: "" });
  assert.deepEqual(Object.keys(unanswerable([seg("D1")])), ["Q2", "Q4", "Q5"]);
  assert.deepEqual(unanswerable([seg("D1"), seg("I1"), seg("R1")]), {});
});

test("quotes: word for word, whitespace aside", () => {
  assert.deepEqual(locateQuote("用户 点击\n取消", "点击取消"), [3, 8]);
  assert.equal(locateQuote("用户点击取消", "用户点了取消"), null);
  assert.equal(locateQuote("abc", "  "), null);
});

test("trial: spread over how well defects were traced, the same again for the same seed", () => {
  const traces = readTraces(dir);
  const a = drawTrial(traces, 10, "s");
  assert.equal(new Set(a).size, 10);
  assert.deepEqual(drawTrial([...traces].reverse(), 10, "s"), a);
  assert.notDeepEqual(drawTrial(traces, 10, "t"), a);
  assert.equal(drawTrial(traces, 99, "s").length, 21);
  const untraced = traces.filter((t) => t.fixes.length === 0).map((t) => t.id);
  assert.equal(a.filter((id) => untraced.includes(id)).length, 1);
});

test("queue: disagreement and void quotes first, then undecided, then weak links, then a random part", () => {
  const t = (id: string, more: Partial<Trace> = {}): Trace => ({ id, fixes: [{ repo: "r", hash: "h", day: "", subject: "", how: "number" }], candidates: [], introducing: [{ repo: "r", hash: "i", day: "", subject: "", how: "changed", lines: 1, files: [], bulk: false }], requirements: [], era: "近期变更", notes: [], ...more });
  const both = (id: string, a: string, b = a, more = {}) => [model(id, 1, a, "e", more), model(id, 2, b, "e")];
  const many = Array.from({ length: 12 }, (_, i) => `ok${i}`);
  const labels = [...many.flatMap((id) => both(id, "ynnynn")), ...both("weak", "ynnynn"), ...both("open", "ynuynn"), ...both("old", "ynnynn"), ...both("split", "ynnynn", "ynnnnn"), ...both("void", "ynnynn", "ynnynn", { Q1: { void: "x" } }), model("half", 1, "ynnynn", "e")];
  const traces = [...many.map((id) => t(id)), t("weak", { introducing: [] }), t("open"), t("old", { era: "历史遗留" }), t("split"), t("void"), t("half")];
  const q = confirmQueue(labels, traces, () => "e");
  assert.deepEqual(q.slice(0, 5).map((x) => x.id), ["split", "void", "open", "old", "weak"]);
  assert.deepEqual([q.length, q.at(-1)!.why], [10, "随机抽查"]);
  // Answers about other evidence do not count.
  assert.equal(confirmQueue(labels, traces, () => "other").length, 0);
});

test("labels: a line cut off by a crash loses only itself", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "survey-labels-"));
  const l = model("a", 1, "ynnynn", "e");
  appendLabel(d, l);
  fs.appendFileSync(path.join(d, "labels.jsonl"), '{"who":"mod');
  appendLabel(d, { ...l, pass: 2 });
  assert.deepEqual(readLabels(d).map((x) => (x as ModelLabel).pass), [1, 2]);
  assert.equal(modelResult(readLabels(d), "a", "e")!.split.length, 0);
});

async function serve(mode: "label" | "confirm", ids: string[]) {
  server?.close();
  server = createSurveyServer({ dir, mode, items: ids.map((id) => ({ id, why: "" })), token: "tok", histories: () => loadHistories(readSurvey(dir)) });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/s/tok/`;
  const post = async (p: string, body: unknown) => {
    const r = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };
  return { base, post, state: async () => (await (await fetch(`${base}api/state`)).json()) as { items: any[] } };
}

test("page: blind answers never come with a model's; the token and the content type are needed", async () => {
  const id = "BUG-101";
  const e = evidenceHash(readEvidence(dir, id));
  appendLabel(dir, model(id, 1, "ynnnny", e, { Q5: { reason: "模型的理由", cite: [{ segment: "D1", quote: "九折券减了九成" }] } }));
  appendLabel(dir, model(id, 2, "ynnnny", e));
  const blind = await serve("label", [id]);
  assert.doesNotMatch(JSON.stringify(await blind.state()), /模型的理由|"model"/);
  assert.equal((await fetch(blind.base.replace("/tok/", "/bad/"))).status, 404);
  assert.equal((await fetch(blind.base)).status, 200);
  assert.equal((await fetch(`${blind.base}../../etc/passwd`)).status, 404);
  assert.equal((await fetch(`${blind.base}api/save`, { method: "POST", body: "{}" })).status, 415);

  assert.equal((await blind.post("api/save", { id, answers: { Q0: "是" }, era: "近期变更" })).status, 400);
  assert.equal((await blind.post("api/save", { id: "BUG-999", answers: answers("ynnnny"), era: "近期变更" })).status, 404);
  const saved = await blind.post("api/save", { id, answers: answers("ynnyny"), era: "近期变更", catchAt: "乱写", note: " x " });
  assert.equal(saved.body.source, "特殊条件");
  const last = readLabels(dir).at(-1) as HumanLabel;
  assert.deepEqual([last.stage, last.catchAt, last.note], ["blind", null, "x"]);

  const shown = (await (await serve("confirm", [id])).state()).items[0];
  assert.equal(shown.blind.Q3, "是");
  assert.equal(shown.model.answers.Q3, "否");
  const mark = shown.model.marks[0];
  assert.equal(shown.segments[0].text.slice(mark.from, mark.to), "九折券减了九成");
});

test("page: picking another fix commit traces the defect again", async () => {
  const page = await serve("label", ["BUG-107"]);
  assert.equal((await page.post("api/fix", { id: "BUG-107", repo: "mall", hash: "0".repeat(40) })).status, 400);
  const none = await page.post("api/fix", { id: "BUG-107", hash: null });
  assert.deepEqual([none.body.item.fixes.length, none.body.item.unanswerable.Q2], [0, "没有找到引入提交"]);
  const c = none.body.item.candidates[0];
  const chosen = await page.post("api/fix", { id: "BUG-107", repo: c.repo, hash: c.hash });
  assert.equal(chosen.body.item.fixes[0].how, "chosen");
  assert.equal(readTraces(dir).find((t) => t.id === "BUG-107")!.introducing[0].hash, known.commits.notice);
});

/** The answers a person who knows the planted defects would give. */
const TRUE_ANSWERS: Record<string, string> = { 实现错误: "ynnnny", 需求遗漏: "ynnnyn", 历史逻辑缺陷: "ynnnuu", 无法判断: "ynnnuu", 非本系统缺陷: "nnnnnn", 环境或发布: "yynnnn", 影响旧功能: "ynynnn", 特殊条件: "ynnyuu" };

test("the whole way without a model: every planted defect ends up with its source; the report counts them", async () => {
  const page = await serve("label", Object.keys(known.expected));
  for (const [id, e] of Object.entries(known.expected)) {
    const r = await page.post("api/save", { id, answers: answers(TRUE_ANSWERS[e.source]), era: e.era, exposedBy: id === "BUG-113" ? "数据或用量变化" : null });
    assert.equal(r.body.source, e.source, id);
  }
  const done = run("report");
  assert.equal(done.code, 0, done.out);
  const tsv = fs.readFileSync(path.join(dir, "defects.tsv"), "utf8").trim().split("\n").map((l) => l.split("\t"));
  assert.equal(tsv.length, 22);
  assert.deepEqual(tsv.find((r) => r[0] === "BUG-113")!.slice(1, 8), ["2026-03", "库存", "特殊条件", "", "历史遗留", "数据或用量变化", "开发与证明"]);
  const report = fs.readFileSync(path.join(dir, "report.md"), "utf8");
  assert.match(report, /\| 实现错误 \| 6 \| 0 \| 0 \| 6\/20 \|/);
  assert.match(report, /\| 历史逻辑缺陷 \| 0 \| 2 \| 0 \| 2\/20 \|/);
  assert.match(report, /不是“缺陷率”/);
  const share = fs.readFileSync(path.join(dir, "summary-share.md"), "utf8");
  assert.doesNotMatch(share, /BUG-|mall|库存|优惠券|订单/);
  for (const text of [report, share, tsv.join()]) assert.doesNotMatch(text, /某人|example\.invalid/);
});

test("report --to-repo shows the content and waits; clean lists and waits", () => {
  const target = path.join(known.dir, ".laoshi", "system", "defects.tsv");
  const asked = run("report", "--to-repo");
  assert.equal(asked.code, 1);
  assert.match(asked.out, /BUG-113\t2026-03/);
  assert.ok(!fs.existsSync(target));
  assert.equal(run("report", "--to-repo", "--yes").code, 0);
  assert.ok(fs.existsSync(target));
  const listed = run("clean");
  assert.equal(listed.code, 1);
  assert.match(listed.out, /evidence（\d+ 个文件）[\s\S]*次人工回答/);
  assert.ok(fs.existsSync(dir));
});

test("label: prints the address, ends when the page is closed, and says what is next", async () => {
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), MAIN, "label", "--no-open", "--size", "3"], { cwd: known.dir, env: { ...process.env, LAOSHI_HOME: home } });
  let out = "";
  const url = await new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (d) => {
      out += d;
      const m = /页面：(\S+)/.exec(out);
      if (m) resolve(m[1]);
    });
    child.on("exit", () => reject(new Error(out)));
  });
  const ended = new Promise<number | null>((r) => child.on("exit", (c) => r(c)));
  const state = (await (await fetch(`${url}api/state`)).json()) as { items: unknown[] };
  assert.equal(state.items.length, 3);
  await fetch(`${url}api/close`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(await ended, 0);
  assert.match(out, /已回答 3\/3 条[\s\S]*label --rest/);
});
