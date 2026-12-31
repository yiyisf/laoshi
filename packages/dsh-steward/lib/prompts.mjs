// What the workers and reviewers are told, and how their last message is read.
import { readNotes } from "./notes.mjs";

const bullets = (items) => items.map((i) => `- ${i}`).join("\n");

const report = (task) => `## 结束时怎么交代

最后一条消息先用几句话说明你做了什么，然后以一个 json 代码块结尾：

\`\`\`json
{"status": "done", "summary": "一到三句话：结果是什么，有什么需要别人知道", "notes": [{"where": "仓库里的文件或目录", "what": "在那里查清的一件事"}]}
\`\`\`

notes 给以后来改这里的人看，让他们不用重新找：入口在哪、谁调用它、测试怎么跑、代码里看不出的规则。最多 8 条，每条一句话，只写核对过的事实；不写这次改了什么，不写密码。没有就省去。
${task.writes ? "\n看过代码后，确认已经满足要求、确实什么都不用改时，不要为了交差而改动，把 status 写成 `unchanged`，在 summary 里写明依据（文件和行号）。\n" : ""}
做不下去、必须由人决定时，不要猜，也不要硬做，改为：

\`\`\`json
{"status": "blocked", "question": "要人回答的具体问题，附上你的建议"}
\`\`\``;

/** Reports of other missions the steward handed on, as they were written. */
const handed = (reports) => (reports?.length ? `\n## 以前的调研报告\n\n下面是之前查过的结论，写的时候代码可能和现在不同；用到哪一处，就核对哪一处，不用全部重查。\n\n${reports.map((r) => `### ${r.title}（${r.at.slice(0, 10)}）\n${r.body.length <= 12_000 ? r.body : `${r.body.slice(0, 12_000)}\n（报告较长，后面的略去）`}`).join("\n\n")}\n` : "");

/** What earlier tasks found in files that have not changed since. */
const known = (notes, reviewing) => (notes?.length ? `\n## 已经查清的情况\n\n之前的任务在这些文件里查到的，文件到现在没有变过。${reviewing ? "只用来找到位置，不能当作评审的依据。" : "先看这里，够用就不用再找；要依赖细节时，只看对应的文件。"}\n\n${bullets(notes.map((n) => `\`${n.where}\`：${n.what}`))}\n` : "");

function upstream(mission, task, readReport) {
  const deps = task.dependsOn.map((id) => mission.tasks.find((t) => t.id === id)).filter((d) => d?.status === "done");
  if (!deps.length) return "";
  return `\n## 前置任务的结果\n\n${deps
    .map((d) => {
      const report = d.writes ? null : readReport(d.id);
      const body = report && report.length <= 12_000 ? report : `${d.summary ?? ""}${report ? "\n（报告较长，这里只列摘要）" : ""}`;
      return `### ${d.title}\n${body}${d.writes ? (d.unchanged ? "\n（没有需要改的）" : "\n（改动已经在你的工作目录里）") : ""}`;
    })
    .join("\n\n")}\n`;
}

/** Several repositories side by side: whose is whose, and what to do about the others. */
function neighbours(repos, reviewing = false) {
  if (!repos) return "";
  const mine = repos.find((r) => r.mine);
  return `\n## 这次变更涉及几个仓库\n\n你在 **${mine.name}** 里工作（当前目录）。其他仓库就在旁边，里面是这次变更到目前为止的代码，${reviewing ? "可以读来核对两边是否一致" : "只能读"}：\n\n${bullets(repos.filter((r) => !r.mine).map((r) => `${r.name}：\`../${r.dir}\`${r.role ? `（${r.role}）` : ""}`))}\n${reviewing ? "\n这个仓库改了对外的接口、消息、表结构或公共类时，核对旁边的使用方会不会因此出错；只看你这边是否兼容，对方还没改完不算问题。\n" : "\n不要修改其他仓库。发现那边也要改，或者和说明里的约定对不上时，用 blocked 说明要改什么、为什么，不要自己绕过去。\n"}${repos.some((r) => r.specs && !r.mine) ? `\n\`../${repos.find((r) => r.specs).dir}\` 是整个项目的资料库。先看目录，只读和这项任务有关的。资料可能过期或不全：和代码不一致时，以代码为现状，并写进 ${reviewing ? "findings（minor）" : "summary"}。\n` : ""}${mine.specs ? "\n这个仓库是整个项目的资料库。优先补充原有文档，不另起一份；只写以后还会用到的内容。密码、密钥和带密码的地址不能明文写入，只写配置项的名字、用途和向谁申请。\n" : ""}${repos.contracts?.length ? `\n### 仓库之间的约定（用户已确认）\n\n${repos.contracts.map((c) => `**你是${c.side}。**${c.text}`).join("\n\n")}\n\n${reviewing ? "逐条核对实现和约定一致，不一致就是 blocker。" : "严格按约定做。发现约定有问题时，用 blocked 说明，不要自己改。"}\n` : ""}${mine.notes ? `\n### ${mine.name} 的约定\n\n${mine.notes}\n` : ""}`;
}

const conventions = (mission) => (mission.conventions ? `\n## 项目约定\n\n${mission.conventions}\n` : "");

const WHY = {
  first: "",
  resume: "\n## 注意：接着做\n\n上一次执行中途断了，工作目录里可能有做了一半的改动。先用 git status 和 git diff 看清现状，再接着做完，不要从头推倒。\n",
  answer: "\n## 注意：你的问题有答复了\n\n上一次你停下来提了问题，答复在下面。工作目录里可能有当时做了一半的改动，先看清现状，再按答复做完。\n",
  rework: "\n## 注意：返工\n\n工作目录里已有上一轮的改动，但没有通过。先弄清原因再改，针对问题修改，不要推倒重来，也不要靠放宽或删除检查来通过。\n",
  conflict: "\n## 注意：解决合并冲突\n\n你的改动已经完成，但和别的任务的改动冲突了。工作目录里正处在一次未完成的合并中。逐个文件解决冲突，两边的意图都要保留，去掉所有冲突标记。不要执行 git merge --abort、git reset 或 git commit，提交由程序完成。\n",
};

/** Changed packages from next door reach the worker's own shell only through these variables. */
const lent = (env) => (env ? `\n## 旁边仓库改过的公共包\n\n你用到的公共包在这次变更里改过，还没有正式发布。程序运行检查时已经能用到改过的版本；你自己运行构建或测试前，先在同一条命令里设好环境变量：\n\n${bullets(Object.entries(env).map(([k, v]) => `\`${k}\` = \`${v}\``))}\n\n依赖的版本号写成旁边仓库现在的版本。\`.dsh-steward\` 目录由程序管理，不要改动，也不会提交。\n` : "");

/** Contracts, neighbours and lent packages: what a session has to hear again when it has changed. */
export const surroundings = ({ repos, env }, reviewing = false) => `${neighbours(repos, reviewing)}${lent(env)}`;

export function workerPrompt({ mission, repos, env, task, kind, feedback, notes, reports, readReport }) {
  const plain = mission.kind === "plain";
  return `你负责一项大任务中的一部分，需要独立完成。

- 整体目标：${mission.goal}
- 你的任务：${task.title}
${WHY[kind] ?? ""}${feedback ? `\n${feedback}\n` : ""}
## 任务说明

${task.brief}
${task.acceptance.length ? `\n## 验收标准\n\n${bullets(task.acceptance)}\n` : ""}${task.checks.length ? `\n## 完成后程序会运行这些检查，必须全部通过\n\n${bullets(task.checks.map((c) => `\`${c}\``))}\n` : ""}${upstream(mission, task, readReport)}${handed(reports)}${known(notes)}${surroundings({ repos, env })}${conventions(mission)}
## 规则

${bullets(
  task.writes
    ? [
        "只做这项任务，不顺手改无关的内容；发现别的问题写进 summary。",
        "只在当前工作目录里改动。",
        ...(plain ? [] : ["这是一份独立的 git 工作区，不要自己提交、切换分支或推送，提交和合并由程序完成。"]),
        "先看清要改的地方和它的写法再动手，跟着项目的习惯来。从说明里点名的文件看起，够用就动手，不要把整个仓库读一遍。",
        "结束前自己运行相关检查。没有运行过的，不要说通过了。",
      ]
    : ["这是只读任务：不要改动任何文件。", "结论要有依据，写出文件路径和行号，或者来源链接；不确定的明确说不确定。", "最后一条消息就是完整报告，读的人看不到你的过程。"],
)}

${report(task)}`;
}

/** The next round, said to the worker that did the last one: it knows the task and the code already. */
export function workerFollowUp({ task, kind, feedback, around }) {
  return `继续你刚才的任务“${task.title}”。任务说明、规则和交代方式都和之前一样。
${WHY[kind] ?? ""}${feedback ? `\n${feedback}\n` : ""}${around ? `\n下面的情况和上次告诉你的不同，以这份为准。\n${around}` : ""}
还是原来的工作目录。你之前交付的改动程序已经提交，所以 git status 可能是空的，用 \`git diff ${String(task.base ?? "HEAD").slice(0, 12)}\` 看全部改动。已经看过的内容不用重看，只看这次要用到的。
${task.checks.length ? `\n完成后程序会再运行这些检查：${task.checks.map((c) => `\`${c}\``).join("、")}\n` : ""}
最后仍然以规定的 json 代码块结尾。`;
}

/** The change after a rework, shown to the reviewer that sent it back. */
export function reviewerFollowUp({ task, base, last: { seen, verdict, outcome }, around }) {
  if (!verdict && outcome !== "交付") return "刚才的评审中途断了，请接着做完。已经看过的不用重看，最后以规定的 json 代码块给出结论。";
  if (!verdict) return "你上一条消息里没有可以识别的结论。不用重新评审，直接按规定的 json 代码块给出结论。";
  return `你评审过的任务“${task.title}”已经返工，请再评审一次。标准和交代方式都和之前一样。

- 上次评审之后的变化：\`git diff ${seen.slice(0, 12)} HEAD\`（可能包含同时合入的其他任务的改动）
- 这项任务的全部改动：\`git diff ${base.slice(0, 12)} HEAD\`

1. 你上次提出的必须改的问题，逐条确认真的解决了，不要相信执行者的自述。
2. 返工有没有带来新的问题，或者把原来满足的验收标准改坏了。
3. 有没有为了通过而放宽、跳过、删除测试。
${task.checks.length ? `\n程序已经重新运行并通过：${task.checks.map((c) => `\`${c}\``).join("、")}\n` : ""}${around ? `\n下面的情况和上次告诉你的不同，以这份为准。\n${around}` : ""}
已经看过、又没有变的内容不用重看。最后仍然以规定的 json 代码块结尾。`;
}

export function reviewerPrompt({ mission, repos, env, task, base, stat, notes, again }) {
  const shown = stat.files.slice(0, 60).map((f) => `- ${f.file}（+${f.add} -${f.del}）`);
  return `你是独立评审，判断一项改动能不能合并。改动不是你写的，也不要相信执行者的自述，只看代码和你亲自验证的结果。
${again ? "\n上一次评审没有给出可以识别的结论。这次务必以规定的 json 代码块结尾。\n" : ""}
- 整体目标：${mission.goal}
- 任务：${task.title}

## 任务说明

${task.brief}

## 验收标准

${bullets(task.acceptance)}

## 改动

共 ${stat.files.length} 个文件，+${stat.add} -${stat.del}。用 \`git diff ${base.slice(0, 12)} HEAD\` 查看全部内容。

${shown.join("\n")}${stat.files.length > shown.length ? `\n- …另有 ${stat.files.length - shown.length} 个文件` : ""}

${task.checks.length ? `程序已经运行并通过：${task.checks.map((c) => `\`${c}\``).join("、")}\n` : "这项任务没有配置自动检查，请你自己运行相关测试。\n"}
${mission.conventions ? `## 项目约定\n\n${mission.conventions}\n\n` : ""}${neighbours(repos, true).trimStart()}${lent(env)}${repos ? "\n" : ""}${notes?.length ? `${known(notes, true).trimStart()}\n` : ""}## 怎么评

1. 逐条核对验收标准，每一条都要在代码里或运行结果里找到依据。
2. 找真正的问题：结果错误、边界情况、破坏已有行为、安全问题。
3. 特别留意为了通过检查而放宽、跳过、删除测试的做法，这种一律不通过。
4. 风格和个人偏好不算问题。没有实际影响的建议标为 minor，不影响通过。

不要修改文件，你的任何改动都会被丢弃。最后以一个 json 代码块结尾：

\`\`\`json
{"verdict": "pass 或 fail", "summary": "一句话结论", "findings": [{"severity": "blocker 或 minor", "where": "文件:行号", "what": "问题是什么，什么情况下会出错"}]}
\`\`\`

有 blocker 就是 fail，没有就是 pass。`;
}

/** The last JSON object in a message: a fenced block, or a bare object at the end. */
export function lastJson(text) {
  const source = String(text ?? "");
  const candidates = [...source.matchAll(/```(?:json)?\s*\n?([\s\S]*?)```/gi)].map((m) => m[1]);
  const open = source.lastIndexOf("\n{");
  candidates.push(source.slice(open >= 0 ? open : source.indexOf("{")));
  for (const c of candidates.reverse()) {
    try {
      const v = JSON.parse(c.trim());
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {}
  }
  return null;
}

/** The message without its closing report block. */
export const withoutReport = (text) => String(text ?? "").replace(/```(?:json)?\s*\n?\{(?:(?!```)[\s\S])*"status"(?:(?!```)[\s\S])*\}\s*```\s*$/i, "").trim();

export function readWorkerReport(text) {
  const j = lastJson(text);
  const body = withoutReport(text);
  if (j?.status === "blocked") return { status: "blocked", question: String(j.question || j.summary || body || "执行者没有说明原因").slice(0, 4000) };
  // No recognizable report is not a failure by itself: checks and review decide, not the worker's word.
  return { status: j?.status === "unchanged" ? "unchanged" : "done", summary: String(j?.summary || body).slice(0, 1200), body: body || String(j?.summary ?? ""), notes: readNotes(j?.notes) };
}

/** null when the reviewer gave no usable verdict: that never counts as a pass. */
export function readVerdict(text) {
  const j = lastJson(text);
  const said = String(j?.verdict ?? "").trim().toLowerCase();
  if (said !== "pass" && said !== "fail") return null;
  const findings = (Array.isArray(j.findings) ? j.findings : [])
    .filter((f) => f && typeof f === "object")
    .map((f) => ({ severity: f.severity === "minor" ? "minor" : "blocker", where: String(f.where ?? "").slice(0, 300), what: String(f.what ?? "").slice(0, 1500) }));
  // A "pass" that lists a blocker contradicts itself; the finding wins.
  const pass = said === "pass" && !findings.some((f) => f.severity === "blocker");
  return { pass, summary: String(j.summary ?? "").slice(0, 600), findings };
}

export const checkFeedback = (r) =>
  `## 上一轮没有通过的检查\n\n命令 \`${r.command}\` ${r.timedOut ? "超时" : `失败，退出码 ${r.code}`}。输出的末尾：\n\n\`\`\`text\n${r.tail}\n\`\`\``;
export const reviewFeedback = (v) =>
  `## 评审没有通过\n\n${v.summary}\n\n${bullets(v.findings.map((f) => `${f.severity === "blocker" ? "【必须改】" : "【建议】"}${f.where ? `${f.where}：` : ""}${f.what}`))}`;
