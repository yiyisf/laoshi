// laoshi survey check: how far a codebase matches the assumptions of the survey (docs/design/system-survey.md §4).
// Everything is counted by the program; an assumption that does not hold comes with what to do instead.

import fs from "node:fs";
import path from "node:path";
import { bulkImports, git, massChanges, numberFormats, readHistory } from "./history.js";
import type { SurveyRepo } from "./store.js";

export type Fit = "ok" | "differs" | "unknown" | "stop";
export interface FitItem {
  name: string;
  fit: Fit;
  basis: string;
  /** What happens instead, when it differs. */
  instead?: string;
}

export const FIT_LABELS: Record<Fit, string> = { ok: "符合", differs: "不符合", unknown: "看不出来", stop: "必须先处理" };

const pct = (n: number, total: number) => (total === 0 ? "0%" : `${Math.round((n / total) * 100)}%`);
const CODE: Record<string, string> = { ".java": "Java", ".kt": "Kotlin", ".cs": "C#", ".go": "Go", ".py": "Python", ".php": "PHP", ".ts": "TypeScript", ".tsx": "TypeScript", ".js": "JavaScript", ".jsx": "JavaScript", ".vue": "Vue", ".sql": "SQL", ".cbl": "COBOL", ".rb": "Ruby" };
export const isTest = (f: string) => /(^|\/)(tests?|__tests__|spec|e2e)\/|[._-](test|spec)\.[a-z]+$|Tests?\.(java|kt|cs)$/i.test(f);

/** Business-system traits looked for in the source, each a plain text search. */
const TRAITS: Array<{ name: string; re: string }> = [
  { name: "权限控制", re: "@PreAuthorize|@RequiresPermissions|@Secured|hasPermission|hasRole|\\[Authorize" },
  { name: "定时任务", re: "@Scheduled|@XxlJob|QuartzJobBean|implements Job\\b|cron\\.schedule" },
  { name: "外部调用", re: "@FeignClient|RestTemplate|WebClient|HttpClient|@DubboReference|axios\\." },
  { name: "消息处理", re: "@KafkaListener|@RabbitListener|@RocketMQMessageListener|@JmsListener" },
  { name: "事务", re: "@Transactional|TransactionTemplate" },
];

export function checkRepo(repo: SurveyRepo, today: string): FitItem[] {
  const items: FitItem[] = [];
  if (git(repo.root, ["rev-parse", "--verify", "HEAD"], { allowFail: true }) === null) {
    return [{ name: "代码仓库", fit: "stop", basis: "不是 git 仓库，或还没有提交", instead: "在 git 仓库的目录中运行；用其他版本管理工具的，先转换成 git 并保留历史" }];
  }
  if (git(repo.root, ["rev-parse", "--is-shallow-repository"])?.trim() === "true") {
    return [{ name: "代码仓库", fit: "stop", basis: "是浅克隆，只有最近的提交，追溯结果会是错的", instead: "先补全历史：git fetch --unshallow" }];
  }
  const files = (git(repo.root, ["ls-files", "-z"]) ?? "").split("\0").filter(Boolean);
  const history = readHistory(repo.root);
  const commits = history.filter((c) => c.parents.length < 2);
  const first = history.at(-1)!.day;
  const yearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
  const recent = commits.filter((c) => c.day >= yearAgo);
  items.push({
    name: "历史长度",
    fit: first <= yearAgo ? "ok" : "differs",
    basis: `最早的提交在 ${first}，共 ${commits.length} 次，近一年 ${recent.length} 次`,
    ...(first <= yearAgo ? {} : { instead: "不到一年：早于第一次提交的原因追溯不到，引入时期由守护人判断" }),
  });
  const imported = bulkImports(history, files.length);
  const bulk = history.filter((c) => imported.has(c.hash));
  if (bulk.length > 0) {
    items.push({
      name: "一次性导入",
      fit: "differs",
      basis: `${bulk.length} 次提交一次带入大量文件，最近一次在 ${bulk[0].day}（${bulk[0].hash.slice(0, 8)}，${bulk[0].added} 个新文件）`,
      instead: "追溯到这些提交就停下，初判为历史遗留",
    });
  }
  const mass = massChanges(history);
  if (mass.length > 0) {
    items.push({
      name: "大范围修改",
      fit: "unknown",
      basis: `${mass.length} 次提交一次修改了 200 个以上的已有文件：${mass.slice(0, 3).map((c) => `${c.hash.slice(0, 8)}“${c.message.split("\n")[0].slice(0, 40)}”`).join("、")}`,
      instead: "其中如果有批量格式化，追溯时用 --ignore <提交号> 跳过",
    });
  }
  const formats = numberFormats(commits);
  const best = formats[0];
  const enough = best !== undefined && best.hits / commits.length >= 0.3;
  items.push({
    name: "提交信息带编号",
    fit: enough ? "ok" : "differs",
    basis: best ? formats.map((f) => `${f.name} 样式 ${f.hits} 次（${pct(f.hits, commits.length)}），例如“${f.example}”`).join("；") : "没有找到编号",
    ...(enough ? {} : { instead: "没有编号的，按时间和文字推测修复提交，由守护人从候选中选定" }),
  });
  const languages = new Map<string, number>();
  for (const f of files) {
    const l = CODE[path.extname(f).toLowerCase()];
    if (l) languages.set(l, (languages.get(l) ?? 0) + 1);
  }
  const top = [...languages.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const modules = files.filter((f) => /(^|\/)(pom\.xml|build\.gradle(\.kts)?|package\.json|go\.mod|[^/]+\.csproj)$/.test(f)).length;
  items.push({ name: "技术栈", fit: top.length > 0 ? "ok" : "unknown", basis: top.length > 0 ? `${top.map(([l, n]) => `${l} ${n} 个文件`).join("、")}；构建文件 ${modules} 个` : "没有认出代码文件", ...(top.length > 0 ? {} : { instead: "只使用不依赖语言的功能" }) });

  const traits = TRAITS.map((t) => ({ name: t.name, n: (git(repo.root, ["grep", "-lIE", t.re], { allowFail: true }) ?? "").split("\n").filter(Boolean).length }));
  traits.push({ name: "数据库变更脚本", n: files.filter((f) => /(^|\/)(db\/)?(migrations?|changelog|flyway|liquibase)\/|\.sql$/i.test(f)).length });
  const present = traits.filter((t) => t.n > 0);
  items.push({
    name: "业务系统特征",
    fit: present.length > 0 ? "ok" : "unknown",
    basis: present.length > 0 ? present.map((t) => `${t.name} ${t.n} 个文件`).join("、") : "没有找到权限、定时任务、外部调用等常见写法",
    ...(present.length > 0 ? {} : { instead: "可能用了自己的框架；不影响缺陷标注" }),
  });
  const tests = files.filter(isTest).length;
  const fixes = recent.filter((c) => /fix|bug|修复|缺陷|修正/i.test(c.message));
  const tested = fixes.filter((c) => c.files.some(isTest)).length;
  items.push({
    name: "自动化测试",
    fit: tests > 0 ? "ok" : "differs",
    basis: `测试文件 ${tests} 个；近一年 ${fixes.length} 次像修复的提交中，${tested} 次同时改了测试`,
    ...(tests > 0 ? {} : { instead: "不影响缺陷标注；以后要改的地方先补上记录现有行为的测试" }),
  });
  return items;
}

export function checkMachine(home: string): FitItem[] {
  const items: FitItem[] = [];
  let writable = true;
  try {
    fs.mkdirSync(home, { recursive: true });
    fs.accessSync(home, fs.constants.W_OK);
  } catch {
    writable = false;
  }
  items.push({ name: "安装根可写", fit: writable ? "ok" : "stop", basis: home, ...(writable ? {} : { instead: "用环境变量 LAOSHI_HOME 指定一个可以写的目录" }) });
  let gbk = true;
  try {
    new TextDecoder("gb18030");
  } catch {
    gbk = false;
  }
  items.push({ name: "读取 GBK 表格", fit: gbk ? "ok" : "differs", basis: `Node.js ${process.versions.node}`, ...(gbk ? {} : { instead: "在 Excel 中另存为“CSV UTF-8（逗号分隔）”" }) });
  return items;
}

const MARK: Record<Fit, string> = { ok: "✓", differs: "⚠", unknown: "?", stop: "✗" };

export function fitText(sections: Array<{ title: string; items: FitItem[] }>): string {
  return sections
    .map((s) => [s.title, ...s.items.flatMap((i) => [`  ${MARK[i.fit]} ${i.name}（${FIT_LABELS[i.fit]}）：${i.basis}`, ...(i.instead ? [`      → ${i.instead}`] : [])])].join("\n"))
    .join("\n\n");
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function fitMarkdown(sections: Array<{ title: string; items: FitItem[] }>, today: string): string {
  return [
    "# 适配检查",
    "",
    `${today}。含有系统信息，只留在本机。`,
    ...sections.flatMap((s) => ["", `## ${s.title}`, "", "| 检查 | 结果 | 依据 | 不符合时 |", "| --- | --- | --- | --- |", ...s.items.map((i) => `| ${i.name} | ${FIT_LABELS[i.fit]} | ${cell(i.basis)} | ${cell(i.instead ?? "—")} |`)]),
    "",
  ].join("\n");
}
