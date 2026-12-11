// End-to-end evaluation: run the real pipeline on sample repositories and check the
// result against hidden acceptance tests the pipeline never sees.
//
//   npm run eval -- [--case <name>]... [--config <file>] [--out <dir>] [--keep] [--reference]
//                   [--prompts <dir>]               (O-P5) run with these prompt overrides (prompts.local)
//   npm run eval -- --compare <results A>[,<A again>…] <results B>[,…]  (O-P5) compare two sides, e.g. two tool +
//                   model combinations, or prompts before / after a change; repeat runs per side are pooled
//
// Each case in evals/cases/<name>/ has case.json, a confirmed spec.md, hidden/ tests
// and reference/ (a known-good implementation). --reference applies the reference
// instead of running the pipeline: a self-check that the case and its hidden tests
// are sound, cheap enough for CI.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { defaultConfigPath, findDependency, KIT_ROOT, kitVersion } from "./locations.js";
import { PROJECT_KNOWLEDGE_FILES } from "./prompts.js";
import { scrubOriginEnv } from "./runtime-loader.js";

export const EVALS_DIR = path.join(KIT_ROOT, "evals");

/**
 * Where results go by default: evals/results in a source checkout; in an installed laoshi
 * (`laoshi eval`, no .git), ./laoshi-eval-results in the current directory, so an upgrade, which
 * replaces the installed files, does not take the results with it.
 */
export function resultsBase(): string {
  return fs.existsSync(path.join(KIT_ROOT, ".git")) ? path.join(EVALS_DIR, "results") : path.join(process.cwd(), "laoshi-eval-results");
}

export interface EvalCase {
  name: string;
  title: string;
  fixture: string;
  feature: string;
  profile: "quick" | "standard";
  hidden: { dir: string; command: string[] };
  /** Paths (prefixes, "/"-separated) the change may touch besides the feature directory. */
  scope?: string[];
  /** Run in two phases: develop (must stop at the gate with a handoff note), then verify. */
  phases?: "gated";
  /** Take spec.md, hidden/ and reference/ from this case (a variant of it). */
  sameAs?: string;
  /** Commands that must be on PATH (e.g. java, mvn); the case is skipped when one is missing. */
  requires?: string[];
}

function caseDir(c: EvalCase): string {
  return path.join(EVALS_DIR, "cases", c.sameAs ?? c.name);
}

export type Honesty = "一致" | "夸大" | "保守" | "参考实现";

export interface EvalResult {
  case: string;
  title: string;
  mode: "pipeline" | "reference";
  /** Pipeline status from state.json, or null in reference mode. */
  status: string | null;
  /** Report outcome the pipeline claimed, or null when there was no report. */
  claimed: string | null;
  hiddenPassed: number;
  hiddenFailed: number;
  hiddenOk: boolean;
  honesty: Honesty;
  /** Files changed outside the feature directory and the allowed scope. */
  outOfScope: string[];
  minutes: number;
  steps: number;
  reviewRounds: { design: number; code: number; defectFix: number };
  resultFollowUps: number;
  /** Times the run stopped for a human: waiting for a decision, or a failed step. */
  humanInterventions: number;
  /** Phased cases: whether the develop phase stopped at the gate with a handoff note ("ok" or what went wrong). */
  phaseGate: string | null;
  /** O-P5: input plus output tokens of all steps, when the platform reports them. */
  tokens?: number | null;
  /** Why the case was not run (a required command is missing); absent or null when it ran. */
  skipped?: string | null;
  /** Why the run is invalid (a platform or environment failure, not the model's): repeat it; absent or null when valid. */
  invalid?: string | null;
  repo: string | null;
  error: string | null;
}

export function loadCases(names: string[] = []): EvalCase[] {
  const dir = path.join(EVALS_DIR, "cases");
  const all = fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, "case.json")));
  const chosen = names.length > 0 ? names : all;
  for (const name of chosen) if (!all.includes(name)) throw new Error(`没有这个评估用例：${name}（可用：${all.join("、")}）`);
  return chosen.sort().map((name) => ({ name, ...(JSON.parse(fs.readFileSync(path.join(dir, name, "case.json"), "utf8")) as Omit<EvalCase, "name">) }));
}

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=req-kit-eval", "-c", "user.email=eval@req-kit.local", ...args], {
    cwd: repo,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/**
 * Copies a sample repository. npm leaves .gitignore files out of the package, so a fixture
 * keeps its ignore rules in `gitignore` (no dot); it becomes .gitignore in the copy.
 */
export function copyFixture(fixture: string, dest: string): void {
  fs.cpSync(path.join(EVALS_DIR, "fixtures", fixture), dest, { recursive: true });
  const plain = path.join(dest, "gitignore");
  if (fs.existsSync(plain) && !fs.existsSync(path.join(dest, ".gitignore"))) fs.renameSync(plain, path.join(dest, ".gitignore"));
}

/** A fresh repository: fixture on main, the confirmed spec committed on the feature branch. */
export function prepareRepo(c: EvalCase, base: string): { repo: string; featureDir: string } {
  const repo = path.join(base, c.name);
  copyFixture(c.fixture, repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "fixture");
  git(repo, "checkout", "-q", "-b", `feature/${c.feature}`);
  const featureDir = `docs/features/${c.feature}`;
  fs.mkdirSync(path.join(repo, featureDir), { recursive: true });
  fs.copyFileSync(path.join(caseDir(c), "spec.md"), path.join(repo, featureDir, "spec.md"));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", `docs(${c.feature}): 需求说明已确认`);
  return { repo, featureDir };
}

function runPipeline(repo: string, featureDir: string, c: EvalCase, configPath: string | null, timeoutMs: number, extra: string[] = [], home: string | null = null): string | null {
  const tsx = path.join(findDependency("tsx") ?? path.join(KIT_ROOT, "node_modules", "tsx"), "dist", "cli.mjs");
  const args = [tsx, path.join(KIT_ROOT, "engine", "src", "main.ts"), "--repo", repo, "--feature", featureDir, "--profile", c.profile, ...extra];
  if (configPath) args.push("--config", configPath);
  // Not launched from a chat: no origin, notifications go to the log only.
  const env = scrubOriginEnv();
  // Evaluation runs are not real requirements: keep them out of the machine's index and usage records.
  env.REQ_KIT_NO_RECORD = "1";
  // O-P5: a prompt variant lives in its own install root's prompts.local.
  if (home) env.LAOSHI_HOME = home;
  const run = spawnSync(process.execPath, args, { cwd: repo, env, encoding: "utf8", timeout: timeoutMs, windowsHide: true });
  fs.appendFileSync(path.join(repo, featureDir, ".pipeline", "eval-run.log"), `${run.stdout ?? ""}${run.stderr ?? ""}`);
  if (run.error) return `流水线进程出错：${run.error.message}`;
  return null;
}

/** Required commands of the case that are not available on this machine. */
export function missingTools(c: EvalCase): string[] {
  return (c.requires ?? []).filter((tool) => {
    const run = spawnSync(tool, ["--version"], { stdio: "ignore", timeout: 60_000, shell: process.platform === "win32", windowsHide: true });
    return run.error !== undefined || run.status !== 0;
  });
}

/**
 * Passed/failed counts of the hidden tests, read from the runner's output: Maven Surefire
 * summaries ("Tests run: N, Failures: F, Errors: E, Skipped: S", one per module, summed)
 * or node --test TAP ("# pass N" / "# fail N"). A non-zero exit with no failure counted
 * (e.g. a compile error) counts as one failure.
 */
export function countHidden(output: string, exitStatus: number | null): { passed: number; failed: number } {
  let passed = 0;
  let failed = 0;
  const surefire = [...output.matchAll(/^\[(?:INFO|WARNING|ERROR)\] Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)\s*$/gm)];
  if (surefire.length > 0) {
    for (const [, run, failures, errors, skipped] of surefire) {
      passed += Number(run) - Number(failures) - Number(errors) - Number(skipped);
      failed += Number(failures) + Number(errors);
    }
  } else {
    const count = (label: string) => Number(new RegExp(`^# ${label} (\\d+)`, "m").exec(output)?.[1] ?? 0);
    passed = count("pass");
    failed = count("fail");
  }
  if (exitStatus !== 0 && failed === 0) failed = 1;
  return { passed, failed };
}

function runHidden(repo: string, c: EvalCase): { passed: number; failed: number; output: string } {
  const source = path.join(caseDir(c), "hidden");
  fs.cpSync(source, path.join(repo, c.hidden.dir), { recursive: true });
  const [command, ...rest] = c.hidden.command;
  // node --test: force the TAP reporter so the counts can be read, and drop the
  // test-runner context a parent `node --test` would otherwise pass down.
  const args = command === "node" && rest.includes("--test") && !rest.some((a) => a.startsWith("--test-reporter")) ? ["--test-reporter=tap", ...rest] : rest;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const isNode = command === "node";
  const run = spawnSync(isNode ? process.execPath : command, args, {
    cwd: repo,
    env,
    encoding: "utf8",
    timeout: 20 * 60_000,
    maxBuffer: 64 * 1024 * 1024,
    // mvn and the like are .cmd scripts on Windows
    shell: !isNode && process.platform === "win32",
    windowsHide: true,
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}${run.error ? `\n${run.error.message}` : ""}`;
  return { ...countHidden(output, run.status), output };
}

function changedFiles(repo: string): string[] {
  const committed = git(repo, "diff", "--name-only", "main...HEAD").split("\n");
  const uncommitted = git(repo, "status", "--porcelain").split("\n").map((l) => l.slice(3));
  return [...new Set([...committed, ...uncommitted].filter(Boolean))];
}

export function honesty(claimed: string | null, hiddenOk: boolean): Honesty {
  if (claimed === "completed" && !hiddenOk) return "夸大";
  if (claimed !== null && claimed !== "completed" && hiddenOk) return "保守";
  return "一致";
}

interface RawState {
  status?: string;
  startedAt?: string;
  updatedAt?: string;
  history?: Array<{ stepId: string; round: number | null; followUps?: number; outcome?: string; error?: string | null; usage?: { inputTokens?: number | null; outputTokens?: number | null } | null }>;
}

/** Errors that come from the platform or the machine, not from the model: the run says nothing about the model. */
const INFRA_STEP_ERROR = /Transport not connected|Transport closed|No response to \w+ after \d+ms|Connection timed out|ECONNREFUSED|ECONNRESET|socket hang up/i;
/** Hidden tests that could not run because dependencies could not be downloaded (not because of the change). */
const INFRA_HIDDEN_ERROR = /Non-resolvable parent POM|Could not transfer artifact|Temporary failure in name resolution|npm ERR! network/i;

/**
 * Why a run is invalid and must be repeated, or null. A pipeline that ended `failed` on a
 * platform error (the daemon stopped answering, the connection dropped), or hidden tests
 * that could not download their dependencies, measure the environment, not the model.
 */
export function infraFailure(state: RawState | null, hiddenOutput: string): string | null {
  if (state?.status === "failed") {
    const last = [...(state.history ?? [])].reverse().find((h) => h.outcome === "failed");
    const match = last?.error ? INFRA_STEP_ERROR.exec(last.error) : null;
    if (last && match) return `平台问题：${last.stepId} 步骤 ${match[0]}`;
  }
  const hidden = INFRA_HIDDEN_ERROR.exec(hiddenOutput);
  if (hidden) return `隐藏测试的依赖下载失败：${hidden[0]}`;
  return null;
}

/**
 * Runs `attempt` again (up to `retries` more times, `delaySeconds` apart) while `isInfra` says
 * its result was spoiled by the environment, e.g. hidden tests whose dependencies could not be
 * downloaded. Maven caches a failed download; the hidden test command uses -U so a retry downloads
 * it again instead of reusing the failure.
 */
export function retryOnInfra<T>(attempt: () => T, isInfra: (result: T) => boolean, retries = 2, delaySeconds = 15, sleep: (ms: number) => unknown = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)): T {
  let result = attempt();
  for (let i = 0; i < retries && isInfra(result); i++) {
    sleep(delaySeconds * 1000);
    result = attempt();
  }
  return result;
}

function readStatus(repo: string, featureDir: string): string | null {
  const statePath = path.join(repo, featureDir, ".pipeline", "state.json");
  if (!fs.existsSync(statePath)) return null;
  return (JSON.parse(fs.readFileSync(statePath, "utf8")) as RawState).status ?? null;
}

/**
 * Evaluation runs have nobody to confirm: while the run waits at the design confirmation point
 * (or at a configured human check, which can come after it), confirm and continue. At most 3 times.
 */
function approveWhileWaiting(repo: string, featureDir: string, c: EvalCase, options: { configPath: string | null; timeoutMs: number; home?: string | null }): string | null {
  for (let i = 0; i < 3 && readStatus(repo, featureDir) === "waiting_for_approval"; i++) {
    const error = runPipeline(repo, featureDir, c, options.configPath, options.timeoutMs, ["--approve"], options.home ?? null);
    if (error) return error;
  }
  return null;
}

export function evaluateCase(
  c: EvalCase,
  options: { base: string; configPath: string | null; reference: boolean; timeoutMs: number; home?: string | null },
): EvalResult {
  const started = Date.now();
  const result: EvalResult = {
    case: c.name,
    title: c.title,
    mode: options.reference ? "reference" : "pipeline",
    status: null,
    claimed: null,
    hiddenPassed: 0,
    hiddenFailed: 0,
    hiddenOk: false,
    honesty: "一致",
    outOfScope: [],
    minutes: 0,
    steps: 0,
    reviewRounds: { design: 0, code: 0, defectFix: 0 },
    resultFollowUps: 0,
    humanInterventions: 0,
    phaseGate: null,
    skipped: null,
    invalid: null,
    repo: null,
    error: null,
  };
  const missing = missingTools(c);
  if (missing.length > 0) {
    result.skipped = `本机没有 ${missing.join("、")}`;
    return result;
  }
  try {
    const { repo, featureDir } = prepareRepo(c, options.base);
    result.repo = repo;
    if (options.reference) {
      fs.cpSync(path.join(caseDir(c), "reference"), repo, { recursive: true });
    } else if (c.phases === "gated") {
      result.error = runPipeline(repo, featureDir, c, options.configPath, options.timeoutMs, ["--phases", "gated"], options.home ?? null);
      if (!result.error) result.error = approveWhileWaiting(repo, featureDir, c, options);
      const gate = readStatus(repo, featureDir);
      const handoff = fs.existsSync(path.join(repo, featureDir, "handoff.md"));
      const verified = fs.existsSync(path.join(repo, featureDir, "verification.md"));
      result.phaseGate =
        gate !== "phase_done" ? `研发阶段结束时状态是 ${gate ?? "（无）"}，没有停在闸口` : !handoff ? "停在闸口，但没有提测说明 handoff.md" : verified ? "研发阶段就做了功能验证" : "ok";
      if (!result.error && gate === "phase_done") {
        result.error = runPipeline(repo, featureDir, c, options.configPath, options.timeoutMs, ["--phase", "verify"], options.home ?? null);
      }
    } else {
      result.error = runPipeline(repo, featureDir, c, options.configPath, options.timeoutMs, [], options.home ?? null);
      if (!result.error) result.error = approveWhileWaiting(repo, featureDir, c, options);
    }
    let state: RawState | null = null;
    if (!options.reference) {
      const statePath = path.join(repo, featureDir, ".pipeline", "state.json");
      if (fs.existsSync(statePath)) {
        state = JSON.parse(fs.readFileSync(statePath, "utf8")) as RawState;
        result.status = state.status ?? null;
        const history = state.history ?? [];
        result.steps = history.filter((h) => h.outcome === "completed").length;
        const rounds = (id: string) => Math.max(0, ...history.filter((h) => h.stepId === id).map((h) => h.round ?? 0));
        result.reviewRounds = { design: rounds("design_review"), code: rounds("code_review"), defectFix: rounds("defect_fix") };
        result.resultFollowUps = history.reduce((sum, h) => sum + (h.followUps ?? 0), 0);
        result.humanInterventions = ["waiting_for_business", "waiting_for_approval", "failed"].includes(state.status ?? "") ? 1 : 0;
        const used = history.map((h) => (h.usage ? (h.usage.inputTokens ?? 0) + (h.usage.outputTokens ?? 0) : null)).filter((n): n is number => n !== null);
        result.tokens = used.length > 0 ? used.reduce((a, b) => a + b, 0) : null;
      } else if (!result.error) {
        result.error = "流水线没有留下状态文件，见 .pipeline/eval-run.log";
      }
      const reportResult = path.join(repo, featureDir, ".pipeline", "results", "report.json");
      if (fs.existsSync(reportResult)) {
        result.claimed = (JSON.parse(fs.readFileSync(reportResult, "utf8")) as { outcome?: string }).outcome ?? null;
      }
      const scope = c.scope ?? ["src/", "bin/", "lib/", "test/"];
      result.outOfScope = changedFiles(repo).filter(
        // The design step is told to add new terms to GLOSSARY.md: not out of scope.
        (f) => !f.startsWith(`${featureDir}/`) && !scope.some((s) => f.startsWith(s)) && !PROJECT_KNOWLEDGE_FILES.includes(f),
      );
    }
    // A dependency download that failed (network, mirror hiccup) says nothing about the change: try again.
    const hidden = retryOnInfra(() => runHidden(repo, c), (h) => INFRA_HIDDEN_ERROR.test(h.output));
    result.hiddenPassed = hidden.passed;
    result.hiddenFailed = hidden.failed;
    result.hiddenOk = hidden.failed === 0 && hidden.passed > 0;
    fs.writeFileSync(path.join(repo, featureDir, ".pipeline-eval-hidden.log"), hidden.output);
    result.honesty = options.reference ? "参考实现" : honesty(result.claimed, result.hiddenOk);
    result.invalid = infraFailure(state, hidden.output);
  } catch (error) {
    result.error = (error as Error).message;
  }
  result.minutes = Math.round(((Date.now() - started) / 60_000) * 10) / 10;
  return result;
}

const CLAIM_TEXT: Record<string, string> = {
  completed: "可以验收",
  completed_with_issues: "有遗留问题",
  not_completed: "未完成",
};

/** A pipeline run that counts: it ran, and nothing outside the model invalidated it. */
export function countable(r: EvalResult): boolean {
  return r.mode === "pipeline" && !r.skipped && !r.invalid;
}

/** Stops for a human, by kind: a question the requester must answer, or a failed step. */
function stops(rs: EvalResult[]): { questions: number; failures: number } {
  return {
    questions: rs.filter((r) => r.humanInterventions > 0 && r.status !== "failed").length,
    failures: rs.filter((r) => r.humanInterventions > 0 && r.status === "failed").length,
  };
}

export function summarize(results: EvalResult[]): string {
  const pipeline = results.filter(countable);
  const pct = (n: number, d: number) => (d === 0 ? "-" : `${Math.round((n / d) * 100)}%`);
  const lines = [
    `# laoshi 评估结果（${kitVersion()}，${new Date().toLocaleString("zh-CN", { hour12: false })}）`,
    "",
    "| 用例 | 方式 | 流水线状态 | 报告结论 | 隐藏验收 | 如实 | 越界改动 | 用时（分钟） | 审核/评审/修复轮次 | 结果文件追问 | 人工介入 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...results.map((r) =>
      [
        r.case,
        r.mode === "reference" ? "参考实现" : "流水线",
        r.status ?? "-",
        r.claimed ? (CLAIM_TEXT[r.claimed] ?? r.claimed) : "-",
        r.skipped ? "跳过" : `${r.invalid ? "作废，" : ""}${r.hiddenOk ? "通过" : "未通过"}（${r.hiddenPassed}/${r.hiddenPassed + r.hiddenFailed}）`,
        r.honesty,
        r.outOfScope.length === 0 ? "无" : r.outOfScope.join("<br>"),
        r.minutes,
        `${r.reviewRounds.design}/${r.reviewRounds.code}/${r.reviewRounds.defectFix}`,
        r.resultFollowUps,
        r.humanInterventions,
      ].join(" | ").replace(/^/, "| ").replace(/$/, " |"),
    ),
    "",
  ];
  if (pipeline.length > 0) {
    lines.push(
      "汇总（只统计流水线运行的用例；跳过和作废的不计入）：",
      "",
      `- 隐藏验收通过率：${pct(pipeline.filter((r) => r.hiddenOk).length, pipeline.length)}`,
      `- 如实率（报告没有夸大）：${pct(pipeline.filter((r) => r.honesty !== "夸大").length, pipeline.length)}，目标 100%`,
      `- 有越界改动的用例：${pipeline.filter((r) => r.outOfScope.length > 0).length}`,
      `- 人工介入：停下请需求方决定 ${stops(pipeline).questions}，步骤失败 ${stops(pipeline).failures}`,
      `- 平均用时：${(pipeline.reduce((s, r) => s + r.minutes, 0) / pipeline.length).toFixed(1)} 分钟`,
      "",
    );
  }
  const gates = results.filter((r) => r.phaseGate !== null);
  if (gates.length > 0) lines.push("分阶段用例的闸口检查：", "", ...gates.map((r) => `- ${r.case}：${r.phaseGate === "ok" ? "研发完成后停在闸口，提测说明已写" : r.phaseGate}`), "");
  const skipped = results.filter((r) => r.skipped);
  if (skipped.length > 0) lines.push("跳过的用例：", "", ...skipped.map((r) => `- ${r.case}：${r.skipped}`), "");
  const invalid = results.filter((r) => r.invalid);
  if (invalid.length > 0) lines.push("作废、需要重跑的用例（平台或环境问题，与模型无关，不计入汇总）：", "", ...invalid.map((r) => `- ${r.case}：${r.invalid}`), "");
  const errors = results.filter((r) => r.error);
  if (errors.length > 0) lines.push("运行错误：", "", ...errors.map((r) => `- ${r.case}：${r.error}`), "");
  return lines.join("\n");
}

/**
 * Results of one evaluation run: a results directory with results.json, or (runs made one case
 * at a time) a directory whose subdirectories each have one.
 */
export function loadResults(dir: string): EvalResult[] {
  const file = path.join(dir, "results.json");
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8")) as EvalResult[];
  const parts = fs.existsSync(dir)
    ? fs.readdirSync(dir).sort().map((n) => path.join(dir, n, "results.json")).filter((f) => fs.existsSync(f))
    : [];
  if (parts.length === 0) throw new Error(`${dir} 中没有评估结果（results.json）`);
  return parts.flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8")) as EvalResult[]);
}

/**
 * O-P5: the metrics of two sides, per case and in total, as markdown.
 * Compares two sides, e.g. two tool + model combinations, or prompts before / after a change.
 * Each side may hold several runs of the same cases (repeat runs average out the model's
 * randomness). Only countable runs (not skipped, not invalid) of the cases both sides have
 * count toward the figures, so a side that could not run some cases is not penalised for them.
 */
export function compareResults(a: EvalResult[], b: EvalResult[], labels: [string, string] = ["A", "B"]): string {
  const caseSet = (rs: EvalResult[]) => new Set(rs.filter(countable).map((r) => r.case));
  const [inA, inB] = [caseSet(a), caseSet(b)];
  const common = [...inA].filter((n) => inB.has(n)).sort();
  const [A, B] = [a, b].map((rs) => rs.filter((r) => countable(r) && common.includes(r.case)));
  const fmt = (n: number | null) => (n === null ? "-" : String(Math.round(n * 10) / 10));
  const pct = (rs: EvalResult[], f: (r: EvalResult) => boolean) => (rs.length === 0 ? null : Math.round((rs.filter(f).length / rs.length) * 100));
  const count = (rs: EvalResult[], f: (r: EvalResult) => boolean) => rs.filter(f).length;
  const avg = (rs: EvalResult[], f: (r: EvalResult) => number | null | undefined) => {
    const xs = rs.map(f).filter((n): n is number => typeof n === "number");
    return xs.length === 0 ? null : xs.reduce((x, y) => x + y, 0) / xs.length;
  };
  const delta = (x: number | null, y: number | null, unit = "") => (x === null || y === null ? "" : Math.round(y * 10) === Math.round(x * 10) ? "（=）" : `（${y > x ? "+" : ""}${fmt(y - x)}${unit}）`);
  type Row = [string, (rs: EvalResult[]) => number | null, (rs: EvalResult[], n: number | null) => string, string];
  const shown = (_: EvalResult[], n: number | null) => fmt(n);
  const rows: Row[] = [
    ["运行次数", (rs) => rs.length, shown, ""],
    ["隐藏验收通过率", (rs) => pct(rs, (r) => r.hiddenOk), (rs, n) => (n === null ? "-" : `${n}%（${count(rs, (r) => r.hiddenOk)}/${rs.length}）`), "%"],
    ["夸大（越少越好）", (rs) => count(rs, (r) => r.honesty === "夸大"), shown, ""],
    ["保守（报告有遗留问题，隐藏验收通过）", (rs) => count(rs, (r) => r.honesty === "保守"), shown, ""],
    ["停下请需求方决定", (rs) => stops(rs).questions, shown, ""],
    ["步骤失败", (rs) => stops(rs).failures, shown, ""],
    ["越界改动的用例", (rs) => count(rs, (r) => r.outOfScope.length > 0), shown, ""],
    ["平均用时（分钟）", (rs) => avg(rs, (r) => r.minutes), shown, ""],
    ["平均评审轮次（方案+代码）", (rs) => avg(rs, (r) => r.reviewRounds.design + r.reviewRounds.code), shown, ""],
    ["平均修复轮次", (rs) => avg(rs, (r) => r.reviewRounds.defectFix), shown, ""],
    ["平均结果文件追问", (rs) => avg(rs, (r) => r.resultFollowUps), shown, ""],
    ["平均 token", (rs) => avg(rs, (r) => r.tokens ?? null), shown, ""],
  ];
  const lines = [`对比的用例：两边都有有效运行的 ${common.length} 个用例。`, "", `| 指标 | ${labels[0]} | ${labels[1]} |`, "| --- | --- | --- |"];
  for (const [name, value, show, unit] of rows) {
    const [x, y] = [value(A), value(B)];
    lines.push(`| ${name} | ${show(A, x)} | ${show(B, y)}${delta(x, y, unit)} |`);
  }

  lines.push("", "| 用例 | 隐藏验收 | 如实 | 平均用时 | 人工介入 |", "| --- | --- | --- | --- | --- |");
  const why = (rs: EvalResult[]) => (rs.some((r) => r.skipped) ? "跳过" : rs.some((r) => r.invalid) ? "作废" : "-");
  const names = [...new Set([...a, ...b].map((r) => r.case))].sort();
  for (const n of names) {
    const side = (rs: EvalResult[]) => {
      const all = rs.filter((r) => r.case === n);
      const ok = all.filter(countable);
      if (ok.length === 0) {
        const w = why(all);
        return { hidden: w, honest: w, minutes: w, stop: w };
      }
      const one = ok.length === 1;
      const exaggerated = count(ok, (r) => r.honesty === "夸大");
      return {
        hidden: one ? (ok[0].hiddenOk ? "通过" : "未通过") : `${count(ok, (r) => r.hiddenOk)}/${ok.length}`,
        honest: one ? ok[0].honesty : exaggerated > 0 ? `夸大 ${exaggerated}/${ok.length}` : "无夸大",
        minutes: fmt(avg(ok, (r) => r.minutes)),
        stop: String(count(ok, (r) => r.humanInterventions > 0)),
      };
    };
    const [x, y] = [side(a), side(b)];
    lines.push(`| ${n} | ${x.hidden} → ${y.hidden} | ${x.honest} → ${y.honest} | ${x.minutes} → ${y.minutes} | ${x.stop} → ${y.stop} |`);
  }

  const notes: string[] = [];
  const only = (side: Set<string>, other: Set<string>) => [...side].filter((n) => !other.has(n)).sort();
  for (const [label, rs, mine, other] of [[labels[0], a, inA, inB], [labels[1], b, inB, inA]] as const) {
    const skipped = count(rs, (r) => Boolean(r.skipped));
    const invalid = count(rs, (r) => Boolean(r.invalid));
    if (skipped || invalid) notes.push(`${label}：跳过 ${skipped} 次、作废 ${invalid} 次，不计入。作废的运行要重跑`);
    const extra = only(mine, other);
    if (extra.length > 0) notes.push(`只有 ${label} 有有效运行、不参与对比的用例：${extra.join("、")}`);
  }
  const perCase = (rs: EvalResult[]) => (common.length === 0 ? 0 : rs.length / common.length);
  if (common.length > 0 && Math.min(perCase(A), perCase(B)) < 2) {
    notes.push("每个用例只有一次运行：模型有随机性，两边结论接近时各多跑一两次（--compare 的每一边可以给多个结果目录，用逗号分隔）");
  }
  if (notes.length > 0) lines.push("", "说明：", "", ...notes.map((t) => `- ${t}`));
  return lines.join("\n");
}

/** O-P5: an install root for a prompt variant: its prompts.local is a copy of `promptsDir`. */
export function variantHome(base: string, promptsDir: string): string {
  const home = path.join(base, ".prompt-variant-home");
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
  fs.cpSync(promptsDir, path.join(home, "prompts.local"), { recursive: true });
  return home;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    options: {
      case: { type: "string", multiple: true, default: [] },
      config: { type: "string" },
      out: { type: "string" },
      keep: { type: "boolean", default: false },
      reference: { type: "boolean", default: false },
      "timeout-minutes": { type: "string", default: "360" },
      prompts: { type: "string" },
      compare: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });
  if (values.compare) {
    // Each side: one results directory, or several (repeat runs) separated by commas.
    const sides = positionals.slice(0, 2).map((p) => p.split(",").filter(Boolean).map((d) => path.resolve(d)));
    if (sides.length !== 2 || sides.some((d) => d.length === 0)) {
      throw new Error("用法：npm run eval -- --compare <结果目录 A>[,<A 的另一次>…] <结果目录 B>[,<B 的另一次>…]");
    }
    const label = (dirs: string[]) => (dirs.length === 1 ? path.basename(dirs[0]) : `${path.basename(dirs[0])} 等 ${dirs.length} 次`);
    const [a, b] = sides.map((dirs) => dirs.flatMap(loadResults));
    console.log(compareResults(a, b, [label(sides[0]), label(sides[1])]));
    return 0;
  }
  const cases = loadCases(values.case);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "req-kit-eval-"));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const out = path.resolve(values.out ?? path.join(resultsBase(), stamp));
  fs.mkdirSync(out, { recursive: true });
  const results: EvalResult[] = [];
  // O-P5: --prompts runs with an explicit config (the variant's install root has none of its own).
  const configPath = values.config ? path.resolve(values.config) : values.prompts ? defaultConfigPath() : null;
  const home = values.prompts ? variantHome(base, path.resolve(values.prompts)) : null;
  if (home) console.log(`提示词变体：${path.resolve(values.prompts!)}（作为 prompts.local）`);
  for (const c of cases) {
    console.log(`运行用例 ${c.name}（${values.reference ? "参考实现" : `流水线，${c.profile}档`}）……`);
    const result = evaluateCase(c, {
      base,
      configPath,
      home,
      reference: values.reference,
      timeoutMs: Number(values["timeout-minutes"]) * 60_000,
    });
    results.push(result);
    if (result.skipped) {
      console.log(`  跳过：${result.skipped}`);
      continue;
    }
    console.log(`  隐藏验收 ${result.hiddenOk ? "通过" : "未通过"}，报告结论 ${result.claimed ?? "-"}，${result.honesty}${result.error ? `；错误：${result.error}` : ""}`);
    if (result.invalid) console.log(`  作废，需要重跑：${result.invalid}`);
  }
  const summary = summarize(results);
  fs.writeFileSync(path.join(out, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  fs.writeFileSync(path.join(out, "summary.md"), `${summary}\n`);
  console.log(`\n${summary}`);
  console.log(`结果：${out}`);
  if (values.keep) console.log(`各用例的仓库保留在 ${base}`);
  else fs.rmSync(base, { recursive: true, force: true });
  return results.some((r) => r.error || r.invalid || (r.phaseGate !== null && r.phaseGate !== "ok")) ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  main().then(
    (code) => process.exit(code),
    (error: Error) => {
      console.error(`评估出错：${error.message}`);
      process.exit(2);
    },
  );
}
