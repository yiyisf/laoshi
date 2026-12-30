// A system: several repositories that are changed together. What is known about them is one file,
// `.laoshi/system.json`, in the directory that holds the repositories; a draft of it is made from
// what the repositories themselves say. Branch habits differ from repository to repository, so each
// has its own rule for where work starts, and a rule that needs a choice is never guessed at.
import fs from "node:fs";
import path from "node:path";
import { samePath } from "./git.mjs";

export const FILE = path.join(".laoshi", "system.json");
/** By convention the repository beside the others that holds a project's documents, rules and scripts. */
export const SPECS = "project-specs";
const specsIn = (dir) => (fs.existsSync(path.join(dir, SPECS, ".git")) ? path.join(dir, SPECS) : null);
/** Where the map of the repositories in `root` is kept: with the project's documents when there are any. */
export const mapHome = (root) => specsIn(root) ?? root;
const KINDS = ["http", "library", "message", "database", "file"];
const text = (v, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const list = (v) => (Array.isArray(v) ? v : []).map((x) => text(x)).filter(Boolean).slice(0, 50);

/** The map in the engine's shape, or an error naming every problem. `dir` is what its paths are relative to. */
export function checkSystem(raw, dir) {
  const problems = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("系统地图要是一个 JSON 对象");
  const repos = {};
  const all = raw.branches ?? {};
  for (const [name, r] of Object.entries(raw.repos ?? {})) {
    if (!/^[A-Za-z0-9][\w.-]{0,60}$/.test(name)) problems.push(`仓库名“${name}”只能用字母、数字、点、下划线和连字符`);
    if (!text(r?.path)) {
      problems.push(`仓库 ${name} 没有写 path`);
      continue;
    }
    const b = { ...all, ...r.branches };
    if (r.deliver !== undefined && !["push", "merge"].includes(r.deliver)) problems.push(`仓库 ${name} 的 deliver 只能是 push 或 merge`);
    repos[name] = {
      name,
      path: path.resolve(dir, text(r.path)),
      role: text(r.role, 300),
      notes: text(r.notes, 8000),
      base: text(b.base, 200),
      work: text(b.work, 200),
      protected: list(b.protected),
      commit: text(r.commit ?? raw.commit, 200),
      deliver: r.deliver ?? "",
      provides: (Array.isArray(r.provides) ? r.provides : []).map((p) => ({ id: text(p?.id, 200), kind: KINDS.includes(p?.kind) ? p.kind : "file", file: text(p?.file, 500) })).filter((p) => p.id),
      consumes: (Array.isArray(r.consumes) ? r.consumes : []).map((c) => (typeof c === "string" ? { id: c.trim(), sure: true } : { id: text(c?.id, 200), sure: c?.sure !== false, why: text(c?.why, 300) })).filter((c) => c.id),
      checks: list(r.checks),
      taskChecks: list(r.taskChecks),
    };
    if (repos[name].commit && !repos[name].commit.includes("{title}")) problems.push(`仓库 ${name} 的 commit 要包含 {title}`);
  }
  if (!Object.keys(repos).length) problems.push("repos 里至少要有一个仓库");
  const dirs = Object.values(repos).map((r) => path.basename(r.path).toLowerCase());
  const twice = dirs.find((d, i) => dirs.indexOf(d) !== i);
  if (twice) problems.push(`有两个仓库的目录名都是 ${twice}，它们要并排放，目录名不能相同`);
  if (problems.length) throw new Error(`系统地图有问题：\n- ${problems.join("\n- ")}`);
  return { name: text(raw.name, 100) || path.basename(dir), dir, repos };
}

/** The system a directory belongs to: its own map, or the map next to the repository it is in. Null without one. */
export function findSystem(directory) {
  for (let dir = path.resolve(directory), i = 0; i < 4; i++, dir = path.dirname(dir)) {
    const [file, other] = [...new Set([mapHome(dir), dir])].map((d) => path.join(d, FILE)).filter((f) => fs.existsSync(f));
    if (!file) continue;
    // Opened inside the documents themselves, the repositories are still the ones beside them.
    const root = path.basename(dir) === SPECS ? path.dirname(dir) : dir;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      throw new Error(`${file} 读不出来：${e.message}。请先改正它`);
    }
    const home = path.dirname(path.dirname(file));
    const system = checkSystem(raw, home);
    return { ...system, name: text(raw.name, 100) || path.basename(root), root, file, ignored: other ?? null };
  }
  return null;
}

/** Git repositories directly inside a directory. */
export function childRepos(directory) {
  let entries = [];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {}
  return entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && fs.existsSync(path.join(directory, e.name, ".git"))).map((e) => path.join(directory, e.name));
}

/** Repositories by name for a chat's directory: from the map, else simply the ones lying there. */
export function reposOf(directory) {
  const system = findSystem(directory);
  if (system) return { system, repos: system.repos };
  const inside = childRepos(directory);
  const found = inside.length ? inside : fs.existsSync(path.join(directory, ".git")) ? childRepos(path.dirname(directory)) : [];
  if (!found.length) return { system: null, repos: {} };
  const dir = path.dirname(found[0]);
  return { system: null, repos: checkSystem({ repos: Object.fromEntries(found.filter((p) => /^[A-Za-z0-9][\w.-]{0,60}$/.test(path.basename(p))).map((p) => [path.basename(p), { path: p }])) }, dir).repos };
}

// ---- which branch work starts from

/** Numbers in a branch name, compared one by one: release/3.10 is after release/3.9, 20270105 after 20261220. */
export function newerBranch(a, b) {
  const [x, y] = [a, b].map((s) => (s.match(/\d+/g) ?? []).map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? -1) !== (y[i] ?? -1)) return (y[i] ?? -1) - (x[i] ?? -1);
  return a < b ? -1 : 1;
}
export const matches = (pattern, name) => new RegExp(`^${pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(name);

/**
 * Where work in a repository can start: `choice` when its rule names one branch, otherwise what
 * matches the rule (newest first) or the likely ones, for the person to choose from.
 */
export async function baseOf(git, repo) {
  const remote = await git.remoteOf(repo.path);
  const known = remote ? await git.remoteBranches(repo.path, remote) : { live: true, names: await git.localBranches(repo.path) };
  const at = await git.inspect(repo.path);
  const out = { remote, live: known.live, error: known.error, current: at?.branch ?? null, dirty: at?.dirty ?? 0, choice: null, options: [] };
  if (repo.base && !repo.base.includes("*")) return { ...out, choice: repo.base, exists: known.names.includes(repo.base) };
  if (repo.base) return { ...out, options: known.names.filter((n) => matches(repo.base, n)).sort(newerBranch).slice(0, 8) };
  const likely = [at?.branch, ...known.names.filter((n) => /^(develop|dev|main|master)$/.test(n)), ...known.names.filter((n) => /^(release|hotfix|version|v?\d)/i.test(n)).sort(newerBranch).slice(0, 4)];
  return { ...out, options: [...new Set(likely)].filter((n) => n && known.names.includes(n)).slice(0, 8) };
}

/**
 * Providers before those who use them, by the map and by which task waited for which. Where the two
 * disagree the tasks win: removing an interface goes the other way round. Repositories in a circle
 * keep the order they were given in.
 */
export function deliveryOrder(repos, tasks = []) {
  const by = new Map(repos.flatMap((r) => (r.provides ?? []).map((p) => [p.id, r.name])));
  const needs = new Map(repos.map((r) => [r.name, new Set((r.consumes ?? []).map((c) => by.get(c.id) ?? (repos.some((x) => x.name === c.id) ? c.id : null)).filter((n) => n && n !== r.name))]));
  const waits = tasks.filter((t) => t.status !== "cancelled").flatMap((t) => (t.dependsOn ?? []).map((d) => [t.repo, tasks.find((x) => x.id === d)?.repo])).filter(([a, b]) => a && b && a !== b);
  for (const [a, b] of waits) if (!waits.some(([x, y]) => x === b && y === a)) (needs.get(b).delete(a), needs.get(a).add(b));
  const out = [];
  const left = repos.map((r) => r.name);
  while (left.length) {
    const next = left.find((n) => [...needs.get(n)].every((d) => out.includes(d))) ?? left[0];
    out.push(next);
    left.splice(left.indexOf(next), 1);
  }
  return out;
}

// ---- a draft from what the repositories say

const tag = (xml, name) => new RegExp(`<${name}>\\s*([^<\\s]+)\\s*</${name}>`).exec(xml)?.[1] ?? null;
const read = (file) => {
  try {
    return fs.readFileSync(file, "utf8").slice(0, 2_000_000);
  } catch {
    return "";
  }
};

/** What one repository provides and what it refers to, from its build files, interface files and code. */
async function look(git, dir) {
  const provides = [];
  const refers = []; // { id, sure, why }
  for (const f of (await git.files(dir, ["pom.xml"])).slice(0, 200)) {
    const xml = read(path.join(dir, f)).replace(/<!--[\s\S]*?-->/g, "").replace(/<parent>[\s\S]*?<\/parent>/, (p) => (refers.push({ id: `${tag(p, "groupId")}:${tag(p, "artifactId")}`, sure: true, why: `${f} 的 parent` }), ""));
    const own = xml.replace(/<(dependencies|dependencyManagement|build|plugins|profiles|exclusions)>[\s\S]*<\/\1>/g, "");
    const group = tag(own, "groupId") ?? refers.at(-1)?.id.split(":")[0];
    if (tag(own, "artifactId")) provides.push({ id: `${group}:${tag(own, "artifactId")}`, kind: "library", file: f });
    for (const [, d] of xml.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) if (tag(d, "artifactId")) refers.push({ id: `${tag(d, "groupId")}:${tag(d, "artifactId")}`, sure: true, why: f });
  }
  for (const f of (await git.files(dir, ["package.json"])).slice(0, 100)) {
    try {
      const p = JSON.parse(read(path.join(dir, f)));
      if (p.name && !p.private) provides.push({ id: p.name, kind: "library", file: f });
      for (const id of Object.keys({ ...p.dependencies, ...p.devDependencies })) refers.push({ id, sure: true, why: f });
    } catch {}
  }
  for (const f of (await git.files(dir, ["go.mod"])).slice(0, 50)) {
    const mod = read(path.join(dir, f)).replace(/\/\/.*$/gm, "");
    const name = /^module\s+"?([^\s"]+)/m.exec(mod)?.[1];
    if (name) provides.push({ id: name, kind: "library", file: f });
    for (const [, id] of mod.matchAll(/^(?:require)?\s+([\w.-]+\.[\w.-]+\/\S+)\s+v\S+/gm)) refers.push({ id, sure: true, why: f });
  }
  for (const f of (await git.files(dir, ["*openapi*.y*ml", "*openapi*.json", "*swagger*.y*ml", "*swagger*.json"])).slice(0, 20)) provides.push({ id: `${path.basename(dir)}:${f}`, kind: "http", file: f });
  for (const f of (await git.files(dir, ["*.proto"])).slice(0, 50)) provides.push({ id: `${path.basename(dir)}:${f}`, kind: "http", file: f });
  const config = ["application*.yml", "application*.yaml", "application*.properties", "bootstrap*.yml", "bootstrap*.yaml", "bootstrap*.properties"];
  // The service's own name: `spring.application.name`, in either way of writing it.
  for (const f of (await git.files(dir, config)).slice(0, 60)) {
    const s = read(path.join(dir, f));
    const name = /^\s*spring\.application\.name\s*[=:]\s*["']?([\w.-]+)/m.exec(s)?.[1] ?? /^spring:\s*(?:#.*)?$[\s\S]*?^\s+application:\s*$\s+name:\s*["']?([\w.-]+)/m.exec(s)?.[1];
    if (name && !provides.some((p) => p.id === name)) provides.push({ id: name, kind: "http", file: f });
    // Only the database's name: the line may hold an address and a password.
    for (const [, db] of s.matchAll(/jdbc:\w+:(?:\w+:)?\/\/[^/\s"']+\/(\w+)/g)) refers.push({ id: `db:${db}`, kind: "database", sure: false, why: f });
  }
  for (const [f, line] of await git.grep(dir, "@FeignClient\\(", ["*.java", "*.kt"])) {
    const id = /(?:name|value|contextId)\s*=\s*"([\w.-]+)"/.exec(line)?.[1] ?? /@FeignClient\(\s*"([\w.-]+)"/.exec(line)?.[1];
    if (id) refers.push({ id, sure: false, why: `${f} 的 @FeignClient` });
  }
  for (const [f, line] of await git.grep(dir, "@(KafkaListener|RocketMQMessageListener|RabbitListener)\\(", ["*.java", "*.kt"])) for (const [, id] of line.matchAll(/(?:topics?|queues)\s*=\s*\{?\s*"([\w.:-]+)"/g)) refers.push({ id: `topic:${id}`, kind: "message", sure: false, why: `${f} 监听` });
  for (const [f, line] of await git.grep(dir, "(kafkaTemplate|rocketMQTemplate|rabbitTemplate)\\.\\w+\\(\\s*\"", ["*.java", "*.kt"])) {
    const id = /emplate\.\w+\(\s*"([\w.:-]+)"/.exec(line)?.[1];
    if (id) provides.push({ id: `topic:${id}`, kind: "message", file: f });
  }
  const once = (l) => [...new Map(l.map((x) => [x.id, x])).values()];
  return { provides: once(provides), refers: once(refers) };
}

/** A draft of the map for the repositories in a directory, and what the person should look at in it. */
export async function draftSystem(git, directory, existing = null, home = directory) {
  const dirs = childRepos(directory);
  if (!dirs.length) throw new Error(`${directory} 下面没有找到 git 仓库`);
  if (dirs.length > 60) throw new Error(`${directory} 下面有 ${dirs.length} 个仓库，太多了。请把一起改的那些写进地图，再逐步补充`);
  const seen = await Promise.all(dirs.map(async (d) => ({ dir: d, ...(await look(git, d)), at: await git.inspect(d) })));
  // A database has no owner in code: whoever shares one with another repository is tied to it.
  const known = new Map(seen.flatMap((s) => s.provides.map((p) => [p.id, s.dir])));
  // What a person already wrote stays: repositories from elsewhere, names of their own, what each holds.
  const repos = { ...existing?.repos };
  const notes = [];
  for (const s of seen) {
    const name = Object.keys(repos).find((n) => samePath(path.resolve(home, String(repos[n]?.path ?? n)), s.dir)) ?? path.basename(s.dir);
    const mine = repos[name] ?? {};
    const idOf = (c) => c?.id ?? c;
    if (!s.at) notes.push(`${name}：还没有提交，暂时不能参与`);
    const uses = s.refers.filter((r) => known.has(r.id) && !samePath(known.get(r.id), s.dir));
    const used = s.provides.filter((p) => p.kind !== "library" || seen.some((o) => o !== s && o.refers.some((r) => r.id === p.id)));
    const both = (had, found) => [...(had ?? []), ...found.filter((f) => !(had ?? []).some((h) => idOf(h) === idOf(f)))];
    const provides = both(mine.provides, used);
    const consumes = both(mine.consumes, uses.map((r) => (r.sure ? r.id : { id: r.id, sure: false, why: r.why })));
    repos[name] = {
      path: path.relative(home, s.dir).split(path.sep).join("/") || ".",
      ...(name === SPECS ? { role: "项目资料库：技术资料、业务文档、规范和脚本" } : {}),
      ...mine,
      ...(provides.length ? { provides } : {}),
      ...(consumes.length ? { consumes } : {}),
    };
  }
  for (const db of new Set(seen.flatMap((s) => s.refers.filter((r) => r.kind === "database").map((r) => r.id)))) {
    const users = seen.filter((s) => s.refers.some((r) => r.id === db)).map((s) => path.basename(s.dir));
    if (users.length > 1) notes.push(`${users.join("、")} 可能共用数据库 ${db.slice(3)}（推断）`);
  }
  const map = { ...(existing ?? {}), schema: 1, name: existing?.name ?? path.basename(path.resolve(directory)), repos };
  checkSystem(map, home);
  return { map, notes };
}

/** The map as it is written, with its paths as seen from `home`, where it is going to be kept. */
export function readMap(system, home) {
  if (!system) return null;
  const map = JSON.parse(fs.readFileSync(system.file, "utf8"));
  if (!samePath(system.dir, home)) for (const [name, r] of Object.entries(map.repos)) if (!path.isAbsolute(r.path)) map.repos[name] = { ...r, path: path.relative(home, path.resolve(system.dir, r.path)).split(path.sep).join("/") };
  return map;
}

export function saveSystem(directory, map) {
  checkSystem(map, directory);
  const file = path.join(directory, FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...map, schema: 1 }, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
  return file;
}
