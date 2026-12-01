// `laoshi governance` (0.4 G4/G5, docs/design/governance.md §4):
//
//   laoshi governance [--since 30d|2026-10-01|all] [--month 2026-10]
//                     [--by user|codebase|requirement] [--user <name>] [--project <name>] [--category deviation|security|policy]
//                     [--json] [--csv] [--report [--out <dir>]]
//                     [--export [<file>]] [--merge <file...>] [--config <path>]

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type AuditCategory, auditEventsFile, dedupeAuditEvents, readAuditEvents } from "./audit.js";
import { DEFAULT_CONFIG, loadConfig, type PolicySettings } from "./config.js";
import { describeGovernance, governanceEventsCsv, summarizeGovernance } from "./governance-report.js";
import { defaultConfigPath } from "./locations.js";
import { scanOutcomes } from "./outcomes.js";
import { readEvents, readRuns, runsFile } from "./records.js";
import { dedupe, dedupeEvents, inPeriod, parsePeriod } from "./stats.js";

export type GovernanceBy = "user" | "codebase" | "requirement";

export interface GovernanceArgs {
  since: string | null;
  month: string | null;
  by: GovernanceBy;
  user: string | null;
  project: string | null;
  category: AuditCategory | null;
  json: boolean;
  csv: boolean;
  report: boolean;
  out: string | null;
  export: string | true | null;
  merge: string[];
  config: string | null;
}

const VALID_BY = new Set<string>(["user", "codebase", "requirement"]);
const VALID_CATEGORIES = new Set<string>(["deviation", "security", "policy"]);

export function parseGovernanceArgs(argv: string[]): GovernanceArgs {
  const a: GovernanceArgs = {
    since: null,
    month: null,
    by: "user",
    user: null,
    project: null,
    category: null,
    json: false,
    csv: false,
    report: false,
    out: null,
    export: null,
    merge: [],
    config: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(`${arg} 后面要写值`);
      i++;
      return v;
    };
    if (arg === "--since") a.since = value();
    else if (arg === "--month") a.month = value();
    else if (arg === "--by") {
      const v = value();
      if (!VALID_BY.has(v)) throw new Error(`--by 只能写 user、codebase 或 requirement（收到 ${v}）`);
      a.by = v as GovernanceBy;
    } else if (arg === "--user") a.user = value();
    else if (arg === "--project") a.project = value();
    else if (arg === "--category") {
      const v = value();
      if (!VALID_CATEGORIES.has(v)) throw new Error(`--category 只能写 deviation、security 或 policy（收到 ${v}）`);
      a.category = v as AuditCategory;
    } else if (arg === "--json") a.json = true;
    else if (arg === "--csv") a.csv = true;
    else if (arg === "--report") a.report = true;
    else if (arg === "--out") a.out = value();
    else if (arg === "--config") a.config = value();
    else if (arg === "--export") {
      const next = argv[i + 1];
      a.export = next && !next.startsWith("--") ? argv[++i] : true;
    } else if (arg === "--merge") {
      while (argv[i + 1] && !argv[i + 1].startsWith("--")) a.merge.push(argv[++i]);
      if (a.merge.length === 0) throw new Error("--merge 后面要写导出的文件");
    } else throw new Error(`不认识的选项：${arg}`);
  }
  return a;
}

function stamp(d = new Date()): string {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

export function loadInstallPolicy(configFile: string): PolicySettings {
  try {
    return loadConfig(configFile).config.policy;
  } catch {
    return DEFAULT_CONFIG.policy;
  }
}

export function governanceMain(argv: string[], env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): number {
  const a = parseGovernanceArgs(argv);
  const period = parsePeriod({ since: a.since, month: a.month });
  const mergeMode = a.merge.length > 0;
  const runSources = mergeMode ? a.merge.map((f) => path.resolve(cwd, f)) : [runsFile(env)];
  const auditSources = mergeMode ? runSources : [auditEventsFile(env)];

  if (mergeMode) {
    for (const f of runSources) {
      if (!fs.existsSync(f)) throw new Error(`没有这个文件：${f}`);
    }
  } else {
    scanOutcomes(env);
  }

  const runs = runSources.flatMap((f) => readRuns(f));
  const events = runSources.flatMap((f) => readEvents(f));
  const auditEvents = auditSources.flatMap((f) => readAuditEvents(f));

  if (a.export) {
    const pickedRuns = dedupe(runs).filter((r) => inPeriod(r.run.endedAt, period));
    const keys = new Set(pickedRuns.map((r) => `${r.requirement.project}\0${r.requirement.key}`));
    const pickedEvents = dedupeEvents(events).filter((e) => keys.has(`${e.requirement.project}\0${e.requirement.key}`) || inPeriod(e.at, period));
    const pickedAudit = dedupeAuditEvents(auditEvents).filter((e) => inPeriod(e.at, period));

    const file = path.resolve(cwd, a.export === true ? `laoshi-governance-${os.hostname()}-${stamp()}.jsonl` : a.export);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = [...pickedRuns, ...pickedEvents, ...pickedAudit].map((item) => JSON.stringify(item));
    fs.writeFileSync(file, lines.join("\n") + (lines.length ? "\n" : ""), "utf8");
    console.log(
      `已导出 ${pickedAudit.length} 条合规审计事件、${pickedRuns.length} 条运行记录与 ${pickedEvents.length} 条评审/验收记录（${period.label}）：${file}\n汇总多台机器：laoshi governance --merge <各机器导出的文件> --report`,
    );
    return 0;
  }

  const configPath = a.config ? path.resolve(cwd, a.config) : defaultConfigPath(env);
  const policy = loadInstallPolicy(configPath);
  const summary = summarizeGovernance({
    runs,
    events,
    auditEvents,
    period,
    policy,
    filters: { user: a.user, project: a.project, category: a.category },
  });

  if (a.report) {
    const dir = path.resolve(cwd, a.out ?? ".");
    fs.mkdirSync(dir, { recursive: true });
    const tag = a.month ?? stamp();
    const mdFile = path.join(dir, `governance-report-${tag}.md`);
    const csvFile = path.join(dir, `governance-events-${tag}.csv`);
    fs.writeFileSync(mdFile, `${describeGovernance(summary, { by: a.by })}\n`, "utf8");
    fs.writeFileSync(csvFile, governanceEventsCsv(summary.events), "utf8");
    console.log(`已生成：\n  ${mdFile}（合规模板汇报汇总）\n  ${csvFile}（审计事件明细，可以用表格软件打开）`);
    return 0;
  }

  if (a.json) console.log(JSON.stringify(summary, null, 2));
  else if (a.csv) process.stdout.write(governanceEventsCsv(summary.events));
  else console.log(describeGovernance(summary, { by: a.by }));
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  try {
    process.exit(governanceMain(process.argv.slice(2)));
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
}
