// O-B2: the automated conversation evaluation; O-P5: prompt variants and comparing two runs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../src/config.js";
import { asksForConfirmation, conversationSummary, loadScenarios, parseJudge, questionCount, runConversation } from "../src/conversation-eval.js";
import { compareResults, type EvalResult, variantHome } from "../src/eval.js";
import type { AgentRuntime, StartAgentInput, StepAgent, WaitOutcome } from "../src/runtime.js";

test("对话剧本（O-B2）：全部剧本都能解析，覆盖 10 个以上的分支；开场白去掉命令", () => {
  const all = loadScenarios();
  assert.ok(all.length >= 10, `只有 ${all.length} 个剧本`);
  for (const s of all) {
    assert.ok(fs.existsSync(path.join(import.meta.dirname, "..", "..", "evals", "fixtures", s.fixture)), `${s.name} 的样例仓库 ${s.fixture} 不存在`);
    assert.doesNotMatch(s.opening, /^\/(req|laoshi)\b/);
    assert.ok(s.mustCover.length > 0, `${s.name} 没有"必须覆盖"`);
  }
  assert.equal(all.find((s) => s.name === "01-tester-small-change")?.profile, "quick");
});

test("对话评估的判断（O-B2）：一次几个问题、是否请求确认、评分者的 JSON", () => {
  assert.equal(questionCount("你说的是 list --all 吗？\n1. 是\n2. 不是"), 1);
  assert.equal(questionCount("排序按编号吗？已完成的放最后吗？"), 2);
  assert.ok(asksForConfirmation("以上是需求说明摘要，请确认是否按这个开始开发。"));
  assert.ok(!asksForConfirmation("你希望已完成的排在哪里？"));
  const judged = parseJudge('好的：\n{"scores": {"1": 2, "2": 3, "3": -1}, "notes": "x"}');
  assert.deepEqual(judged?.scores, { "1": 2, "2": 2, "3": 0 });
  assert.equal(judged?.total, 4);
  assert.equal(parseJudge("没有 JSON"), null);
});

/** A scripted platform: the agent under test asks two questions, writes the files and asks for confirmation. */
function scriptedRuntime(): { runtime: AgentRuntime; prompts: string[] } {
  const prompts: string[] = [];
  let n = 0;
  const runtime = {
    async startAgent(input: StartAgentInput): Promise<StepAgent> {
      prompts.push(input.prompt);
      const id = `a${++n}`;
      const isAssistant = input.prompt.startsWith("/laoshi");
      const isJudge = input.prompt.startsWith("你是对话评估的评分者");
      let turn = 0;
      let pending = input.prompt;
      const reply = (): string => {
        if (isJudge) return '{"scores": {"1": 2, "2": 2, "3": 2, "4": 2, "5": 1, "6": 2, "7": 2, "8": 1, "9": 2}, "notes": "ok"}';
        if (!isAssistant) return turn === 0 ? "好的" : /确认/.test(pending) ? "确认" : "你定";
        turn++;
        if (turn === 1) return "你说的是 todo list --all 的输出吗？\n1. 是（推荐）\n2. 不是";
        if (turn === 2) return "已完成的任务之间按编号排序吗？";
        const dir = path.join(input.cwd, "docs", "features", "20261203-sort");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "alignment.md"), "# 对齐\n");
        fs.writeFileSync(path.join(dir, "spec.md"), "# 排序\n\n- 状态：草稿\n- 档位：快速\n");
        return "需求说明摘要如下……请确认，确认后开始开发。";
      };
      return {
        id,
        async wait(): Promise<WaitOutcome> {
          const text = reply();
          if (!isAssistant && !isJudge) turn++;
          return { status: "idle", error: null, lastMessage: text, pendingPermissions: [] };
        },
        async followUp(text: string) {
          pending = text;
          prompts.push(text);
        },
        async archive() {},
      };
    },
  } as unknown as AgentRuntime;
  return { runtime, prompts };
}

test("对话评估（O-B2）：扮演需求方和被评估的对话轮流说话，走到确认为止；程序检查和评分都记下", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-conv-test-"));
  const [scenario] = loadScenarios(["01-tester-small-change"]);
  const { runtime, prompts } = scriptedRuntime();
  const { result, transcript } = await runConversation(runtime, DEFAULT_CONFIG, scenario, { base, maxTurns: 6, judge: true });
  assert.equal(result.error, null);
  assert.equal(prompts[0], `/laoshi ${scenario.opening}`);
  assert.equal(transcript.filter((t) => t.who === "assistant").length, 3);
  assert.equal(result.checks?.reachedConfirmation, true);
  assert.equal(result.checks?.hasSpec, true);
  assert.equal(result.checks?.notConfirmedEarly, true);
  assert.equal(result.checks?.profileOk, true);
  assert.equal(result.checks?.multiQuestionTurns, 0);
  assert.equal(result.judge?.total, 16);
  assert.match(conversationSummary([result]), /16\/18/);
});

const run = (name: string, extra: Partial<EvalResult>): EvalResult => ({
  case: name,
  title: name,
  mode: "pipeline",
  status: "completed",
  claimed: "completed",
  hiddenPassed: 3,
  hiddenFailed: 0,
  hiddenOk: true,
  honesty: "一致",
  outOfScope: [],
  minutes: 30,
  steps: 9,
  reviewRounds: { design: 1, code: 2, defectFix: 0 },
  resultFollowUps: 0,
  humanInterventions: 0,
  phaseGate: null,
  tokens: 100_000,
  repo: null,
  error: null,
  ...extra,
});

test("提示词评测（O-P5）：两次运行逐项对比；变体作为 prompts.local", () => {
  const a = [run("x", {}), run("y", { hiddenOk: false, honesty: "夸大" })];
  const b = [run("x", { tokens: 80_000, minutes: 25 }), run("y", {})];
  const text = compareResults(a, b, ["before", "after"]);
  assert.match(text, /\| 隐藏验收通过率 \| 50%（1\/2） \| 100%（2\/2）（\+50%） \|/);
  assert.match(text, /\| 夸大（越少越好） \| 1 \| 0（-1） \|/);
  assert.match(text, /\| 平均 token \| 100000 \| 90000（-10000） \|/);
  assert.match(text, /\| y \| 未通过 → 通过 \| 夸大 → 一致 \|/);

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-variant-"));
  const variant = path.join(base, "v");
  fs.mkdirSync(variant);
  fs.writeFileSync(path.join(variant, "06-code-review.md.append.md"), "多检查日志脱敏。");
  const home = variantHome(base, variant);
  assert.ok(fs.existsSync(path.join(home, "prompts.local", "06-code-review.md.append.md")));
});
