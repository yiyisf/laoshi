import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { compareTrial, comparisonText, wilson } from "../src/survey/compare.js";
import { type HumanLabel, type Label, modelResult, readLabels } from "../src/survey/labels.js";
import { checkReply, labelPrompt, labelWithModel, type ModelSession, questionOrder } from "../src/survey/model.js";
import { type Answer, type Answers, QUESTION_IDS } from "../src/survey/questions.js";
import { surveyDir } from "../src/survey/store.js";
import { type FakeSurvey, fakeSurveyRuntime } from "./fake-survey-runtime.js";
import { knownRepo } from "./survey-repo.js";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "survey-model-")));
const answers = (s: string) => Object.fromEntries(QUESTION_IDS.map((q, i) => [q, ({ y: "是", n: "否", u: "无法判断" } as Record<string, Answer>)[s[i]]])) as Answers;
const pack = (title: string) => [{ key: "D1", title: "", text: `${title}\n描述` }, { key: "I1", title: "", text: "引入" }, { key: "R1", title: "", text: "需求" }];
const session = (s: FakeSurvey): ModelSession => ({ runtime: fakeSurveyRuntime(s), profile: { provider: "x" } as ModelSession["profile"], model: "模拟" });

test("a reply: the form is checked, 是 and 否 need a quote that is there", () => {
  const seg = pack("取消后没有退款");
  assert.deepEqual(checkReply('说明 {"answer":"是","cite":[{"segment":"[D1]","quote":"取消后 没有退款"}],"reason":"r"}', seg), { reply: { answer: "是", cite: [{ segment: "D1", quote: "取消后 没有退款" }], reason: "r" } });
  for (const [cite, why] of [[[], "没有引用材料"], [[{ segment: "D1", quote: "取消后退款失败" }], "引用在材料中找不到"], [[{ segment: "R1", quote: "取消后没有退款" }], "引用在材料中找不到"]] as const) {
    const r = checkReply(JSON.stringify({ answer: "否", cite }), seg) as { reply: { answer: string; void: string } };
    assert.deepEqual([r.reply.answer, r.reply.void], ["无法判断", why]);
  }
  assert.deepEqual(checkReply('{"answer":"无法判断"}', seg), { reply: { answer: "无法判断" } });
  assert.ok("problem" in checkReply('{"answer":"可能是"}', seg));
  assert.ok("problem" in checkReply("是", seg));
});

test("the prompt has every question; the second pass asks in another, repeatable order", () => {
  assert.ok(labelPrompt().questions.Q5.includes("需求"));
  for (const id of ["a", "b", "c"]) {
    assert.deepEqual(questionOrder(id, 1), QUESTION_IDS);
    assert.notDeepEqual(questionOrder(id, 2), QUESTION_IDS);
    assert.deepEqual([...questionOrder(id, 2)].sort(), QUESTION_IDS);
    assert.deepEqual(questionOrder(id, 2), questionOrder(id, 2));
  }
});

test("labelling: two passes saved; bad form, invented quotes and disagreement end as 无法判断; what is missing is not asked", async () => {
  const dir = tmp();
  const log = path.join(dir, "log");
  const s: FakeSurvey = { answers: { 甲: "ynnnny", 乙: "ynnnny", 丙: "ynnnny", 丁: "ynnynn", 戊: "ynnnny" }, second: { 丁: "ynnnnn" }, invented: ["乙"], garbled: ["丙"], log };
  const evidence = (id: string) => (id === "戊" ? pack(id).slice(0, 1) : pack(id));
  const r = await labelWithModel(dir, session(s), ["甲", "乙", "丙", "丁", "戊"], evidence, () => undefined);
  assert.deepEqual([r.done, r.failed.length], [10, 0]);
  const labels = readLabels(dir);
  const of = (id: string) => modelResult(labels, id, labels.find((l) => l.id === id && l.who === "model")!["evidence" as never])!;
  assert.deepEqual(of("甲").answers, answers("ynnnny"));
  assert.deepEqual([of("乙").voided.length, of("乙").replies.Q0.void], [6, "引用在材料中找不到"]);
  assert.match(of("丙").replies.Q0.void!, /没有按格式回答/);
  assert.deepEqual([of("丁").split, of("丁").answers.Q3], [["Q3"], "无法判断"]);
  assert.equal(of("戊").replies.Q4.unasked, "没有需求原文");
  const given = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { title: string; cwd: string; parent: null; text: string });
  assert.equal(given.filter((g) => g.title === "戊").length, 6);
  // The model is told neither where the repository nor where the survey data is, and leaves nothing behind.
  for (const g of given) {
    assert.ok(!g.text.includes(dir) && !g.cwd.startsWith(dir));
    assert.ok(!fs.existsSync(g.cwd));
  }
  assert.equal((await labelWithModel(dir, session(s), ["甲"], evidence, () => undefined)).skipped, 2);
});

test("labelling: a corrected form counts, an answer in the conversation too", async () => {
  for (const more of [{ slip: true }, { inChat: true }]) {
    const dir = tmp();
    await labelWithModel(dir, session({ answers: { 甲: "ynnnny" }, ...more }), ["甲"], pack, () => undefined);
    const l = readLabels(dir)[0];
    assert.equal(l.who === "model" && l.replies.Q5.answer, "是");
  }
});

test("labelling: a platform failure records nothing, stops after three in a row, and is made up later", async () => {
  const dir = tmp();
  const ids = ["甲", "乙", "丙"];
  const r = await labelWithModel(dir, session({ down: ["乙", "丙"] }), ids, pack, () => undefined);
  assert.deepEqual([r.done, r.failed.length, r.gaveUp], [2, 3, true]);
  assert.equal(readLabels(dir).length, 2);
  const again = await labelWithModel(dir, session({}), ids, pack, () => undefined);
  assert.deepEqual([again.done, again.skipped], [4, 2]);
});

/** `n` pairs of blind and model answers; the first `agree` have the same source. */
function trial(n: number, agree: number, human: (i: number) => string, verdict?: string): Label[] {
  return Array.from({ length: n }, (_, i) => i).flatMap((i) => {
    const id = `d${i}`;
    const h: HumanLabel = { who: "human", id, at: "", stage: "blind", answers: answers(human(i)), era: "近期变更", exposedBy: null, catchAt: null, note: "" };
    const m = answers(i < agree ? human(i) : "yynnnn");
    const pass = (p: 1 | 2): Label => ({ who: "model", id, at: "", pass: p, prompt: "p", evidence: "e", model: "", seconds: 1, replies: Object.fromEntries(QUESTION_IDS.map((q) => [q, { answer: m[q] }])) as never });
    return [h, pass(1), pass(2), ...(verdict && i >= agree ? [{ ...h, stage: "confirm" as const, verdicts: { Q1: verdict as never } }] : [])];
  });
}
const mixed = (i: number) => ["ynnnyn", "ynnynn", "ynnnny", "ynynnn"][i % 4];
const compared = (labels: Label[], n = 20) => compareTrial(labels, Array.from({ length: n }, (_, i) => `d${i}`), () => "e");

test("trial: the thresholds, always against guessing the most common source", () => {
  assert.equal(compared(trial(20, 16, mixed)).advice, "continue");
  assert.equal(compared(trial(20, 15, mixed)).advice, "revise");
  assert.equal(compared(trial(20, 11, mixed)).advice, "manual");
  // 17/20 is no achievement when one source makes up 18 of 20.
  const lopsided = compared(trial(20, 17, (i) => (i < 18 ? "ynnnny" : "ynnynn")));
  assert.deepEqual([lopsided.sourceAgreed, lopsided.baseline, lopsided.advice], [17, { source: "实现错误", agreed: 18 }, "revise"]);
  assert.equal(compared(trial(20, 14, mixed, "问题有歧义")).advice, "ambiguous");
  assert.equal(compared(trial(20, 14, mixed, "模型错了")).advice, "revise");
  assert.equal(compared(trial(9, 9, mixed)).advice, "small");
  assert.match(comparisonText(compared(trial(20, 16, mixed))), /来源一致：16\/20[\s\S]*58%～92%[\s\S]*不能证明/);
});

test("trial: the interval of 16 in 20 is 58% to 92%", () => {
  assert.deepEqual(wilson(16, 20).map((x) => Math.round(x * 1000) / 10), [58.4, 91.9]);
  assert.deepEqual(wilson(0, 0), [0, 1]);
});

test("commands with a model: try, compare, warn after a changed question, new batch, the rest only on advice", () => {
  const known = knownRepo();
  const home = tmp();
  const scenario = path.join(home, "scenario.json");
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ agents: { builder: { provider: "claude/x" }, reviewer: { provider: "claude/x" } } }));
  const env = { ...process.env, LAOSHI_HOME: home, REQ_PIPELINE_FAKE_RUNTIME: path.resolve(import.meta.dirname, "fake-survey-runtime.ts"), FAKE_SURVEY: scenario };
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), path.resolve(import.meta.dirname, "../src/survey/main.ts"), ...args], { cwd: known.dir, encoding: "utf8", env });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  fs.writeFileSync(scenario, "{}");
  const checked = run("check", "--model");
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /✓ 模型（符合）.*6 个问题中，6 个/);
  assert.equal(run("import", known.csv, "--yes").code, 0);
  assert.equal(run("trace").code, 0);
  const tried = run("label", "--model", "--size", "6");
  assert.equal(tried.code, 0, tried.out);
  assert.match(tried.out, /还没有盲标这一批[\s\S]*其余 15 条大约需要/);
  assert.equal(readLabels(surveyDir(known.dir, env)).length, 12);

  const rest = run("label", "--model", "--rest");
  assert.equal(rest.code, 1);
  assert.match(rest.out, /不宜/);

  fs.mkdirSync(path.join(home, "prompts.local", "survey"), { recursive: true });
  fs.writeFileSync(path.join(home, "prompts.local", "survey", "label.md.replace.md"), "## Q3\n\n只在特殊条件下出现吗？\n");
  const changed = run("label", "--model", "--size", "6");
  assert.match(changed.out, /问法改过了[\s\S]*--new-batch/);
  const fresh = run("label", "--model", "--size", "6", "--new-batch");
  assert.equal(fresh.code, 0, fresh.out);
  const { trials } = JSON.parse(fs.readFileSync(path.join(surveyDir(known.dir, env), "survey.json"), "utf8")) as { trials: string[][] };
  assert.equal(new Set(trials.flat()).size, 12);

  fs.writeFileSync(scenario, JSON.stringify({ down: Object.values(JSON.parse(fs.readFileSync(path.join(surveyDir(known.dir, env), "source", "defects.json"), "utf8")) as Array<{ title: string }>).map((d) => d.title) }));
  const down = run("label", "--model", "--rest", "--yes");
  assert.equal(down.code, 1);
  assert.match(down.out, /连续 3 次失败/);
});
