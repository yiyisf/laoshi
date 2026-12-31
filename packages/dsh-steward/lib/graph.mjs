// The task graph of a mission: what the steward may hand in, checked before anything starts.
export const MAX_TASKS = 24;
const ID = /^[a-z][a-z0-9-]{0,30}$/;

const text = (v) => (typeof v === "string" ? v.trim() : "");
const list = (v) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);

/** Thrown for input the model can correct; every problem is listed at once. */
export class PlanError extends Error {
  constructor(problems) {
    super(`任务安排有问题，请改正后重新提交：\n- ${problems.join("\n- ")}`);
    this.name = "PlanError";
    this.problems = problems;
  }
}

/** New tasks in the engine's shape. `existing` are the mission's tasks they may depend on. */
export function normalizeTasks(input, { roles, existing = [], repos }) {
  const problems = [];
  if (!Array.isArray(input) || input.length === 0) throw new PlanError(["tasks 至少要有一项"]);
  if (input.length + existing.length > MAX_TASKS) throw new PlanError([`一次安排最多 ${MAX_TASKS} 个任务，请合并或分批`]);
  const known = new Set(existing.map((t) => t.id));
  const tasks = input.map((raw, i) => {
    const id = text(raw?.id);
    const at = id || `第 ${i + 1} 个任务`;
    if (!ID.test(id)) problems.push(`${at}：id 要用小写字母开头，只含小写字母、数字、连字符，最长 31 位`);
    else if (known.has(id)) problems.push(`${at}：id 重复`);
    known.add(id);
    const roleId = text(raw?.role) || "builder";
    const role = roles[roleId];
    if (!role || role.internal) problems.push(`${at}：没有角色 ${roleId}，可用：${Object.keys(roles).filter((r) => !roles[r].internal).join("、")}`);
    const task = {
      id,
      title: text(raw?.title) || id,
      brief: text(raw?.brief),
      role: roleId,
      writes: Boolean(role?.writes),
      dependsOn: [...new Set(list(raw?.depends_on))],
      acceptance: list(raw?.acceptance),
      checks: list(raw?.checks),
      review: raw?.review !== false,
      reports: [...new Set(list(raw?.reports))],
    };
    if (repos) {
      task.repo = text(raw?.repo);
      if (!repos.includes(task.repo)) problems.push(`${at}：要写 repo（在哪个仓库里做），可用：${repos.join("、")}。一件事要改几个仓库时，每个仓库拆成一个任务`);
    }
    if (task.brief.length < 10) problems.push(`${at}：brief 太短。执行者看不到你和用户的对话，要把背景、位置、要求写全`);
    if (task.writes && !task.acceptance.length) problems.push(`${at}：会改文件的任务要写 acceptance（验收标准）`);
    return task;
  });
  for (const t of tasks) for (const d of t.dependsOn) if (!known.has(d) || d === t.id) problems.push(`${t.id}：依赖的 ${d} 不存在`);
  if (!problems.length) {
    const cycle = findCycle([...existing, ...tasks]);
    if (cycle) problems.push(`任务互相依赖成环：${cycle.join(" → ")}`);
  }
  if (problems.length) throw new PlanError(problems);
  return tasks;
}

export function findCycle(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map();
  const stack = [];
  const visit = (id) => {
    if (state.get(id) === 2) return null;
    if (state.get(id) === 1) return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 1);
    stack.push(id);
    for (const d of byId.get(id)?.dependsOn ?? []) {
      const c = visit(d);
      if (c) return c;
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const t of tasks) {
    const c = visit(t.id);
    if (c) return c;
  }
  return null;
}

/** Every task that needs `id`, directly or not. */
export function dependents(tasks, id) {
  const out = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of tasks) {
      if (!out.has(t.id) && t.dependsOn.some((d) => d === id || out.has(d))) {
        out.add(t.id);
        grew = true;
      }
    }
  }
  return tasks.filter((t) => out.has(t.id));
}
