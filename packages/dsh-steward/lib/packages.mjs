// Shared packages inside one change: a library changed in one repository has to reach the repositories
// that use it before anyone released it. Maven packages are installed into a local repository of the
// worktree that needs them, never into the person's own; a Go workspace file names the changed modules.
// Both live in a directory of the worktree that git ignores by itself: a check may write only there.
import fs from "node:fs";
import path from "node:path";

export const LENT = ".dsh-steward";
const tag = (xml, name) => new RegExp(`<${name}>\\s*([^<\\s]+)\\s*</${name}>`).exec(xml)?.[1] ?? null;
const text = (file) => {
  try {
    return fs.readFileSync(file, "utf8").slice(0, 2_000_000);
  } catch {
    return "";
  }
};
const posix = path.posix;

/** The packages the build files of a directory define: { kind, id, version, file, dir, refs: [{ id, why }] }. */
export async function modulesIn(git, root) {
  const out = [];
  for (const file of (await git.files(root, ["pom.xml"])).slice(0, 200)) {
    const refs = [];
    let above = {};
    const xml = text(path.join(root, file)).replace(/<!--[\s\S]*?-->/g, "").replace(/<parent>[\s\S]*?<\/parent>/, (p) => {
      above = { group: tag(p, "groupId"), version: tag(p, "version") };
      refs.push({ id: `${above.group}:${tag(p, "artifactId")}`, why: `${file} 的 parent` });
      return "";
    });
    const own = xml.replace(/<(dependencies|dependencyManagement|build|plugins|profiles|exclusions)>[\s\S]*<\/\1>/g, "");
    const group = tag(own, "groupId") ?? above.group;
    for (const [, d] of xml.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) if (tag(d, "artifactId")) refs.push({ id: `${tag(d, "groupId")?.replace(/^\$\{(project|pom)\.groupId\}$/, group)}:${tag(d, "artifactId")}`, why: file });
    const children = [...xml.matchAll(/<module>\s*([^<\s]+)\s*<\/module>/g)].map(([, m]) => posix.join(posix.dirname(file), m)).map((m) => (m.endsWith(".xml") ? m : posix.join(m, "pom.xml")));
    out.push({ kind: "maven", id: tag(own, "artifactId") ? `${group}:${tag(own, "artifactId")}` : null, version: tag(own, "version") ?? above.version ?? null, file, dir: posix.dirname(file), refs, children });
  }
  for (const file of (await git.files(root, ["package.json"])).slice(0, 100)) {
    try {
      const p = JSON.parse(text(path.join(root, file)));
      out.push({ kind: "npm", id: p.name && !p.private ? p.name : null, version: p.version ?? null, file, dir: posix.dirname(file), refs: Object.keys({ ...p.dependencies, ...p.devDependencies }).map((id) => ({ id, why: file })) });
    } catch {}
  }
  for (const file of (await git.files(root, ["go.mod"])).slice(0, 50)) {
    const mod = text(path.join(root, file)).replace(/\/\/.*$/gm, "");
    out.push({
      kind: "go", id: /^module\s+"?([^\s"]+)/m.exec(mod)?.[1] ?? null, version: null, go: /^go\s+(\d[\w.]*)/m.exec(mod)?.[1] ?? "1.18", file, dir: posix.dirname(file),
      refs: [...mod.matchAll(/^(?:require)?\s+([\w.-]+\.[\w.-]+\/\S+)\s+v\S+/gm)].map(([, id]) => ({ id, why: file })),
    });
  }
  return out;
}

/** Marks the packages that files of a change belong to: each file counts for the nearest build file above it. */
export function markTouched(modules, files) {
  for (const kind of new Set(modules.map((m) => m.kind))) {
    const of = modules.filter((m) => m.kind === kind).sort((a, b) => b.dir.length - a.dir.length);
    for (const f of files) {
      const m = of.find((x) => x.dir === "." || f.startsWith(`${x.dir}/`));
      if (m) m.touched = true;
    }
  }
  return modules;
}

/**
 * The changed packages from elsewhere that `roots` need, directly or through others, each after what
 * it needs itself. By package, not by repository: two services often use each other's API package.
 * `all`: every package of the change, with the name of its `repo`.
 */
export function neededBy(roots, all) {
  const by = new Map(all.filter((m) => m.id).map((m) => [`${m.kind} ${m.id}`, m]));
  const own = new Set(roots.map((r) => `${r.kind} ${r.id}`));
  const seen = new Set();
  const out = [];
  const visit = (m, from) => {
    for (const { id } of m.refs) {
      const key = `${m.kind} ${id}`;
      const next = by.get(key);
      if (!next || seen.has(key) || (from && own.has(key))) continue;
      seen.add(key);
      visit(next, false);
      if (next.touched) out.push(next);
    }
  };
  for (const r of roots) visit(r, true);
  return out;
}

/** How to install one Maven package: the build that contains it, and only what it needs from there. */
export function installCommand(m, modules, mvn) {
  const poms = modules.filter((x) => x.kind === "maven");
  const reach = (p, seen = new Set()) => {
    if (seen.has(p.file)) return seen;
    seen.add(p.file);
    for (const c of p.children) {
      const child = poms.find((x) => x.file === c);
      if (child) reach(child, seen);
    }
    return seen;
  };
  const top = poms.filter((p) => reach(p).has(m.file)).sort((a, b) => a.dir.length - b.dir.length || (a.dir === "." ? -1 : 1))[0] ?? m;
  const q = (s) => (/^[\w./-]+$/.test(s) ? s : `"${s.replace(/["$`\\%]/g, "")}"`);
  const inside = posix.relative(top.dir, m.dir);
  return `${mvn} -q -B -DskipTests${top.file === "pom.xml" ? "" : ` -f ${q(top.file)}`}${inside ? ` -pl ${q(inside)} -am` : top.children.length ? " -N" : ""} install`;
}

/** The person's own local repository, from what `mvn -X validate` says: settings files and wrappers are already applied. */
export const localRepository = (output) => /Using local repository at (.+?)\s*$/m.exec(output)?.[1] ?? /LocalRepositoryManager with priority \S+ for (.+?)\s*$/m.exec(output)?.[1] ?? null;

/**
 * Maven's settings for one worktree: writes go to its own repository, and what is not there is read
 * from the person's (Maven 3.9; older ones ignore the second setting and download it again).
 */
export function mavenOptions(own, personal, { before = process.env.MAVEN_OPTS, platform = process.platform } = {}) {
  const opts = [`-Dmaven.repo.local=${own}`, ...(personal ? [`-Dmaven.repo.local.tail=${personal}`] : [])];
  // Maven's start script splits this variable at spaces; only cmd.exe leaves quotes for Java to read.
  if (platform !== "win32" && opts.some((o) => /\s/.test(o))) throw new Error(`Maven 的本地仓库路径里不能有空格：${own}${personal ? `，${personal}` : ""}`);
  return [before, ...opts.map((o) => (/\s/.test(o) ? `"${o}"` : o))].filter(Boolean).join(" ");
}

const newer = (a, b) => a.localeCompare(b, "en", { numeric: true }) >= 0;
/** A Go workspace over these module directories. */
export const goWork = (modules) => `go ${modules.map((m) => m.go).reduce((a, b) => (newer(a, b) ? a : b))}\n\nuse (\n${[...new Set(modules.map((m) => m.at))].map((d) => `\t${JSON.stringify(d.split(path.sep).join("/"))}\n`).join("")})\n`;

/** The directory in a worktree for what is lent to it. Git ignores it without the project saying so. */
export function lentDir(tree) {
  const dir = path.join(tree, LENT);
  // A worker could have put a link here; nothing may be written through one.
  if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(dir);
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, ".gitignore");
  fs.rmSync(ignore, { force: true });
  fs.writeFileSync(ignore, "*\n");
  return dir;
}

/** Removes every link inside a directory, without following any. */
export function dropLinks(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) fs.unlinkSync(p);
    else if (e.isDirectory()) dropLinks(p);
  }
}
