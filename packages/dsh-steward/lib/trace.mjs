// What an agent did, step by step, from its session's event log: for the page's replay, and in
// short form for the steward when it is asked why something went the way it did.
import path from "node:path";

const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}\n…（还有 ${s.length - n} 字）` : s);
const textOf = (content, type = "text") => (content ?? []).filter((p) => p.type === type).map((p) => p.text ?? "").join("");
const CONTEXT = new Set(["working-directory", "time-context", "skill-catalog", "agent-instructions"]);

/** A few words for a tool call: enough to follow along, never file contents. */
export function describeCall({ name: tool, arguments: args }) {
  const a = args && typeof args === "object" ? args : {};
  const file = a.file_path ?? a.path;
  const short = (s) => String(s).replace(/\s+/g, " ").slice(0, 90);
  if (["bash", "pwsh"].includes(tool)) return `运行 ${short(a.description || a.command || "命令")}`;
  if (tool === "read") return `读 ${path.basename(String(file ?? ""))}`;
  if (["write", "edit", "apply_patch", "str_replace_editor"].includes(tool)) return file ? `改 ${path.basename(String(file))}` : "改文件";
  if (["grep", "glob"].includes(tool)) return `搜索 ${short(a.pattern ?? "")}`;
  if (tool.startsWith("web_")) return `查资料 ${short(a.query ?? a.url ?? "")}`;
  return short(tool);
}
const kindOf = (tool) => (["bash", "pwsh"].includes(tool) ? "run" : ["write", "edit", "apply_patch", "str_replace_editor"].includes(tool) ? "edit" : ["read", "grep", "glob"].includes(tool) ? "read" : "other");

/** `from` and `to` (ms) pick one round out of a session that has several. */
export function buildTrace(events, { from = -Infinity, to = Infinity } = {}) {
  const steps = [];
  const calls = new Map();
  const sum = { calls: 0, failed: 0, modelMs: 0, toolMs: 0, tokens: 0, cached: 0 };
  let thinkingSince = null;
  let model = null;
  let end = null;
  const inside = events.filter((e) => e.time >= from && e.time < to);
  for (const { type, data } of events) if (type === "model/selection") model = [data.provider, data.model].filter(Boolean).join("/");
  for (const { type, time, data } of inside) {
    if (type === "step/start") thinkingSince = time;
    else if (type === "assistant/message") {
      const ms = thinkingSince ? time - thinkingSince : 0;
      thinkingSince = null;
      sum.modelMs += ms;
      const u = data.usage ?? {};
      sum.tokens += u.inputTokens === undefined ? (u.totalTokens ?? 0) : u.inputTokens + (u.outputTokens ?? 0) + (u.cacheWriteTokens ?? 0);
      sum.cached += u.cacheReadTokens ?? 0;
      const thought = textOf(data.message?.content, "reasoning") || textOf(data.message?.content, "thinking");
      if (thought.trim()) steps.push({ kind: "think", at: time - ms, ms, title: "思考", text: cut(thought.trim(), 6000) });
      const said = textOf(data.message?.content);
      if (said.trim()) steps.push({ kind: "say", at: time - (thought ? 0 : ms), ms: thought ? 0 : ms, title: "说明", text: cut(said.trim(), 12_000) });
    } else if (type === "user/message") {
      const text = textOf(data.content);
      if (CONTEXT.has(data.source?.kind) || /^\s*<system-reminder>/.test(text) || !text.trim()) continue;
      steps.push({ kind: "told", at: time, ms: 0, title: steps.some((s) => s.kind === "told") ? "收到补充说明" : "收到任务", text: cut(text.replace(/^Agent \S+ sent a message: /, "").trim(), 12_000) });
    } else if (type === "tool/call") {
      let args = {};
      try {
        args = JSON.parse(data.arguments ?? "{}");
      } catch {}
      const step = { kind: kindOf(data.name), tool: data.name, at: time, ms: null, title: describeCall({ name: data.name, arguments: args }), input: cut(args.command ?? args.input ?? JSON.stringify(args, null, 2), 6000), output: "", ok: null };
      calls.set(data.callId, step);
      steps.push(step);
      sum.calls++;
    } else if (type === "job/settled") {
      const step = calls.get(data.toolCall?.callId);
      const code = /exit code: (-?\d+)/.exec(data.detail ?? "")?.[1];
      if (step && code) step.code = Number(code);
    } else if (type === "tool/result") {
      const step = calls.get(data.message?.toolCallId);
      if (!step) continue;
      step.ms = time - step.at;
      step.ok = !data.message.isError && !step.code;
      step.output = cut(textOf(data.message.content).trim(), 8000);
      sum.toolMs += step.ms;
      if (!step.ok) sum.failed++;
    } else if (type === "turn/end") end = data.reason?.kind ?? null;
  }
  return { start: inside[0]?.time ?? null, end: inside.at(-1)?.time ?? null, model, outcome: end, summary: sum, steps };
}

const secs = (ms) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} 秒`;
/** For a model: every step in one line, failures and the last words in full. */
export function traceText(trace, limit = 16_000) {
  const { summary: s } = trace;
  const out = [`模型 ${trace.model ?? "未知"}；${s.calls} 次工具调用，${s.failed} 次出错；模型用时 ${secs(s.modelMs)}，工具用时 ${secs(s.toolMs)}`];
  trace.steps.forEach((step, i) => {
    const last = i === trace.steps.length - 1;
    if (step.kind === "told") out.push(`${i + 1}. ${step.title}（内容略）`);
    else if (step.tool) out.push(`${i + 1}. ${step.title}${step.ms == null ? "（没有结果）" : `，${secs(step.ms)}`}${step.ok === false ? `，出错${step.code ? `（退出码 ${step.code}）` : ""}\n   输入：${step.input.slice(0, 500)}\n   输出末尾：${step.output.slice(-800)}` : ""}`);
    else out.push(`${i + 1}. ${step.title}：${step.text.replace(/\s+/g, " ").slice(0, last ? 3000 : 300)}`);
  });
  const text = out.join("\n");
  return text.length > limit ? `${text.slice(0, limit / 2)}\n…（中间略）…\n${text.slice(-limit / 2)}` : text;
}
