// laoshi survey: where the defects of an existing business system came from (系统盘点,
// docs/design/system-survey.md). Runs on the machine that has the repository; nothing is sent.
//
//   laoshi survey check   [--repo <dir>…]                    how far the codebase fits the method (fit.md)
//   laoshi survey import  <缺陷.csv> [--requirements <csv|dir>] [--column "标题=概要"…] [--limit 50]
//                         [--env <取值> | --all-env] [--yes]  read the defect table
//   laoshi survey trace   [--ignore <提交号>…]                 find the commits behind each defect (evidence/)
//
// Data: <install root>/survey/<codebase>/ (store.ts).

import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { loadConfig, resolveRelatedRepo } from "../config.js";
import { defaultConfigPath, kitHome } from "../locations.js";
import { checkMachine, checkRepo, fitMarkdown, fitText } from "./fit.js";
import { type Field, FIELD_NAMES, readDefects, readRequirements } from "./import.js";
import { type Defect, files, LEGACY_DAYS, openRepos, readJson, readSurvey, type Requirement, type Survey, surveyDir, type SurveyRepo, writeFile, writeJson } from "./store.js";
import { loadHistories, type Trace } from "./trace.js";
import { traceAll } from "./work.js";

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

function check(repos: SurveyRepo[]): number {
  const day = today();
  const sections = [{ title: "本机", items: checkMachine(kitHome()) }, ...repos.map((r) => ({ title: `仓库 ${r.name}（${r.root}）`, items: checkRepo(r, day) }))];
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
  const traces = traceAll(dir, defects, histories);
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

const USAGE = `用法（在业务系统的仓库中运行，数据只留在本机）：
  laoshi survey check                      检查这个系统是否适合盘点
  laoshi survey import <缺陷.csv> [--requirements <需求.csv 或目录>] [--column "标题=概要"] [--limit 50] [--env <取值> | --all-env] [--yes]
                                           导入缺陷表格
  laoshi survey trace [--ignore <提交号>]   追溯修复和引入的提交，生成证据包；--ignore 跳过批量格式化的提交`;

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
  switch (command) {
    case "check":
      return check(repos);
    case "import":
      return importTable(repos, args[0], { requirements: values.requirements, column: values.column, limit: values.limit, env: values.env, allEnv: values["all-env"], yes: values.yes });
    case "trace":
      return trace(repos[0].root, values.ignore ?? []);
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
