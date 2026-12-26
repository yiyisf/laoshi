// Versions of laoshi on this machine (ADR 0009). Plain Node.js without dependencies: the
// installer, the updater and the commands share it (the engine through versions.d.mts).
//
//   <install root>/versions/<version>/node_modules/@yiyi_zhang/laoshi   one installed version
//   <install root>/install.json                                         "root": the version in use
//   <install root>/versions/<version>/.users/<pid>                      processes running from it
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** Writes through a temporary file, so a reader never sees half of it. */
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(v ?? "").trim());
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : null } : null;
}

/** a > b in semver order (prereleases before their release); false when either is not a version. */
export function newer(a, b) {
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return false;
  for (let i = 0; i < 3; i += 1) if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i];
  if (!pa.pre || !pb.pre) return !pa.pre && Boolean(pb.pre);
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i += 1) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === y) continue;
    if (x === undefined) return false;
    if (y === undefined) return true;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) > Number(y);
    if (nx !== ny) return ny;
    return x > y;
  }
  return false;
}

/** Minimal "x.y.z satisfies '>=a.b.c <d.e.f'" for the ranges laoshi declares (prerelease tags are ignored). */
export function satisfies(version, range) {
  const nums = (v) => v.replace(/^v/, "").split(/[-+]/)[0].split(".").map((n) => Number(n) || 0);
  const cmp = (a, b) => {
    for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
    return 0;
  };
  const v = nums(version);
  return range
    .trim()
    .split(/\s+/)
    .every((part) => {
      const match = /^(>=|<=|>|<|=)?(.+)$/.exec(part);
      if (!match) return false;
      const c = cmp(v, nums(match[2]));
      switch (match[1] ?? "=") {
        case ">=":
          return c >= 0;
        case "<=":
          return c <= 0;
        case ">":
          return c > 0;
        case "<":
          return c < 0;
        default:
          return c === 0;
      }
    });
}

/** The directory a program was installed under with npm: <root>/npm/… or <root>/versions/<v>/…; null elsewhere. */
export function rootOfProgram(kitRoot) {
  return /^(.*)[\\/](?:npm[\\/](?:lib[\\/])?|versions[\\/][^\\/]+[\\/])node_modules[\\/]/.exec(kitRoot)?.[1] ?? null;
}

/** The install root this program belongs to by its place on disk, when that has an install-level config. */
export function programHome(kitRoot) {
  const root = rootOfProgram(kitRoot);
  return root && fs.existsSync(path.join(root, "config.json")) ? root : null;
}

/** The install root (same order as engine/src/locations.ts homeOf). */
export function homeFor(kitRoot, env = process.env) {
  const named = env.LAOSHI_HOME?.trim() || env.REQ_KIT_HOME?.trim();
  if (named) return path.resolve(named);
  const own = programHome(kitRoot);
  if (own) return own;
  const preferred = path.join(os.homedir(), ".laoshi");
  const legacy = path.join(os.homedir(), ".req-kit");
  return !fs.existsSync(preferred) && fs.existsSync(path.join(legacy, "config.json")) ? legacy : preferred;
}

export const versionsDir = (home) => path.join(home, "versions");
const same = (a, b) => {
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
};
export const samePath = same;

/** <install root>/versions/<v> when this program is one of the side-by-side versions, else null. */
export function versionDirOf(kitRoot) {
  return /^(.*[\\/]versions[\\/][^\\/]+)[\\/]node_modules[\\/]/.exec(kitRoot)?.[1] ?? null;
}

/** The version in use: its program directory and version; null when nothing usable is recorded. */
export function currentInstall(home) {
  const record = readJson(path.join(home, "install.json"));
  if (typeof record?.root !== "string") return null;
  const version = readJson(path.join(record.root, "package.json"))?.version;
  return version ? { root: record.root, version } : null;
}

/** A process exists (Linux: and is not a zombie). */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    return error?.code === "EPERM";
  }
  if (process.platform !== "linux") return true;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return !stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z");
  } catch {
    return false;
  }
}

/** Records that this process runs from a side-by-side version, so cleaning up leaves the version alone. */
export function markInUse(kitRoot) {
  const dir = versionDirOf(kitRoot);
  if (!dir) return;
  const file = path.join(dir, ".users", String(process.pid));
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, new Date().toISOString());
    process.on("exit", () => fs.rmSync(file, { force: true }));
  } catch {
    // A read-only install root: nothing cleans it up either.
  }
}

/** Live processes running from a version directory; forgets the ones that are gone. */
export function usersOf(versionDir) {
  const dir = path.join(versionDir, ".users");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).map(Number).filter((pid) => {
    if (pidAlive(pid)) return true;
    fs.rmSync(path.join(dir, String(pid)), { force: true });
    return false;
  });
}

/**
 * The `laoshi` command npm put on PATH belongs to the copy that was installed first; updates go
 * into versions/. Runs the same command with the version in use, and exits. Returns when this copy
 * is the one to run: it is in use, a source checkout, or a side-by-side version called by its path
 * (a chat or pipeline that started with it stays on it).
 */
export function forwardToCurrent(kitRoot, script, argv, env = process.env) {
  if (env.LAOSHI_NO_FORWARD || versionDirOf(kitRoot) || fs.existsSync(path.join(kitRoot, ".git")) || kitRoot.split(/[\\/]/).includes("_npx")) return;
  const home = homeFor(kitRoot, env);
  const current = currentInstall(home);
  if (!current || !versionDirOf(current.root) || same(current.root, kitRoot)) return;
  const target = path.join(current.root, "bin", script);
  if (!fs.existsSync(target)) return;
  // Back on a version from before `laoshi update`: this copy still knows how to leave it.
  if (["update", "upgrade"].includes(argv[0]) && !fs.existsSync(path.join(current.root, "bin", "update.mjs"))) return;
  // The target is in versions/, so it never forwards again: nothing to mark in the environment.
  const r = spawnSync(process.execPath, [target, ...argv], { stdio: "inherit", windowsHide: true, env });
  process.exit(r.status ?? 1);
}
