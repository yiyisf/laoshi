// O-G2: from recurring review findings to project rules, with a person deciding.
//
//   laoshi lessons [--repo <dir>] [--min 2]           categories found in at least <min> requirements
//   laoshi lessons --draft [--repo <dir>] [--min 2]   also write .requirement-pipeline/rules-draft.md:
//       one section per category with the suggested rules, where each belongs (lint, type, test,
//       project notes) and what to do; nothing is committed or changed in the code. After a rule is
//       in place, its category goes into lessons-handled.txt and stops being reported.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { listFeatures } from "./features.js";
import { handledCategories, readLessons, type RecurringLesson, recurringLessons } from "./lessons.js";
import { PROJECT_DIR } from "./prompts.js";

const HOW: Record<string, string> = {
  lint: "加一条 lint 规则（或启用已有的），并在质量门 checks 中运行它",
  类型: "用类型约束挡住（例如更窄的类型、不可为空、枚举）",
  测试: "加一个测试，把这类问题写成会失败的例子",
  项目说明: "在 .requirement-pipeline/project-notes.md 中写一条约定（只有前三种都做不到时才用）",
};

/** The layer most of the category's lessons suggest. */
function layerOf(repo: string, category: string, features: string[]): string {
  const counts = new Map<string, number>();
  for (const f of listFeatures(repo).filter((x) => features.includes(x.name))) {
    for (const l of readLessons(path.join(f.worktree, f.featureDir, "lessons.tsv"))) {
      if (l.category === category && l.layer) counts.set(l.layer, (counts.get(l.layer) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "项目说明";
}

export function rulesDraft(repo: string, recurring: RecurringLesson[], now = new Date()): string {
  const lines = [
    "# 项目规则草稿（laoshi lessons --draft 生成）",
    "",
    `生成时间：${now.toISOString().slice(0, 16).replace("T", " ")}。下面每一类问题都在两个以上的需求里出现过。这只是草稿：请开发同事逐条判断，落地后把类别名加进 \`${PROJECT_DIR}/lessons-handled.txt\`（每行一个），之后就不再提示。也可以运行 /laoshi-retro 让 agent 帮忙落地。`,
    "",
  ];
  for (const r of recurring) {
    const layer = layerOf(repo, r.category, r.features);
    lines.push(
      `## ${r.category}（${r.features.length} 个需求）`,
      "",
      `- 出现在：${r.features.join("、")}`,
      `- 建议放在：${layer}——${HOW[layer] ?? HOW["项目说明"]}`,
      ...(r.rules.length > 0 ? ["- 各次复盘建议的规则：", ...r.rules.map((x) => `  - ${x}`)] : []),
      "- [ ] 已落地（写明位置）：",
      "",
    );
  }
  return lines.join("\n");
}

function main(argv: string[]): number {
  const { values } = parseArgs({ args: argv, options: { repo: { type: "string" }, draft: { type: "boolean", default: false }, min: { type: "string", default: "2" } } });
  const repo = path.resolve(values.repo ?? process.cwd());
  const recurring = recurringLessons(listFeatures(repo), handledCategories(repo), Math.max(2, Number(values.min) || 2));
  if (recurring.length === 0) {
    console.log("没有反复出现的问题类别（至少出现在两个需求里、还没有处理的）。");
    return 0;
  }
  for (const r of recurring) console.log(`- ${r.category}：${r.features.length} 个需求（${r.features.join("、")}）${r.rules[0] ? `；建议：${r.rules[0]}` : ""}`);
  if (values.draft) {
    const file = path.join(repo, PROJECT_DIR, "rules-draft.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${rulesDraft(repo, recurring)}\n`);
    console.log(`\n已写出草稿：${file}（没有提交，请人审核后再落地）`);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  process.exit(main(process.argv.slice(2)));
}
