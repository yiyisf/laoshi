// A finished mission as one Markdown document: to keep, to send, to learn from.
import { COMPAT } from "./contracts.mjs";
import { DELIVERY, MISSION_STATUS, STATUS } from "./engine.mjs";

const minutes = (from, to) => (from && to ? `${Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 60_000))} 分钟` : "—");
const cell = (s) => String(s ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|");

export function recap(m, { names, tokens, cached = 0 }) {
  const out = [`# ${m.title}`, "", m.goal, "", `- 状态：${MISSION_STATUS[m.status]}${m.deliveredCommit ? `，提交 \`${m.deliveredCommit.slice(0, 10)}\` 合并到 \`${m.baseBranch}\`` : ""}`, `- 项目：${m.project ?? m.directory}`, `- 时间：${m.createdAt.slice(0, 16).replace("T", " ")}（UTC），用时 ${minutes(m.startedAt ?? m.createdAt, m.deliveredAt ?? m.endedAt)}`, `- 用量：${tokens.toLocaleString("en-US")} token${cached ? `，另有 ${cached.toLocaleString("en-US")} 命中缓存` : ""}`];
  if (m.stat) out.push(`- 改动：${m.stat.files} 个文件，+${m.stat.add} -${m.stat.del}`);
  if (m.lastChecks?.length) out.push(`- 总检查：${m.lastChecks.map((c) => `\`${c.command}\` ${c.ok ? "通过" : "没通过"}`).join("；")}`);
  if (m.repos) {
    out.push("", "## 仓库", "", `工作分支：\`${m.workBranch}\``, "", "| 仓库 | 从哪开始 | 改动 | 检查 | 交付 |", "| --- | --- | --- | --- | --- |");
    for (const r of (m.order ?? []).map((n) => m.repos.find((x) => x.name === n))) out.push(`| ${r.name} | ${r.baseBranch} ${r.baseCommit?.slice(0, 8) ?? ""} | ${r.stat?.files ? `${r.stat.files} 个文件，+${r.stat.add} -${r.stat.del}` : "—"} | ${cell((r.lastChecks ?? []).map((c) => `\`${c.command}\` ${c.ok ? "通过" : c.before ? "改动前就没通过" : "没通过"}`).join("；")) || "没有配置"} | ${r.delivery ? DELIVERY[r.delivery.state] : "—"} |`);
  }
  if (m.contracts?.length) out.push("", "## 仓库之间的约定", "", ...m.contracts.flatMap((c) => [`### ${c.title}`, "", `${c.provider} 提供，${c.consumers.join("、")} 使用。${COMPAT[c.compat]}${c.transition ? `；过渡办法：${c.transition}` : ""}`, "", c.detail, ""]));
  out.push("", "## 任务", "", "| 任务 | 结果 | 轮次 | 改动 | 说明 |", "| --- | --- | --- | --- | --- |");
  for (const t of m.tasks) out.push(`| ${cell(t.title)} | ${t.unchanged ? "没有需要改的" : STATUS[t.status]} | ${Math.max(1, ...t.attempts.map((a) => a.round))} | ${t.stat ? `+${t.stat.add} -${t.stat.del}` : "—"} | ${cell(t.summary)} |`);
  const back = m.tasks.flatMap((t) => t.attempts.filter((a) => a.outcome === "不通过").map((a) => ({ t, a })));
  if (back.length) {
    out.push("", "## 退回过的地方", "");
    for (const { t, a } of back) {
      const why = a.verdict ? a.verdict.findings.filter((f) => f.severity === "blocker").map((f) => `${f.where ? `${f.where}：` : ""}${f.what}`).join("；") || a.verdict.summary : (a.checks ?? []).filter((c) => !c.ok).map((c) => `\`${c.command}\` 没通过`).join("；");
      out.push(`- ${t.title}，第 ${a.round} 轮${names[a.role] ?? "检查"}：${why}`);
    }
  }
  const minor = m.tasks.flatMap((t) => (t.verdict?.findings ?? []).filter((f) => f.severity === "minor").map((f) => `- ${t.title}：${f.where ? `${f.where}，` : ""}${f.what}`));
  if (minor.length) out.push("", "## 评审留下的建议（没有处理）", "", ...minor);
  out.push("", "## 经过", "", ...m.events.map((e) => `- ${e.at.slice(5, 16).replace("T", " ")} ${e.text}`), "");
  return out.join("\n");
}

/** Missions whose title, goal, tasks or results mention every word of the query; newest first. */
export function search(missions, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return missions.filter((m) => {
    const text = [m.id, m.title, m.goal, m.project, ...(m.repos ?? []).map((r) => r.name), m.workBranch, ...m.tasks.flatMap((t) => [t.title, t.summary, ...(t.files ?? [])])].join("\n").toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
