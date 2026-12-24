import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, test } from "node:test";
import { buildEvidence, cap, mask } from "../src/survey/evidence.js";
import { readDefects, readRequirements } from "../src/survey/import.js";
import type { Survey } from "../src/survey/store.js";
import { enclosing, eraOf, loadHistories, parseHunks, reliability, type RepoHistory, type Trace, traceDefect } from "../src/survey/trace.js";
import { type KnownRepo, knownRepo } from "./survey-repo.js";

let known: KnownRepo;
let histories: RepoHistory[];
let survey: Survey;
let traces: Map<string, Trace>;

before(() => {
  known = knownRepo();
  survey = { schema: 1, repos: [{ name: "mall", root: known.dir }], legacyDays: 365, ignoreCommits: [known.commits.format.slice(0, 10)] };
  histories = loadHistories(survey);
  const requirements = [...readRequirements(known.requirements), { id: "20260108-shipping", title: "发货按钮", text: "已付款且未退款的订单才能发货。" }];
  traces = new Map(readDefects(known.csv).defects.map((d) => [d.id, traceDefect(d, survey, histories, requirements, {})]));
});

test("known answers: fix, introducing commit, era and requirement of every planted defect", () => {
  const label = new Map(Object.entries(known.commits).map(([l, h]) => [h, l]));
  assert.equal(traces.size, 21);
  const got = Object.fromEntries(
    [...traces].map(([id, t]) => [id, { fix: t.fixes[0]?.how ?? null, fixes: t.fixes.map((f) => label.get(f.hash)), introduced: t.introducing[0] ? label.get(t.introducing[0].hash) : null, how: t.introducing[0]?.how, era: t.era, requirement: t.requirements[0] }]),
  );
  const want = Object.fromEntries(Object.entries(known.expected).map(([id, { source: _, ...e }]) => [id, { how: undefined, requirement: undefined, ...e }]));
  for (const id of Object.keys(want)) assert.deepEqual(got[id], want[id], id);
});

test("a person's choice of fix replaces the guess; none is respected", () => {
  const d = readDefects(known.csv).defects.find((x) => x.id === "BUG-107")!;
  assert.deepEqual(traces.get("BUG-107")!.candidates[0].hash, known.commits.fix107);
  assert.equal(reliability(traces.get("BUG-107")!), "较弱");
  const other = traceDefect(d, survey, histories, [], { "BUG-107": { repo: "mall", hash: known.commits.fix110 } });
  assert.deepEqual([other.fixes[0].how, other.introducing[0].hash], ["chosen", known.commits.invoice]);
  const none = traceDefect(d, survey, histories, [], { "BUG-107": null });
  assert.deepEqual([none.fixes.length, none.candidates.length > 0, none.era], [0, true, "无法判断"]);
});

test("evidence: segments with diffs and requirement; numbers masked; no author names", () => {
  const defects = readDefects(known.csv).defects;
  const pack = (id: string) => buildEvidence(defects.find((d) => d.id === id)!, traces.get(id)!, histories, readRequirements(known.requirements));
  const s = pack("BUG-121");
  assert.deepEqual(s.map((x) => x.key), ["D1", "F1", "I1", "R1"]);
  assert.match(s[0].text, /（手机号）/);
  assert.match(s[1].text, /-.*o\.title\(\)[\s\S]*\+.*o\.invoiceTitle\(\)/);
  assert.match(s[3].text, /抬头取开票信息/);
  assert.doesNotMatch(JSON.stringify(s), /某人|example\.invalid|13800138000/);
  // A bulk import shows only the file in question, not everything it brought.
  assert.doesNotMatch(pack("BUG-105").find((x) => x.key === "I1")!.text, /\+public class Legacy/);
});

test("evidence: long text says how much was left out; secrets and numbers are masked, hashes are not", () => {
  assert.equal(cap("1\n2\n3\n4", 2), "1\n2\n（此处省略 2 行）");
  assert.equal(mask("password=hunter22 身份证 11010119900307123X a@b.com"), "password=*** 身份证 （证件号） （邮箱）");
  assert.equal(mask("提交 ab13800138000cd"), "提交 ab13800138000cd");
});

test("diffs: comments and blank lines do not count; added-only places keep their position", () => {
  const diff = ["diff --git a/A.java b/A.java", "--- a/A.java", "+++ b/A.java", "@@ -3,2 +3,2 @@ class A", "-// 旧注释", "-  int a = 1;", "+  int a = 2;", "@@ -9,0 +10 @@", "+  check(a);", "@@ -20 +21 @@", "-  // 说明", "+  // 新说明", "diff --git a/B.java b/B.java", "--- /dev/null", "+++ b/B.java", "@@ -0,0 +1 @@", "+class B {}"].join("\n");
  assert.deepEqual(parseHunks(diff).map((h) => [h.file, h.old, h.after]), [["A.java", [4], null], ["A.java", [], 9]]);
});

test("the function around a line, by indentation; a few lines when there is none", () => {
  const code = ["class A {", "  int f = 1;", "  void one(", "      int a) {", "    if (a > 0) {", "      go();", "    }", "  }", "", "  void two() {", "    stop();", "  }", "}"];
  assert.deepEqual(enclosing(code, 6), [3, 8]);
  assert.deepEqual(enclosing(code, 10), [10, 12]);
  assert.deepEqual(enclosing(code, 2), [1, 7]);
  assert.deepEqual(enclosing(["def pay(o):", "    x = 1", "    return x", "", "y = 2"], 2), [1, 5]);
});

test("era: a year is the line, imports are legacy, a guess from the function's last change is not enough", () => {
  const i = (day: string, more = {}) => ({ repo: "r", hash: day, day, subject: "", how: "changed" as const, lines: 1, files: [], bulk: false, ...more });
  assert.equal(eraOf([i("2025-08-01")], "2026-08-01", 365), "近期变更");
  assert.equal(eraOf([i("2025-07-31")], "2026-08-01", 365), "历史遗留");
  assert.equal(eraOf([i("2026-07-01", { bulk: true })], "2026-08-01", 365), "历史遗留");
  assert.equal(eraOf([i("2026-07-01", { how: "nearby" }), i("2020-01-01", { how: "nearby" })], "2026-08-01", 365), "无法判断");
  assert.equal(eraOf([], "2026-08-01", 365), "无法判断");
});

test("the known repository stays untouched", () => {
  assert.ok(!fs.existsSync(path.join(known.dir, ".laoshi")));
  assert.ok(known.dir.startsWith(fs.realpathSync(os.tmpdir())));
});
