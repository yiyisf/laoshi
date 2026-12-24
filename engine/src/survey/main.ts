// laoshi survey: where the defects of an existing business system came from (系统盘点,
// docs/design/system-survey.md). Runs on the machine that has the repository; nothing is sent.
//
//   laoshi survey check   [--repo <dir>…] [--model]          how far the codebase fits the method (fit.md)
//   laoshi survey import  <缺陷.csv> [--requirements <csv|dir>] [--column "标题=概要"…] [--limit 50]
//                         [--env <取值> | --all-env] [--yes]  read the defect table
//   laoshi survey trace   [--ignore <提交号>…]                 find the commits behind each defect (evidence/)
//   laoshi survey label   [--rest] [--host <地址>] [--no-open]  answer the six questions on a local page: a blind
//                         batch of 20 first (--size), the other defects with --rest
//                         --model: a model answers the same defects, then both are compared (compare.ts);
//                         --new-batch: another blind batch of defects nobody has seen
//   laoshi survey confirm [--host <地址>] [--no-open]           go through a model's doubtful answers
//   laoshi survey report  [--to-repo] [--yes]                  defects.tsv, report.md, summary-share.md
//   laoshi survey clean   [--yes]                              delete everything kept for this codebase
//
// Data: <install root>/survey/<codebase>/ (store.ts).

import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { loadConfig, resolveRelatedRepo } from "../config.js";
import { defaultConfigPath, kitHome } from "../locations.js";
import { openBrowser } from "../review.js";
import { checkMachine, checkRepo, type FitItem, fitMarkdown, fitText } from "./fit.js";
import { compareTrial, comparisonText } from "./compare.js";
import { confirmQueue, drawTrial, evidenceHash, latestHuman, modelResult, type QueueItem, readLabels } from "./labels.js";
import { askDefect, labelPrompt, labelWithModel, openModel, SAMPLE } from "./model.js";
import { servePage } from "./page.js";
import { defectsTable, reportMarkdown, rowsOf, shareMarkdown } from "./report.js";
import { classify } from "./questions.js";
import { type Field, FIELD_NAMES, readDefects, readRequirements } from "./import.js";
import { type Defect, files, LEGACY_DAYS, openRepos, readJson, readSurvey, type Requirement, type Survey, surveyDir, type SurveyRepo, writeFile, writeJson } from "./store.js";
import { loadHistories, type RepoHistory, type Trace } from "./trace.js";
import { readDefectList, readEvidence, readTraces, traceAll } from "./work.js";

const say = (text = "") => console.log(text);
const next = (text: string) => say(`\n下一步：${text}`);

/** Today on this machine, YYYY-MM-DD. */
function today(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** The repositories named with --repo; without it, the current one and the project's relatedRepos. */
function reposOf(given: string[] | undefined): SurveyRepo[] {
  if (given?.length) return openRepos(given.map((d) => path.resolve(d)));
  const [main] = openRepos([process.cwd()]);
  let related: string[] = [];
  try {
    related = loadConfig(defaultConfigPath(), main.root).config.relatedRepos.map((r) => resolveRelatedRepo(r, main.root)).filter((d) => fs.existsSync(d));
  } catch {
    // No usable configuration: the survey does not need one.
  }
  return openRepos([main.root, ...related]);
}

async function confirm(question: string, yes: boolean): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) {
    say(`\n${question}确认后加上 --yes 重新运行。`);
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^(y|yes|是|对)$/i.test((await rl.question(`\n${question}（y/N）`)).trim());
  } finally {
    rl.close();
  }
}

/** Puts one made-up defect to the model, to see whether the platform and the model can do this. */
async function checkModel(root: string): Promise<FitItem> {
  const instead = "用人工方式：laoshi survey label，不需要模型也能走完全程";
  try {
    const session = await openModel(root);
    try {
      const started = Date.now();
      const replies = Object.values(await askDefect(session.runtime, session.profile, labelPrompt(), "SAMPLE", SAMPLE, 1));
      const held = replies.filter((r) => !r.void).length;
      return { name: "模型", fit: held === replies.length ? "ok" : "differs", basis: `${session.model}：虚构缺陷的 ${replies.length} 个问题中，${held} 个按要求回答并引用了原文，用时 ${Math.round((Date.now() - started) / 1000)} 秒`, ...(held === replies.length ? {} : { instead }) };
    } finally {
      await session.runtime.close().catch(() => undefined);
    }
  } catch (error) {
    return { name: "模型", fit: "differs", basis: `不能使用：${(error as Error).message}`, instead };
  }
}

async function check(repos: SurveyRepo[], model: boolean): Promise<number> {
  const day = today();
  if (model) say("正在用一条虚构缺陷试问模型……");
  const machine = [...checkMachine(kitHome()), ...(model ? [await checkModel(repos[0].root)] : [])];
  const sections = [{ title: "本机", items: machine }, ...repos.map((r) => ({ title: `仓库 ${r.name}（${r.root}）`, items: checkRepo(r, day) }))];
  say(fitText(sections));
  const stop = sections.some((s) => s.items.some((i) => i.fit === "stop"));
  // Without a writable install root there is nowhere to put fit.md.
  if (!sections[0].items.some((i) => i.fit === "stop")) {
    const file = files(surveyDir(repos[0].root)).fit;
    writeFile(file, fitMarkdown(sections, day));
    say(`\n已写入 ${file}`);
  }
  if (stop) {
    say("\n有必须先处理的项（✗），处理后再运行一次。");
    return 1;
  }
  if (!model) say("想用模型的话，可以用 laoshi survey check --model 先试一条虚构缺陷。");
  next("把缺陷导出成 CSV（至少有标题、描述、发现时间三列），运行 laoshi survey import <缺陷.csv> [--requirements <需求.csv 或目录>]");
  return 0;
}

/** Requirements the laoshi flow already keeps in the repositories. */
function ownSpecs(repos: SurveyRepo[]): Requirement[] {
  return repos.flatMap((r) => {
    const dir = path.join(r.root, "docs", "features");
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((d) => fs.existsSync(path.join(dir, d, "spec.md")))
      .map((d) => {
        const text = fs.readFileSync(path.join(dir, d, "spec.md"), "utf8");
        return { id: d, title: /^#\s+(.+)$/m.exec(text)?.[1].trim() ?? d, text };
      });
  });
}

interface ImportFlags {
  requirements?: string;
  column?: string[];
  limit?: string;
  env?: string;
  allEnv: boolean;
  yes: boolean;
}

async function importTable(repos: SurveyRepo[], file: string | undefined, flags: ImportFlags): Promise<number> {
  if (!file) throw new Error("请写上缺陷表格：laoshi survey import <缺陷.csv>");
  if (!fs.existsSync(file)) throw new Error(`没有这个文件：${file}`);
  const limit = flags.limit === undefined ? 50 : Number(flags.limit);
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit 必须是正整数");
  const table = readDefects(file, { columns: flags.column, limit, env: flags.env, allEnv: flags.allEnv });

  say(`${path.basename(file)}：${table.encoding} 编码，${table.rows} 行。`);
  say("列的对应：");
  for (const f of Object.keys(FIELD_NAMES) as Field[]) {
    const i = table.columns[f];
    say(`  ${FIELD_NAMES[f]} ← ${i === undefined ? "（没有）" : table.header[i]}`);
  }
  say("\n前 3 条：");
  for (const d of table.defects.slice(0, 3)) {
    say(`  ${d.id}  ${d.found}  ${d.title}${d.module ? `（${d.module}）` : ""}`);
    say(`      ${d.description.replace(/\s+/g, " ").slice(0, 80) || "（描述为空）"}`);
  }
  const from = table.defects.at(-1)!.found;
  const to = table.defects[0].found;
  say(`\n范围：${table.scope}，共 ${table.eligible} 条；取最近的 ${table.defects.length} 条（${from} 至 ${to}）。`);
  for (const p of table.problems) say(`注意：${p}。`);

  const given = flags.requirements ? readRequirements(flags.requirements) : [];
  const own = ownSpecs(repos);
  const requirements = [...new Map([...own, ...given].map((r) => [r.id, r])).values()];
  if (requirements.length > 0) say(`需求：${requirements.length} 份${own.length > 0 ? `（其中 ${own.length} 份来自仓库的 docs/features/）` : ""}。`);
  else say("没有需求原文：“需求是否写明”两题会记为无法判断。有的话用 --requirements 带上。");

  const dir = surveyDir(repos[0].root);
  const f = files(dir);
  const before = readJson<Survey>(f.survey);
  if (before?.sample) say(`\n这个代码库已导入过 ${before.sample.selected} 条，将替换为这一批；已有的回答按编号保留。`);
  if (!(await confirm("列的对应和范围都正确吗？", flags.yes))) {
    say("没有导入。");
    return 1;
  }
  writeJson(f.defects, table.defects);
  writeJson(f.requirements, requirements);
  // Traces belong to the defects they were made from.
  fs.rmSync(f.traces, { force: true });
  fs.rmSync(f.evidence, { recursive: true, force: true });
  const survey: Survey = {
    schema: 1,
    repos,
    sample: { file: path.basename(file), rows: table.rows, eligible: table.eligible, selected: table.defects.length, from, to, scope: table.scope },
    legacyDays: before?.legacyDays ?? LEGACY_DAYS,
    ignoreCommits: before?.ignoreCommits ?? [],
    ...(before?.trials ? { trials: before.trials } : {}),
  };
  writeJson(f.survey, survey);
  say(`已导入 ${table.defects.length} 条到 ${dir}`);
  next("laoshi survey trace");
  return 0;
}

function trace(root: string, ignore: string[]): number {
  const dir = surveyDir(root);
  const f = files(dir);
  const survey = readSurvey(dir);
  if (ignore.length > 0) {
    survey.ignoreCommits = [...new Set([...survey.ignoreCommits, ...ignore])];
    writeJson(f.survey, survey);
  }
  const defects = readJson<Defect[]>(f.defects) ?? [];
  say(`读取提交历史……`);
  const histories = loadHistories(survey);
  for (const c of survey.ignoreCommits) if (!histories.some((h) => h.history.some((x) => x.hash.startsWith(c)))) say(`注意：--ignore ${c} 在仓库中找不到，已忽略。`);
  const traces = traceAll(dir, defects, histories, (n) => say(`  已追溯 ${n}/${defects.length}`));
  const n = (test: (t: Trace) => boolean) => traces.filter(test).length;
  const total = traces.length;
  const sure = (t: Trace) => t.fixes.length > 0 && t.fixes.every((x) => x.how !== "guess");
  say(`\n共 ${total} 条缺陷：`);
  say(`  修复提交：确定 ${n(sure)}/${total}，推测 ${n((t) => t.fixes.length > 0 && !sure(t))}/${total}，没有找到 ${n((t) => t.fixes.length === 0)}/${total}`);
  say(`  引入提交：可能由改动过的行追到 ${n((t) => t.introducing[0]?.how === "changed")}/${total}，修复只新增代码、把握较小 ${n((t) => t.introducing[0]?.how === "nearby")}/${total}，没有 ${n((t) => t.introducing.length === 0)}/${total}`);
  say(`  需求原文：有 ${n((t) => t.requirements.length > 0)}/${total}`);
  say(`  引入时期初判：近期变更 ${n((t) => t.era === "近期变更")}，历史遗留 ${n((t) => t.era === "历史遗留")}，无法判断 ${n((t) => t.era === "无法判断")}`);
  say(`证据包：${f.evidence}`);
  next("laoshi survey label");
  return 0;
}

interface PageFlags {
  host?: string;
  open: boolean;
}

async function openPage(dir: string, mode: "label" | "confirm", items: QueueItem[], flags: PageFlags): Promise<void> {
  const host = flags.host ?? "127.0.0.1";
  if (flags.host) say("注意：--host 让其他电脑也能打开这个页面，页面里有缺陷原文和代码。链接带随机口令，不要转发给无关的人。");
  let histories: RepoHistory[] | undefined;
  await servePage({ dir, mode, items, histories: () => (histories ??= loadHistories(readSurvey(dir))) }, host, (url) => {
    say(`页面：${url}`);
    say("在页面上点“结束并关闭”，或在这里按 Ctrl+C 结束。每条保存后立即写入，随时可以中断。");
    if (flags.open) openBrowser(url);
  });
}

/** The current trial batch; draws the first one. */
function trialBatch(dir: string, size: number, fresh = false): string[] {
  const survey = readSurvey(dir);
  const traces = readTraces(dir);
  const ids = new Set(traces.map((t) => t.id));
  // A new import may have dropped some of them.
  const current = survey.trials?.at(-1)?.filter((id) => ids.has(id)) ?? [];
  if (current.length > 0 && !fresh) return current;
  const labels = readLabels(dir);
  // Only defects nobody has seen: neither an earlier batch nor a person's or model's answers.
  const seen = new Set([...(survey.trials ?? []).flat(), ...labels.map((l) => l.id)]);
  const pool = fresh ? traces.filter((t) => !seen.has(t.id)) : traces;
  if (pool.length === 0) throw new Error("没有没看过的缺陷了。可以用 laoshi survey import --limit 导入更多，再重新追溯");
  const batch = drawTrial(pool, size, `trial-${(survey.trials?.length ?? 0) + 1}`);
  writeJson(files(dir).survey, { ...survey, trials: [...(survey.trials ?? []), batch] });
  return batch;
}

/** The evidence is in the prompt, and platforms keep their conversations; this cannot delete those. */
const PLATFORM_COPY = "注意：证据（缺陷原文和代码片段）会发给配置的模型，对话记录由平台保存，laoshi survey clean 删不到，需要时在平台中删除。";

const evidenceOf = (dir: string) => (id: string) => evidenceHash(readEvidence(dir, id));

/** What a new trial is compared on, and what the person is told about it. */
function showComparison(dir: string, batch: string[]): ReturnType<typeof compareTrial> | null {
  const c = compareTrial(readLabels(dir), batch, evidenceOf(dir), labelPrompt().version);
  if (c.n === 0) return null;
  say(`\n${comparisonText(c)}`);
  return c;
}

async function labelModel(dir: string, rest: boolean, size: number, fresh: boolean, yes: boolean): Promise<number> {
  const traces = readTraces(dir);
  const batch = trialBatch(dir, size, fresh);
  const prompt = labelPrompt().version;
  const labels = readLabels(dir);
  if (rest) {
    const c = compareTrial(labels, batch, evidenceOf(dir), prompt);
    if (c.advice !== "continue") {
      say(c.n === 0 ? "模型还没有和你的盲标比较过。" : comparisonText(c));
      if (!(await confirm("按上面的建议，现在不宜让模型回答其余缺陷。仍要继续吗？", yes))) return 1;
    }
  } else if (labels.some((l) => l.who === "model" && batch.includes(l.id) && l.prompt !== prompt)) {
    say("注意：问法改过了，而这一批缺陷模型已经答过。用同一批再试会高估效果，建议加上 --new-batch。");
  }
  // A person's answers stand; the model is not asked about those again.
  const ids = rest ? traces.map((t) => t.id).filter((id) => !batch.includes(id) && !latestHuman(labels, id)) : batch;
  if (ids.length === 0) {
    say("没有需要模型回答的缺陷。");
    next("laoshi survey confirm");
    return 0;
  }
  const session = await openModel(readSurvey(dir).repos[0].root);
  let result;
  try {
    say(`模型：${session.model}。${ids.length} 条，每条两遍，逐条保存，中断后重新运行会接着做。`);
    say(PLATFORM_COPY);
    result = await labelWithModel(dir, session, ids, (id) => readEvidence(dir, id), say);
  } finally {
    await session.runtime.close().catch(() => undefined);
  }
  if (result.gaveUp) say("\n连续 3 次失败，已停下。这通常是平台或网络的问题，不是模型答不出来；处理后重新运行会接着做。");
  else if (result.failed.length > 0) say(`\n有 ${result.failed.length} 遍作废，重新运行这个命令会只补这些。`);
  if (!rest) {
    const after = readLabels(dir);
    const c = showComparison(dir, batch);
    if (!c) say("\n你还没有盲标这一批，标完后运行 laoshi survey compare 看比较。");
    const seconds = after.flatMap((l) => (l.who === "model" && l.prompt === prompt ? [l.seconds] : []));
    const others = traces.length - batch.length;
    if (seconds.length > 0 && others > 0) say(`按这次的速度，其余 ${others} 条大约需要 ${Math.max(1, Math.round((seconds.reduce((a, b) => a + b, 0) / seconds.length) * others * 2 / 60))} 分钟。`);
    next(c ? "laoshi survey confirm（先看你和模型答得不同的）" : "laoshi survey label");
  } else next("laoshi survey confirm");
  return result.failed.length > 0 ? 1 : 0;
}

async function label(dir: string, rest: boolean, size: number, fresh: boolean, flags: PageFlags): Promise<number> {
  const traces = readTraces(dir);
  const batch = trialBatch(dir, size, fresh);
  const answered = (id: string) => latestHuman(readLabels(dir), id) !== undefined;
  // "blind" holds for the rest too: once a model has answered them, they belong to confirm.
  const ids = rest ? traces.map((t) => t.id).filter((id) => !batch.includes(id)) : batch;
  if (ids.length === 0) {
    say("没有其余的缺陷了。");
    next("laoshi survey report");
    return 0;
  }
  say(rest ? `其余 ${ids.length} 条。` : `先独立回答 ${ids.length} 条（按追溯把握分层，随机抽取）。这时看不到模型的答案，这样才能检验模型。`);
  await openPage(dir, "label", ids.map((id) => ({ id, why: "" })), flags);
  const left = ids.filter((id) => !answered(id)).length;
  say(`\n已回答 ${ids.length - left}/${ids.length} 条。`);
  if (left > 0) next(`laoshi survey label${rest ? " --rest" : ""}（继续，已保存的不用重做）`);
  else if (rest || ids.length === traces.length) next("laoshi survey report");
  else {
    showComparison(dir, batch);
    next("laoshi survey label --rest（继续自己回答其余缺陷），或 laoshi survey label --model（让模型回答同一批，看它是否可用）");
  }
  return 0;
}

async function confirmModel(dir: string, flags: PageFlags): Promise<number> {
  const queue = confirmQueue(readLabels(dir), readTraces(dir), evidenceOf(dir));
  if (queue.length === 0) {
    say("没有需要确认的模型答案。");
    next("laoshi survey report");
    return 0;
  }
  say(`需要看 ${queue.length} 条：${[...new Set(queue.map((q) => q.why))].map((w) => `${w} ${queue.filter((q) => q.why === w).length} 条`).join("，")}。`);
  await openPage(dir, "confirm", queue, flags);
  const labels = readLabels(dir);
  const sampled = queue.filter((q) => q.why === "随机抽查").flatMap((q) => {
    const h = latestHuman(labels, q.id, "confirm");
    const t = readTraces(dir).find((x) => x.id === q.id)!;
    const m = modelResult(labels, q.id, evidenceOf(dir)(q.id));
    return h && m ? [classify(h.answers, h.era).source !== classify(m.answers, t.era).source] : [];
  });
  if (sampled.length > 0) {
    const wrong = sampled.filter(Boolean).length;
    say(`\n随机抽查 ${sampled.length} 条，来源被你改掉的有 ${wrong} 条。`);
    if (wrong / sampled.length >= 0.2) say("错得较多，没有看过的那部分不能直接相信。建议用 laoshi survey label --rest 把其余的也看一遍。");
  }
  next("laoshi survey report");
  return 0;
}

async function report(dir: string, toRepo: boolean, yes: boolean): Promise<number> {
  const f = files(dir);
  const survey = readSurvey(dir);
  const labels = readLabels(dir);
  const evidence = (id: string) => readEvidence(dir, id);
  const rows = rowsOf(readDefectList(dir), readTraces(dir), labels, evidence);
  const done = rows.filter((r) => r.outcome).length;
  if (done === 0) throw new Error("还没有任何回答，请先运行：laoshi survey label");
  const table = defectsTable(rows);
  writeFile(f.table, table);
  writeFile(f.report, reportMarkdown(survey, rows, labels, evidence, today()));
  writeFile(f.share, shareMarkdown(rows, labels, evidence));
  say(`已汇总 ${done}/${rows.length} 条：`);
  say(`  ${f.report}（完整汇总，只留在本机）`);
  say(`  ${f.table}（每条缺陷的结论）`);
  say(`  ${f.share}（只有数字）`);
  if (done < rows.length) say(`还有 ${rows.length - done} 条没有结论，完成后重新运行这个命令。`);
  if (!toRepo) return 0;
  const target = path.join(survey.repos[0].root, ".laoshi", "system", "defects.tsv");
  say(`\n将写入 ${target}，内容如下：\n\n${table}`);
  if (!(await confirm("写入业务仓库吗？不会自动提交。", yes))) return 1;
  writeFile(target, table);
  say("已写入，请检查后自行提交。");
  return 0;
}

function sizeOf(file: string): { files: number; bytes: number } {
  const stat = fs.statSync(file);
  if (!stat.isDirectory()) return { files: 1, bytes: stat.size };
  return fs.readdirSync(file).map((f) => sizeOf(path.join(file, f))).reduce((a, b) => ({ files: a.files + b.files, bytes: a.bytes + b.bytes }), { files: 0, bytes: 0 });
}

async function clean(dir: string, yes: boolean): Promise<number> {
  if (!fs.existsSync(dir)) {
    say("这个代码库没有盘点数据。");
    return 0;
  }
  say(`将删除 ${dir} 中的全部内容：`);
  for (const f of fs.readdirSync(dir).sort()) {
    const s = sizeOf(path.join(dir, f));
    say(`  ${f}${s.files > 1 ? `（${s.files} 个文件）` : ""}  ${Math.max(1, Math.round(s.bytes / 1024))} KB`);
  }
  const answers = readLabels(dir).filter((l) => l.who === "human").length;
  if (answers > 0) say(`其中有 ${answers} 次人工回答，删除后不能恢复。`);
  if (readLabels(dir).some((l) => l.who === "model")) say(PLATFORM_COPY);
  if (!(await confirm("确定删除吗？", yes))) return 1;
  fs.rmSync(dir, { recursive: true });
  say("已删除。");
  return 0;
}

const USAGE = `用法（在业务系统的仓库中运行，数据只留在本机）：
  laoshi survey check [--model]            检查这个系统是否适合盘点；--model 同时用一条虚构缺陷试问模型
  laoshi survey import <缺陷.csv> [--requirements <需求.csv 或目录>] [--column "标题=概要"] [--limit 50] [--env <取值> | --all-env] [--yes]
                                           导入缺陷表格
  laoshi survey trace [--ignore <提交号>]   追溯修复和引入的提交，生成证据包；--ignore 跳过批量格式化的提交
  laoshi survey label [--rest]             在本机页面上回答每条缺陷的六个问题：先答抽出的 20 条，--rest 答其余的
  laoshi survey label --model [--rest]     （可选）让模型回答同一批，和你的回答比较；合适再用 --rest 回答其余的
                                           --new-batch 换一批没看过的缺陷；问法可以在安装根的 prompts.local/survey/label.md 中修改
  laoshi survey compare                    再看一次模型和你的盲标的比较
  laoshi survey confirm                    确认模型的回答中需要人看的
  laoshi survey report [--to-repo]         生成汇总；--to-repo 把结论表写进业务仓库（先显示内容并确认）
  laoshi survey clean                      删除这个代码库的全部盘点数据

共用选项：
  --repo <目录>                            不在当前目录时指明仓库；前后端分仓时可以写多个（check、import）
  --no-open / --host <地址>                不自动打开浏览器 / 让其他电脑也能打开页面（label、confirm）`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      repo: { type: "string", multiple: true },
      requirements: { type: "string" },
      column: { type: "string", multiple: true },
      limit: { type: "string" },
      env: { type: "string" },
      "all-env": { type: "boolean", default: false },
      ignore: { type: "string", multiple: true },
      rest: { type: "boolean", default: false },
      model: { type: "boolean", default: false },
      "new-batch": { type: "boolean", default: false },
      size: { type: "string", default: "20" },
      host: { type: "string" },
      "no-open": { type: "boolean", default: false },
      "to-repo": { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, ...args] = positionals;
  if (!command || values.help) {
    say(USAGE);
    return values.help ? 0 : 1;
  }
  const repos = reposOf(values.repo);
  const dir = surveyDir(repos[0].root);
  const page: PageFlags = { host: values.host, open: !values["no-open"] };
  switch (command) {
    case "check":
      return check(repos, values.model);
    case "import":
      return importTable(repos, args[0], { requirements: values.requirements, column: values.column, limit: values.limit, env: values.env, allEnv: values["all-env"], yes: values.yes });
    case "trace":
      return trace(repos[0].root, values.ignore ?? []);
    case "label": {
      const size = Number(values.size);
      if (!Number.isInteger(size) || size < 1) throw new Error("--size 必须是正整数");
      return values.model ? labelModel(dir, values.rest, size, values["new-batch"], values.yes) : label(dir, values.rest, size, values["new-batch"], page);
    }
    case "compare": {
      const batch = readSurvey(dir).trials?.at(-1) ?? [];
      if (!showComparison(dir, batch)) throw new Error("还不能比较：需要你盲标（laoshi survey label）和模型回答（laoshi survey label --model）同一批缺陷");
      return 0;
    }
    case "confirm":
      return confirmModel(dir, page);
    case "report":
      return report(dir, values["to-repo"], values.yes);
    case "clean":
      return clean(dir, values.yes);
    default:
      console.error(`没有 survey ${command} 这个命令。\n${USAGE}`);
      return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: Error) => {
      console.error(error.message);
      process.exitCode = 1;
    },
  );
}
