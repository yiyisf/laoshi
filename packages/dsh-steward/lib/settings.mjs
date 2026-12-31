// Settings, in layers: built in < the profile's plugin config (what an administrator hands out) <
// what was changed on the page (settings.json, this machine). A repository may add its own checks
// and conventions in `.steward.json`, shared through git like any other file.
import fs from "node:fs";
import path from "node:path";
import { DEFAULTS } from "./engine.mjs";
import { samePath } from "./git.mjs";
import { DEFAULT_ROLES, resolveRoles } from "./roles.mjs";

const number = (group, label, hint, min, max) => ({ group, label, hint, type: "number", min, max });
/** Every setting the page shows, in its order. `roles` and `projects` have forms of their own. */
export const FIELDS = {
  concurrency: number("并行", "每个对话同时工作的 agent", "同一个对话里安排的任务共用", 1, 16),
  maxAgents: number("并行", "全部对话合计", "按这台机器和模型额度能承受的来定", 1, 64),
  maxRounds: number("验收", "一个任务最多做几轮", "检查或评审不通过会退回重做，用完仍不通过就停下来问你", 1, 10),
  taskTimeoutMinutes: number("验收", "一轮预计最长时间（分钟）", "超过后只要还在进展就不停，只告诉你一声；到 4 倍时请它先交付已有的结果", 1, 1440),
  stallMinutes: number("验收", "多久没有动静算卡住（分钟）", "停下后接着原来的会话再做；命令运行中按上面的时间算，等你批准的时间不算", 1, 1440),
  checkTimeoutMinutes: number("验收", "每条检查命令最长时间（分钟）", "", 1, 240),
  configDir: { group: "验收", label: "本机配置目录", hint: "几个仓库共用的、不提交的开发环境配置放在哪里（完整路径）。启动服务做联合检查时，先在仓库目录里找，再到这里找；没有就留空", type: "text" },
  baseline: { group: "验收", label: "开始前试跑检查", hint: "在没改过的代码上先跑一遍项目的检查，早点发现环境问题和原来就没通过的检查；检查很慢时可以关掉", type: "boolean" },
  reuseSessions: { group: "用量与归档", label: "返工时接着原来的会话做", hint: "执行者和评审记得上一轮看过什么，不用从头再读一遍；关掉后每一轮都是新会话", type: "boolean" },
  notes: { group: "用量与归档", label: "记住查清的情况", hint: "执行者交代在哪个文件查到了什么，之后的任务直接用；文件一改，对应的记录就不再使用。只存在这台机器上", type: "boolean" },
  tokenBudget: number("用量与归档", "每份任务单的 token 上限", "不含命中缓存的部分。超过就暂停，问你要不要继续；0 为不限", 0, 1e10),
  autoArchiveDays: number("用量与归档", "结束多少天后自动归档", "0 为不自动归档", 0, 3650),
  laoshi: { group: "配合", label: "和 laoshi 配合", hint: "安装了 laoshi 的 dsh 插件时，在这里一起显示需求", type: "boolean" },
};
const DEFAULT = { ...Object.fromEntries(Object.keys(FIELDS).map((k) => [k, DEFAULTS[k]])), laoshi: true, roles: {}, projects: {}, workerPreset: "standard", links: DEFAULTS.links };
const ROLE_KEYS = ["name", "notes", "writes", "provider", "model", "reasoningEffort", "preset"];

const lines = (v) => (Array.isArray(v) ? v : String(v ?? "").split("\n")).map((x) => String(x).trim()).filter(Boolean).slice(0, 20);

function project(id, v) {
  const p = typeof v === "string" ? { path: v } : (v ?? {});
  if (!p.path || !path.isAbsolute(String(p.path))) throw new Error(`项目 ${id} 要写完整的目录路径`);
  return { path: path.resolve(String(p.path)), notes: String(p.notes ?? "").trim().slice(0, 8000), checks: lines(p.checks), taskChecks: lines(p.taskChecks) };
}
const mapValues = (o, f) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, f(k, v)]));

/** Checked values, or an error that says what to correct. */
export function validate(input) {
  const out = {};
  for (const [key, v] of Object.entries(input ?? {})) {
    const f = FIELDS[key];
    if (f?.type === "number") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < f.min || v > f.max) throw new Error(`“${f.label}”要填 ${f.min} 到 ${f.max} 之间的整数`);
      out[key] = v;
    } else if (f?.type === "text") {
      out[key] = String(v ?? "").trim();
      if (out[key] && !path.isAbsolute(out[key])) throw new Error(`“${f.label}”要写完整的目录路径`);
    } else if (f?.type === "boolean") out[key] = Boolean(v);
    else if (key === "roles") {
      out.roles = mapValues(v, (id, r) => {
        if (!/^[a-z][a-z0-9-]{0,30}$/.test(id)) throw new Error(`角色 id“${id}”只能用小写字母、数字和连字符，以字母开头`);
        return Object.fromEntries(ROLE_KEYS.filter((k) => r?.[k] !== undefined).map((k) => [k, k === "writes" ? Boolean(r[k]) : String(r[k]).trim().slice(0, 2000)]));
      });
      resolveRoles(out.roles);
    } else if (key === "projects") {
      out.projects = mapValues(v, (id, p) => {
        if (!id.trim()) throw new Error("项目要有名称");
        return project(id, p);
      });
    } else throw new Error(`没有名为 ${key} 的设置`);
  }
  return out;
}

export function createSettings({ file, config = {}, log = () => {} }) {
  let mine = {};
  let damaged = false;
  try {
    mine = validate(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (e) {
    if (e?.code !== "ENOENT") {
      damaged = true;
      log({ settingsIgnored: String(e?.message ?? e) });
    }
  }
  /** Only what differs from below, so that a later change by the administrator still gets through. */
  const ownRoles = (roles) => {
    const below = resolveRoles(given.roles);
    const out = {};
    for (const [id, r] of Object.entries(roles)) {
      const b = below[id];
      const same = (k) => (b?.[k] ?? "") === r[k];
      const model = ["provider", "model", "reasoningEffort"];
      const kept = Object.fromEntries(Object.entries(r).filter(([k]) => (model.includes(k) ? model.some((x) => r[x] !== undefined && (b?.model?.[x] ?? "") !== r[x]) : !same(k))));
      if (!b || Object.keys(kept).length) out[id] = b ? kept : r;
    }
    return out;
  };
  const listeners = new Set();
  const given = Object.fromEntries(Object.entries(config).filter(([, v]) => v !== undefined));
  const api = {
    get damaged() {
      return damaged;
    },
    /** What applies now. */
    get value() {
      const roles = {};
      for (const id of new Set([...Object.keys(given.roles ?? {}), ...Object.keys(mine.roles ?? {})])) roles[id] = { ...given.roles?.[id], ...mine.roles?.[id] };
      return { ...DEFAULT, ...given, ...mine, roles: resolveRoles(roles), projects: mapValues(mine.projects ?? given.projects, project) };
    },
    /** For the page: every setting with where its value comes from. */
    describe() {
      const v = api.value;
      const source = (k) => (k in mine ? "mine" : k in given ? "profile" : "default");
      return {
        fields: Object.entries(FIELDS).map(([key, f]) => ({ key, ...f, value: f.type === "boolean" ? v[key] !== false : v[key], source: source(key), inherited: key in given ? given[key] : DEFAULT[key] })),
        roles: Object.entries(v.roles).map(([id, r]) => ({ id, name: r.name, notes: r.notes, writes: r.writes, internal: Boolean(r.internal), builtin: id in DEFAULT_ROLES, fromProfile: Boolean(given.roles?.[id]), provider: r.model?.provider ?? "", model: r.model?.model ?? "", reasoningEffort: r.model?.reasoningEffort ?? "", changed: Boolean(mine.roles?.[id]) })),
        projects: Object.entries(v.projects).map(([id, p]) => ({ id, ...p })),
        projectsSource: source("projects"),
        file,
        damaged,
      };
    },
    /** `set` replaces these settings, `unset` goes back to what lies underneath. */
    change({ set = {}, unset = [] }) {
      const next = { ...mine, ...validate(set) };
      if (next.roles) next.roles = ownRoles(next.roles);
      for (const k of unset) delete next[k];
      validate(next);
      if (damaged) fs.renameSync(file, `${file}.bad`); // keep what could not be read
      damaged = false;
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
      mine = next;
      for (const fn of listeners) fn(api.value);
    },
    /** What one person set up, for another to import. */
    export: () => structuredClone(mine),
    onChange: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
  };
  return api;
}

/** What is known about a directory: the project registered for it, and the repository's own file. */
export function projectOf(directory, projects) {
  const at = path.resolve(directory);
  const [name, known] = Object.entries(projects).find(([, p]) => samePath(p.path, at)) ?? [path.basename(at), null];
  let own = {};
  try {
    own = JSON.parse(fs.readFileSync(path.join(at, ".steward.json"), "utf8"));
  } catch (e) {
    if (e?.code !== "ENOENT") throw new Error(`${path.join(at, ".steward.json")} 读不出来：${e.message}。请先改正它`);
  }
  const both = (k) => [...new Set([...lines(own[k]), ...(known?.[k] ?? [])])];
  return { name, notes: [String(own.notes ?? "").trim().slice(0, 8000), known?.notes].filter(Boolean).join("\n\n"), checks: both("checks"), taskChecks: both("taskChecks") };
}
