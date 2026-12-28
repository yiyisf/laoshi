// What the page and the steward see of a mission. The page gets this as JSON; the steward as text.
import path from "node:path";
import { MISSION_STATUS, PHASE, STATUS, tokensOf } from "./engine.mjs";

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
      id: t.id, title: t.title, brief: t.brief, role: t.role, writes: t.writes, dependsOn: t.dependsOn, acceptance: t.acceptance,
      status: t.status, phase: t.phase, round: t.round, summary: t.summary, problem: t.problem && { text: t.problem.text, asks: t.problem.asks },
      waitingFor: waitingFor(m, t), childId, activity: act ? { text: act.text, count: act.count } : null,
      approvals: childId ? (approvals.get(childId) ?? []) : [],
      attempts: t.attempts.map(({ role, kind, round, startedAt, endedAt, childId: id, outcome, tokens: used }) => ({ role, kind, round, startedAt, endedAt, childId: id, outcome, tokens: used })),
      hasDiff: Boolean(t.commit || t.tree),
      checks: (t.lastChecks ?? []).map(({ command, ok, code, timedOut, ms, tail }) => ({ command, ok, code, timedOut, ms, tail: ok ? "" : tail })),
      verdict: t.verdict ?? null, stat: t.stat ?? null, tokens: tokens(t), startedAt: t.startedAt ?? null, endedAt: t.endedAt ?? null,
    };
  });
  return {
    id: m.id, title: m.title, goal: m.goal, sessionId: m.sessionId, callId: m.callId, status: m.status, kind: m.kind, problem: m.problem ?? null,
    directory: m.directory, project: m.project ?? path.basename(m.directory), priority: m.priority ?? "normal", after: m.after ?? null, archivedAt: m.archivedAt ?? null, overBudget: Boolean(m.overBudget), deliveredCommit: m.deliveredCommit ?? null,
    hasDiff: Boolean(m.kind === "git" && (m.deliveredCommit || m.stat)), branch: m.branch ?? null, baseBranch: m.baseBranch ?? null, stat: m.stat ?? null, createdAt: m.createdAt, endedAt: m.endedAt ?? null,
    checks: (m.lastChecks ?? []).map(({ command, ok, tail }) => ({ command, ok, tail: ok ? "" : tail })),
    done: tasks.filter((t) => t.status === "done").length, total: tasks.filter((t) => t.status !== "cancelled").length,
    tokens: tokensOf(m), tasks, events: m.events.slice(-60),
  };
}

/** Enough of an archived mission for a list row, or for the card in the chat it came from. */
export const missionStub = (m) => ({
  id: m.id, callId: m.callId, sessionId: m.sessionId, title: m.title, goal: m.goal, status: m.status, project: m.project ?? path.basename(m.directory), archivedAt: m.archivedAt ?? null, createdAt: m.createdAt, endedAt: m.deliveredAt ?? m.endedAt ?? null,
  done: m.tasks.filter((t) => t.status === "done").length, total: m.tasks.filter((t) => t.status !== "cancelled").length, stat: m.stat ?? null, tokens: tokensOf(m),
});

/** Files that two unmerged missions of one repository both changed: whichever is merged second has work to do. */
export function overlaps(missions) {
  const open = missions.filter((m) => m.kind === "git" && ["running", "paused", "attention", "ready"].includes(m.status));
  const files = new Map(open.map((m) => [m.id, new Set(m.tasks.flatMap((t) => t.files ?? []))]));
  const out = {};
  for (const a of open) for (const b of open) {
    if (a === b || a.repo !== b.repo) continue;
    const both = [...files.get(a.id)].filter((f) => files.get(b.id).has(f));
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
  if (view.status === "ready") lines.push(`改动在分支 ${view.branch}，共 ${view.stat.files} 个文件，+${view.stat.add} -${view.stat.del}，还没有合并。`);
  for (const t of view.tasks) {
    const state = t.status === "running" ? `${STATUS.running}，${PHASE[t.phase]}${t.round ? `，第 ${t.round + 1} 轮` : ""}` : t.waitingFor.length ? `等待 ${t.waitingFor.join("、")}` : STATUS[t.status];
    lines.push(`- ${t.id}｜${t.title}｜${state}${t.approvals.length ? "｜有操作在等用户批准" : ""}`);
    if (t.problem) lines.push(`  ${t.problem.asks ? "需要决定" : "原因"}：${t.problem.text.slice(0, 600)}`);
    else if (t.status === "done" && t.summary) lines.push(`  ${t.summary.slice(0, 300)}`);
    else if (t.activity?.text) lines.push(`  正在：${t.activity.text}`);
  }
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
