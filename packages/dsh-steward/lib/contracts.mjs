// What the repositories of one change agree on, and who has to be thought of. The person confirms
// the agreements before work starts; the program sees that both sides get the same words.
import { PlanError } from "./graph.mjs";

export const COMPAT = { compatible: "兼容", breaking: "不兼容", unknown: "不能确定是否兼容" };
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const list = (v) => (Array.isArray(v) ? [...new Set(v.map((x) => text(x, 100)).filter(Boolean))] : []);

export function normalizeContracts(input, repos) {
  const problems = [];
  const ids = new Set();
  const out = (Array.isArray(input) ? input : []).map((raw, i) => {
    const c = { id: text(raw?.id, 60), title: text(raw?.title, 200), provider: text(raw?.provider, 100), consumers: list(raw?.consumers), detail: text(raw?.detail, 8000), compat: raw?.compat, transition: text(raw?.transition, 2000) };
    const at = `约定 ${c.id || i + 1}`;
    if (!/^[a-z][a-z0-9-]{0,50}$/.test(c.id)) problems.push(`${at}：id 用小写英文短名`);
    else if (ids.has(c.id)) problems.push(`${at}：id 重复`);
    ids.add(c.id);
    if (!c.title) problems.push(`${at}：要写 title`);
    if (c.detail.length < 20) problems.push(`${at}：detail 要写清改动前后，如路径、字段、是否必填、出错时怎样，并附示例`);
    for (const r of [c.provider, ...c.consumers]) if (!repos.includes(r)) problems.push(`${at}：${r || "（没写 provider）"} 不在 repos 里`);
    if (!c.consumers.length) problems.push(`${at}：要写 consumers`);
    if (!Object.hasOwn(COMPAT, c.compat)) problems.push(`${at}：compat 只能是 ${Object.keys(COMPAT).join("、")}`);
    else if (c.compat !== "compatible" && !c.transition) problems.push(`${at}：${COMPAT[c.compat]}时要写 transition：上线过程中新旧版本并存时怎么办`);
    return c;
  });
  if (problems.length) throw new PlanError(problems);
  return out;
}

export const contractText = (c) => `${c.title}（${c.id}）：${c.provider} 提供，${c.consumers.join("、")} 使用，${COMPAT[c.compat]}\n${c.detail}${c.transition ? `\n过渡办法：${c.transition}` : ""}`;

/** Repositories the map says use what is being changed, and that nobody has judged. */
export function overlooked({ system, repos, tasks, unaffected }) {
  const named = new Set([...repos, ...(Array.isArray(unaffected) ? unaffected : []).filter((u) => text(u?.why, 1000).length >= 4).map((u) => u.name)]);
  const out = [];
  for (const name of new Set(tasks.map((t) => t?.repo).filter((r) => system[r]))) {
    const ids = new Set([name, ...system[name].provides.map((p) => p.id)]);
    for (const other of Object.values(system)) {
      const uses = other.name !== name && !named.has(other.name) && other.consumes.find((c) => ids.has(c.id));
      if (uses) out.push({ name: other.name, uses: uses.id, of: name, sure: uses.sure });
    }
  }
  return out;
}
