// What the page and the steward see of a mission. The page gets this as JSON; the steward as text.
import path from "node:path";
import { cachedOf, DELIVERY, MISSION_STATUS, PHASE, STATUS, tokensOf } from "./engine.mjs";

const tokens = (t) => t.attempts.reduce((n, a) => n + (a.tokens ?? 0), 0);

/** Why a waiting task waits. */
function waitingFor(m, t) {
  return t.status === "waiting" ? t.dependsOn.filter((d) => m.tasks.find((x) => x.id === d)?.status !== "done") : [];
}

export function missionView(m, { activity, approvals }) {
  const tasks = m.tasks.map((t) => {
    const last = t.attempts.at(-1);
    const childId = t.status === "running" && last && !last.endedAt ? last.childId : null;
    const act = childId ? activity.get(childId) : null;
    return {
      id: t.id, title: t.title, repo: t.repo ?? null, brief: t.brief, role: t.role, writes: t.writes, dependsOn: t.dependsOn, acceptance: t.acceptance,
      status: t.status, phase: t.phase, round: t.round, summary: t.summary, problem: t.problem && { text: t.problem.text, asks: t.problem.asks },
      waitingFor: waitingFor(m, t), childId, activity: act ? { text: act.text, count: act.count } : null,
      approvals: childId ? (approvals.get(childId) ?? []) : [],
      attempts: t.attempts.map(({ role, kind, round, startedAt, endedAt, childId: id, outcome, tokens: used, cached }) => ({ role, kind, round, startedAt, endedAt, childId: id, outcome, tokens: used, cached })),
      hasDiff: Boolean(t.writes && !t.unchanged && (t.commit || t.tree)), unchanged: Boolean(t.unchanged),
      checks: (t.lastChecks ?? []).map(({ command, ok, code, timedOut, ms, tail }) => ({ command, ok, code, timedOut, ms, tail: ok ? "" : tail })),
      verdict: t.verdict ?? null, stat: t.stat ?? null, tokens: tokens(t), startedAt: t.startedAt ?? null, endedAt: t.endedAt ?? null,
    };
  });
  const order = m.order ?? m.repos?.map((r) => r.name);
  const repos = order?.map((name) => {
    const r = m.repos.find((x) => x.name === name);
    return {
      name, branched: m.tasks.some((t) => t.writes), role: r.role ?? "", base: r.baseBranch, baseCommit: r.baseCommit ?? null, deliver: r.deliver || null, remote: r.remote ?? null, notes: r.notes ?? [], dirty: r.dirtyAtStart ?? 0, stat: r.stat ?? null, delivery: r.delivery ?? null,
      checks: (r.lastChecks ?? []).map(({ command, ok, before, tail }) => ({ command, ok, before: Boolean(before), tail: ok ? "" : tail })), configured: r.checks.length,
      baseline: (r.baseline ?? []).filter((c) => c.cannot || (!c.ok && r.standing?.includes(c.command))).map(({ command, cannot }) => ({ command, cannot })),
    };
  });
  return {
    contracts: m.contracts ?? [], interfaces: m.interfaces ?? null, joint: m.joint ?? null, steps: m.steps ?? [], unaffected: m.unaffected ?? [],
    repos: repos ?? null, workBranch: m.workBranch ?? null, jointChecks: m.repos ? m.checks.length : 0, lastChecked: m.lastChecked ?? null,
    id: m.id, title: m.title, goal: m.goal, sessionId: m.sessionId, callId: m.callId, status: m.status, kind: m.kind, problem: m.problem ?? null,
    directory: m.directory, project: m.project ?? path.basename(m.directory), priority: m.priority ?? "normal", after: m.after ?? null, archivedAt: m.archivedAt ?? null, overBudget: Boolean(m.overBudget), deliveredCommit: m.deliveredCommit ?? null,
    hasDiff: Boolean(m.kind === "git" && (m.deliveredCommit || m.stat?.files)), branch: m.branch ?? null, baseBranch: m.baseBranch ?? null, stat: m.stat ?? null, createdAt: m.createdAt, endedAt: m.endedAt ?? null,
    checks: (m.lastChecks ?? []).map(({ command, ok, tail }) => ({ command, ok, tail: ok ? "" : tail })),
    done: tasks.filter((t) => t.status === "done").length, total: tasks.filter((t) => t.status !== "cancelled").length,
    tokens: tokensOf(m), cached: cachedOf(m), tasks, events: m.events.slice(-60),
  };
}

/** Enough of an archived mission for a list row, or for the card in the chat it came from. */
export const missionStub = (m) => ({
  id: m.id, callId: m.callId, sessionId: m.sessionId, title: m.title, goal: m.goal, status: m.status, project: m.project ?? path.basename(m.directory), archivedAt: m.archivedAt ?? null, createdAt: m.createdAt, endedAt: m.deliveredAt ?? m.endedAt ?? null,
  done: m.tasks.filter((t) => t.status === "done").length, total: m.tasks.filter((t) => t.status !== "cancelled").length, stat: m.stat ?? null, tokens: tokensOf(m), cached: cachedOf(m),
});

/** Files that two unmerged missions of one repository both changed: whichever is merged second has work to do. */
export function overlaps(missions) {
  const open = missions.filter((m) => m.kind === "git" && ["running", "paused", "attention", "ready", "merging"].includes(m.status));
  const files = new Map(open.map((m) => [m.id, new Map(m.tasks.flatMap((t) => (t.files ?? []).map((f) => [`${m.repos?.find((r) => r.name === t.repo)?.repo ?? m.repo}\n${f}`, t.repo ? `${t.repo}/${f}` : f])))]));
  const out = {};
  for (const a of open) for (const b of open) {
    if (a === b) continue;
    const both = [...files.get(a.id)].filter(([f]) => files.get(b.id).has(f)).map(([, name]) => name);
    if (both.length) (out[a.id] ??= []).push({ id: b.id, title: b.title, files: both.slice(0, 20) });
  }
  return out;
}

export function missionText(view) {
  const lines = [`任务单“${view.title}”（${view.id}）：${MISSION_STATUS[view.status]}，完成 ${view.done}/${view.total}`];
  if (view.archivedAt) lines.push("已归档。");
  if (view.priority !== "normal") lines.push(`优先级：${view.priority === "high" ? "高" : "低"}`);
  if (view.status === "queued" && view.after) lines.push(`在等任务单 ${view.after} 合并后开始。`);
  if (view.overBudget) lines.push("用量超过上限，等用户决定是否继续。");
  if (view.problem) lines.push(`问题：${view.problem}`);
  for (const r of view.repos ?? []) {
    lines.push(`- 仓库 ${r.name}：${r.branched ? `${r.base} → ${view.workBranch}` : `只读，${r.base ?? "现在检出的提交"}`}${r.stat ? `，${r.stat.files ? `${r.stat.files} 个文件，+${r.stat.add} -${r.stat.del}` : "没有改动"}` : ""}${r.delivery ? `，${DELIVERY[r.delivery.state]}${r.delivery.state === "pushed" && r.delivery.url ? `（${r.delivery.url}）` : ""}` : ""}`);
    for (const c of r.baseline) lines.push(`  \`${c.command}\` ${c.cannot ? "在这台机器上不能运行" : "在改动之前就没通过"}`);
  }
  if (view.joint) lines.push(`联合检查时在本机启动了 ${view.joint.services.map((s) => `${s.repo}@${s.commit.slice(0, 8)}`).join("、")}，${view.joint.ok ? "检查通过" : "检查没有通过"}。`);
  for (const x of view.steps) lines.push(`只合并了 ${x.merged.join("、")} 时：${x.ok ? "原来的用法正常" : x.ok === false ? `原来的用法不能用，\`${x.command}\`\n${x.tail}` : `没有检查成，${x.why}`}`);
  if (view.lastChecked?.error) lines.push(`最近一次核对是否合并时出错：${view.lastChecked.error}`);
  if (view.status === "ready" && view.repos) lines.push("还没有交付。");
  else if (view.status === "ready") lines.push(`改动在分支 ${view.branch}，共 ${view.stat.files} 个文件，+${view.stat.add} -${view.stat.del}，还没有合并。`);
  for (const t of view.tasks) {
    const state = t.status === "running" ? `${STATUS.running}，${PHASE[t.phase]}${t.round ? `，第 ${t.round + 1} 轮` : ""}` : t.waitingFor.length ? `等待 ${t.waitingFor.join("、")}` : t.unchanged && t.status === "done" ? "完成，没有需要改的" : STATUS[t.status];
    lines.push(`- ${t.id}｜${t.repo ? `${t.repo}｜` : ""}${t.title}｜${state}${t.approvals.length ? "｜有操作在等用户批准" : ""}`);
    if (t.problem) lines.push(`  ${t.problem.asks ? "需要决定" : "原因"}：${t.problem.text.slice(0, 600)}`);
    else if (t.status === "done" && t.summary) lines.push(`  ${t.summary.slice(0, 300)}`);
    else if (t.activity?.text) lines.push(`  正在：${t.activity.text}`);
  }
  return lines.join("\n");
}

/** What delivering would do, in order; for the person to approve. */
export function deliveryPlan(m) {
  const out = m.order.map((n) => m.repos.find((r) => r.name === n)).filter((r) => r.stat?.files);
  return out.map((r, i) => `${i + 1}. ${r.name}：${r.deliver === "push" ? `推送分支 ${r.branch}，之后在代码平台上合并到 ${r.baseBranch}` : `合并到本地的 ${r.baseBranch}，不推送`}（${r.stat.files} 个文件，+${r.stat.add} -${r.stat.del}）`).join("\n") + (m.interfaces?.repos.some((r) => r.breaks.length) || m.interfaces?.calls.length ? "\n注意：有不兼容的接口改动，请先看任务页里的“接口和改动前比较”。" : "") + (m.steps ?? []).filter((x) => x.ok === false).map((x) => `\n注意：只合并了 ${x.merged.join("、")}、还没合并 ${x.waiting.join("、")} 时，原来的用法不能用，需要一起上线。`).join("");
}

/** The map as the steward reads it: who needs whom, and where work in each repository can start. */
export function systemText(system, repos, bases) {
  const users = (r) => repos.filter((o) => o !== r && o.consumes.some((c) => c.id === r.name || r.provides.some((p) => p.id === c.id)));
  const lines = [system ? `系统“${system.name}”，地图在 ${system.file}${system.ignored ? `（${system.ignored} 也有一份，没有使用）` : ""}` : "还没有系统地图，下面只是目录里现有的仓库。可以用 scan 生成草稿。"];
  repos.forEach((r, i) => {
    const b = bases[i];
    lines.push(`- ${r.name}${r.role ? `（${r.role}）` : ""}：${r.path}`);
    lines.push(`  ${b.choice ? `从 ${b.choice} 开始${b.exists ? "" : "，但没有找到这条分支"}` : `基线要由用户选定${r.base ? `（规则 ${r.base}）` : ""}，可选：${b.options.join("、") || "没有找到"}`}；现在检出的是 ${b.current ?? "（不在分支上）"}${b.dirty ? `，有 ${b.dirty} 处没提交的改动` : ""}${b.live === false ? "；连不上远程，分支是上次取到的" : ""}`);
    if (r.provides.length) lines.push(`  提供：${r.provides.map((p) => p.id).join("、")}；使用它的仓库：${users(r).map((u) => (u.consumes.some((c) => c.sure && r.provides.some((p) => p.id === c.id)) ? u.name : `${u.name}（推断）`)).join("、") || "地图里没有"}`);
    if (r.consumes.length) lines.push(`  用到：${r.consumes.map((c) => `${c.id}${c.sure ? "" : "（推断）"}`).join("、")}`);
    if (r.run) lines.push(`  可以启动：${r.run.start || `Spring Boot 模块 ${r.run.module}`}${r.run.config.length ? `，用到本机配置 ${r.run.config.join("、")}` : ""}${r.run.env.length ? `，环境变量 ${r.run.env.join("、")}` : ""}`);
    lines.push(`  检查：${[...r.taskChecks, ...r.checks].map((c) => `\`${c}\``).join("、") || "地图里没有写"}`);
  });
  return lines.join("\n");
}

export function taskText(view, taskId, report) {
  const t = view.tasks.find((x) => x.id === taskId);
  if (!t) throw new Error(`没有任务 ${taskId}，现有：${view.tasks.map((x) => x.id).join("、")}`);
  const lines = [`${t.title}（${t.id}）：${STATUS[t.status]}${t.status === "running" ? `，${PHASE[t.phase]}` : ""}`];
  if (t.problem) lines.push(`${t.problem.asks ? "需要决定" : "原因"}：${t.problem.text}`);
  if (t.stat) lines.push(`改动：${t.stat.files} 个文件，+${t.stat.add} -${t.stat.del}`);
  t.attempts.forEach((a, i) => lines.push(`- 步骤 ${i + 1}：第 ${a.round} 轮 ${a.role}/${a.kind}：${a.outcome ?? "进行中"}${a.childId ? "" : "（程序执行）"}`));
  for (const c of t.checks) lines.push(`- 检查 \`${c.command}\`：${c.ok ? "通过" : `失败\n${c.tail.slice(-1500)}`}`);
  if (t.verdict) lines.push(`评审：${t.verdict.pass ? "通过" : "不通过"}。${t.verdict.summary}`, ...t.verdict.findings.map((f) => `  - [${f.severity}] ${f.where} ${f.what}`));
  if (report) lines.push("", "报告全文：", report.length > 24_000 ? `${report.slice(0, 24_000)}\n…（后面还有 ${report.length - 24_000} 字）` : report);
  else if (t.summary) lines.push(`说明：${t.summary}`);
  return lines.join("\n");
}
