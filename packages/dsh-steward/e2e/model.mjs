// A scripted OpenAI-compatible model for run.mjs: plays the steward, the workers and the reviewers
// for one small mission. It checks the wiring on a real dsh, not a model's judgement.
//   node model.mjs <port> <log> [pace-ms]
import fs from "node:fs";
import http from "node:http";

const [port, logFile, pace = "300"] = process.argv.slice(2);
const log = (o) => fs.appendFileSync(logFile, `${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const textOf = (c) => (typeof c === "string" ? c : (c ?? []).map((p) => p.text ?? "").join(""));
const json = (o) => `\`\`\`json\n${JSON.stringify(o)}\n\`\`\``;

export const PLAN = {
  title: "待办工具支持截止日期",
  goal: "todo 命令可以给待办设置截止日期，列表按截止日期排序，并标出已经过期的",
  checks: ["node --test"],
  tasks: [
    { id: "survey", title: "摸清现有数据格式", role: "researcher", brief: "看清 store.js 如何保存待办，说明新增 due 字段会影响哪些地方。" },
    { id: "store", title: "保存截止日期", brief: "在 store.js 的 add 函数里增加可选的 due 参数，格式为 YYYY-MM-DD，非法日期要报错。", acceptance: ["add 支持 due", "非法日期报错"], checks: ["node --test"], depends_on: ["survey"] },
    { id: "format", title: "显示与过期标记", brief: "新增 format.js，导出 format(todo, today)，过期的待办在行尾加上（已过期）。", acceptance: ["过期待办有标记", "没有日期的不受影响"], checks: ["node --test"], depends_on: ["survey"] },
    { id: "docs", title: "更新使用说明", brief: "在 README.md 里补充截止日期的用法和示例，写明日期格式。", acceptance: ["README 有示例"], review: false },
    { id: "sort", title: "列表按日期排序", brief: "新增 list.js，导出 list(todos)，按 due 从近到远排序，没有日期的放在最后。", acceptance: ["有日期的在前", "不改动传入的数组"], checks: ["node --test"], depends_on: ["store", "format"] },
  ],
};
// The second mission waits for the first to be merged, and its worker has a question.
export const NEXT = {
  title: "待办可以导出",
  goal: "todo 命令可以把待办导出成 CSV 文件，包含截止日期",
  tasks: [{ id: "export", title: "导出为 CSV", brief: "新增 export.js，导出 toCsv(todos)，列为标题和截止日期。依赖截止日期那份工作的 store.js。", acceptance: ["第一行是表头"], checks: ["test -f format.js", "node --test"], review: false }],
};
// One change over several repositories (multi.mjs).
export const MULTI = {
  title: "库存按仓库查询",
  goal: "库存接口支持按仓库编号查询，订单下单时带上仓库编号",
  branch: "feature/M-7",
  repos: [{ name: "order-service" }, { name: "stock-service", base: "release/3.10" }, { name: "mall-common", base: "main" }],
  contracts: [{ id: "stock-query", title: "库存查询增加仓库编号", provider: "stock-service", consumers: ["order-service"], detail: "GET /stock 增加可选参数 warehouse，如 /stock?id=1&warehouse=WH-01；不传时和以前一样返回合计。", compat: "compatible" }],
  services: ["stock-service", "order-service"],
  step_checks: [`node --input-type=module -e "const t = await (await fetch(process.env.ORDER_SERVICE_URL)).text(); process.exit(t.includes('/stock?id=1') ? 0 : 1)"`],
  checks: ["grep -q warehouse stock-service/api.json && grep -q warehouse order-service/order.js", `node --input-type=module -e "const t = await (await fetch(process.env.ORDER_SERVICE_URL)).text(); console.log(t); process.exit(t.includes('warehouse=WH-01') ? 0 : 1)"`],
  tasks: [
    { id: "api", repo: "stock-service", title: "接口增加仓库编号", brief: "在 api.json 里增加可选参数 warehouse，不传时返回全部仓库的合计。", acceptance: ["api.json 有 warehouse"], checks: ["grep -q warehouse api.json"] },
    { id: "use", repo: "order-service", title: "下单时带上仓库编号", brief: "order.js 调用库存接口时传 warehouse，约定见 ../stock-service/api.json。", acceptance: ["调用时传 warehouse"], depends_on: ["api"], review: false, checks: [`grep -q warehouse "$(echo "$MAVEN_OPTS" | tr " " "\\n" | sed -n "s/^-Dmaven.repo.local=//p")/api.json"`] },
  ],
};
// Only looking, in two repositories: no base is named, though one has none that is fixed.
export const LOOK = {
  title: "谁在用库存接口", goal: "弄清楚哪些地方调用库存接口",
  repos: [{ name: "order-service" }, { name: "stock-service" }],
  tasks: [{ id: "who", repo: "order-service", title: "查调用方", role: "researcher", brief: "查清 order-service 里哪些地方调用库存接口，写出文件和行号。" }],
};
const test = (file, body) => `printf '%s\\n' "import test from 'node:test'; import assert from 'node:assert/strict';" "${body}" > ${file}.test.js`;
// Each entry: one turn of that task's worker, as the commands it runs.
const WORK = {
  store: [["printf '%s\\n' 'export function add(todos, title, due) { return [...todos, { title, due }]; }' > store.js"], [`printf '%s\\n' 'export function add(todos, title, due) {' '  if (due !== undefined && !/^\\d{4}-\\d{2}-\\d{2}$/.test(due)) throw new Error("bad date");' '  return [...todos, { title, due }];' '}' > store.js`, test("store", "import { add } from './store.js'; test('bad date', () => assert.throws(() => add([], 'a', 'x')));")]],
  format: [["printf '%s\\n' 'export const format = (t, today) => t.title;' > format.js", test("format", "import { format } from './format.js'; test('overdue', () => assert.match(format({ title: 'a', due: '2020-01-01' }, '2021-01-01'), /已过期/));")], ["printf '%s\\n' 'export const format = (t, today) => t.title + (t.due && t.due < today ? \"（已过期）\" : \"\");' > format.js"]],
  docs: [["printf '\\n## 截止日期\\n\\ntodo add 买菜 --due 2026-01-31\\n' >> README.md"]],
  sort: [["test -f format.js && test -f store.js && printf '%s\\n' 'export const list = (todos) => [...todos].sort((a, b) => (a.due ?? \"9\").localeCompare(b.due ?? \"9\"));' > list.js", "touch /usr/steward-escape 2>&1 | head -1; true"]],
};
WORK.api = [["printf '%s\\n' '{ \"get\": \"/stock\", \"optional\": [\"warehouse\"] }' > api.json"]];
WORK.use = [["cat ../project-specs/库存.md ../stock-service/api.json; (echo x > ../stock-service/stray) 2>&1 | head -1; printf '%s\\n' 'export const url = (id, warehouse) => `/stock?id=${id}&warehouse=${warehouse}`;' > order.js"]];
WORK.export = [["printf '%s\\n' 'export const toCsv = (todos) => [\"标题,截止日期\", ...todos.map((t) => t.title + \",\" + (t.due ?? \"\"))].join(\"\\n\");' > export.js"]];
const call = (name, args) => ({ call: { name, args } });

function steward(msgs, tools) {
  const last = msgs.at(-1);
  const first = /（(m\d{4}-[0-9a-f]{6})）/.exec(msgs.map((m) => textOf(m.content)).join("\n"))?.[1];
  if (last.role === "tool") {
    const text = textOf(last.content);
    if (text.includes("草稿，还没有保存")) {
      const map = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)[1]);
      map.branches = { protected: ["main", "release/*"] };
      map.repos["order-service"].branches = { base: "main" };
      map.repos["order-service"].checks = ["test -f order.js", "test -f never-there"];
      map.repos["stock-service"].run = { start: "node server.mjs {port}", config: ["dev.env"] };
      map.repos["order-service"].run = { start: "node server.mjs {port}", addresses: { STOCK_URL: "stock-service" } };
      map.repos["stock-service"].branches = { base: "release/*" };
      map.repos["stock-service"].checks = ["test -f api.json"];
      return call("system_map", { action: "save", map });
    }
    if (text.includes("已保存：")) return "系统地图保存好了，共 4 个仓库。";
    if (text.includes("系统“")) return `库存服务每次发版的分支不同，请选一条开始：${/可选：(release[^；]*)/.exec(text)?.[1]}`;
    if (text.includes("按仓库查询")) return "已经分到库存和订单两个仓库去做，公共库只验证。";
    return text.includes("已合并到") ? "已经合并到 main，没有推送。" : text.includes("新开了一个 laoshi 对话") ? "已经交给 laoshi，请到新的对话里回答它的问题。" : text.includes("已经排队") ? "导出要用到截止日期，我排在它合并之后，到时候自动开始。" : text.includes("已经在后台开始") ? "我分成了 5 块来做：先摸清现有格式，再同时做保存和显示，最后做排序；使用说明一起更新。做完我来汇报。" : text.slice(0, 200);
  }
  const said = textOf(last.content);
  if (said.includes("由程序发出") && said.includes("库存按仓库查询")) return said.includes("全部完成") ? "两个仓库都改好了，要推送吗？" : "收到，我会留意。";
  if (said.includes("由程序发出")) return said.includes("全部完成并通过验收") ? "截止日期功能做好了：可以设置日期、过期会标出、列表按日期排序，测试全部通过。\n\n其中保存日期那块，评审发现漏了非法日期的检查，已经补上。\n\n要合并到 main 吗？" : "收到。";
  if (said.includes("交给 laoshi")) return call("laoshi", { action: "start", title: "订单可以改地址", text: "用户下单后、发货前可以自己修改收货地址" });
  if (said.includes("扫描仓库")) return call("system_map", { action: "scan" });
  if (said.includes("谁在调用")) return call("mission_start", LOOK);
  if (said.includes("库存接口")) return call("system_map", { action: "show" });
  if (said.includes("release/3.10 开始")) return call("mission_start", MULTI);
  if (said.includes("请分析")) return call("mission_status", { mission: /任务单 (m\S+?)，/.exec(said)[1], task: /任务 ([a-z-]+)）/.exec(said)[1], step: Number(/第 (\d+) 步/.exec(said)[1]) });
  if (said.includes("合并吧")) return call("mission_deliver", { mission: first });
  if (said.includes("导出")) return call("mission_start", { ...NEXT, after: first });
  if (said.includes("截止日期")) return call("mission_start", PLAN);
  return `可用工具：${tools.join(",")}`;
}

/** A later round in the same session: what was said last, and only what was done since. */
function round(msgs, first) {
  const at = msgs.findLastIndex((m) => m.role === "user" && /继续你刚才的任务|已经返工，请再评审/.test(textOf(m.content)));
  return at < 0 ? { msgs, prompt: first } : { msgs: msgs.slice(at), prompt: textOf(msgs[at].content) };
}

function worker(all, first) {
  const { msgs, prompt } = round(all, first);
  const title = /你的任务：(.*)/.exec(first)[1];
  const task = [...PLAN.tasks, ...NEXT.tasks, ...MULTI.tasks, ...LOOK.tasks].find((t) => t.title === title);
  const done = msgs.filter((m) => m.role === "tool").length;
  if (task.id === "export" && !/补充说明|你的问题有答复了/.test(prompt)) return json({ status: "blocked", question: "已经过期的待办要不要一起导出？建议一起导出。" });
  if (task.id === "who") return done === 0 ? call("bash", { command: "cat order.js ../stock-service/api.json", description: "查调用" }) : `order.js 第 1 行调用。\n\n${json({ status: "done", summary: "只有 order.js 调用" })}`;
  if (task.role === "researcher") return done === 0 ? call("bash", { command: "cat store.js", description: "查看保存待办的代码" }) : `store.js 第 1 行的 add 只保存 title，没有校验。新增 due 只影响 add 和显示。\n\n${json({ status: "done", summary: "待办只有 title 一个字段，新增 due 不影响已有数据", notes: [{ where: "store.js", what: "待办由 add 保存，只有 title 一个字段" }] })}`;
  const commands = WORK[task.id][prompt.includes("注意：返工") ? 1 : 0] ?? [];
  return done < commands.length ? call("bash", { command: commands[done], description: ["修改代码", "补充测试"][done] ?? "继续" }) : `改好了。\n\n${json({ status: "done", summary: `${title}已完成` })}`;
}

function reviewer(all, first) {
  const { msgs, prompt } = round(all, first);
  if (!msgs.some((m) => m.role === "tool")) return call("bash", { command: `${prompt.match(/git diff [0-9a-f]+ HEAD/g).at(-1)}; cat store.js`, description: "查看改动" });
  const missing = first.includes("任务：保存截止日期") && !textOf(msgs.at(-1).content).includes("bad date");
  return json(missing ? { verdict: "fail", summary: "非法日期没有报错", findings: [{ severity: "blocker", where: "store.js:1", what: "add 直接保存 due，传入 abc 也会成功" }] } : { verdict: "pass", summary: "验收标准逐条核对通过", findings: [] });
}

let seq = 0;
http
  .createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    if (req.method === "GET") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "scripted", object: "model" }] }));
    const { messages, tools = [], stream } = JSON.parse(body);
    const names = tools.map((t) => t.function.name);
    const msgs = messages.filter((m) => m.role !== "system" && m.role !== "developer");
    const users = msgs.filter((m) => m.role === "user").map((m) => textOf(m.content));
    const review = users.find((u) => u.includes("你是独立评审"));
    const work = users.find((u) => u.includes("你负责一项大任务中的一部分"));
    const who = review ? "reviewer" : work ? "worker" : names.includes("mission_start") ? "steward" : "other";
    // dsh appends context snapshots as user messages; the steward answers the last real one.
    const spoken = msgs.filter((m) => m.role !== "user" || /由程序发出|截止日期|合并吧|导出|请分析|交给 laoshi|有哪些工具|扫描仓库|库存接口|谁在调用|3\.10 开始/.test(textOf(m.content)));
    let reply;
    try {
      reply = who === "reviewer" ? reviewer(msgs, review) : who === "worker" ? worker(msgs, work) : who === "steward" && spoken.length ? steward(spoken, names) : "好的";
    } catch (e) {
      reply = `script error: ${e.stack}`;
    }
    log({ who, prompt: work?.slice(0, 6000), again: users.some((u) => /继续你刚才的任务|已经返工，请再评审/.test(u)), settled: users.some((u) => u.includes("closing message")), tools: names, reply, last: textOf(msgs.at(-1)?.content).slice(0, 400), system: who === "steward" ? textOf(messages[0].content).slice(0, 6000) : undefined });
    await sleep(Number(pace) * (who === "steward" ? 1 : 2));
    const id = `c${++seq}`;
    const delta = typeof reply === "string" ? { role: "assistant", content: reply } : { role: "assistant", content: null, tool_calls: [{ index: 0, id: `call_${id}`, type: "function", function: { name: reply.call.name, arguments: JSON.stringify(reply.call.args) } }] };
    const finish_reason = typeof reply === "string" ? "stop" : "tool_calls";
    const usage = { prompt_tokens: Math.ceil(body.length / 4), completion_tokens: 50, total_tokens: Math.ceil(body.length / 4) + 50 };
    if (!stream) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id, object: "chat.completion", model: "scripted", choices: [{ index: 0, message: delta, finish_reason }], usage }));
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (o) => res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: "scripted", ...o })}\n\n`);
    chunk({ choices: [{ index: 0, delta, finish_reason: null }] });
    chunk({ choices: [{ index: 0, delta: {}, finish_reason }] });
    chunk({ choices: [], usage });
    res.end("data: [DONE]\n\n");
  })
  .listen(Number(port), "127.0.0.1");
