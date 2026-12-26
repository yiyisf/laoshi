#!/usr/bin/env node
// Keeping laoshi up to date (ADR 0009). laoshi's version leads: the skills and the platforms'
// plugins ship inside it, and its own `laoshi install` puts them in place.
//
//   laoshi update [status] | check | now | rollback | on | notify | off
//   laoshi upgrade [version | tag] [--registry <url>] [laoshi install's options]
//
// Every version lives in its own directory (<install root>/versions/<version>); switching runs the
// new version's installer, which records it in install.json. What runs from another version keeps
// its files. A version that does not start, or that breaks a plugin that was running, is switched back.
//
// Automatic: commands people run, and `laoshi api watchdog` (Paseo's plugin, every five minutes) and
// the dsh plugin's timer, call maybeStartUpdate(); when a check is due it starts `update.mjs --auto`
// as a process of its own, because the plugin that asked is reloaded by the update.
//
// <install root>/update.json: the last check and update; logs/update.log: what automatic runs did.
// LAOSHI_UPDATE=auto|notify|off wins over the configuration. Tests: LAOSHI_NPM (npm.mjs).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv, npm as runNpm, run, WINDOWS } from "./npm.mjs";
import { currentInstall, homeFor, markInUse, newer, pidAlive, readJson, samePath, satisfies, usersOf, versionDirOf, versionsDir, writeJson } from "./versions.mjs";

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = JSON.parse(fs.readFileSync(path.join(KIT, "package.json"), "utf8"));
const HOUR = 3_600_000;
const CHECK_EVERY = 24 * HOUR;
const RETRY_AFTER = 4 * HOUR;
/** A version no longer in use keeps its files this long: chats that loaded its skills may still read them. */
const RETIRED_KEEP = 14 * 24 * HOUR;
const MODES = ["auto", "notify", "off"];
const DEFAULTS = { mode: "auto", channel: "latest", delayHours: 24 };

class Stop extends Error {}
const die = (text) => {
  throw new Stop(text);
};
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const stateFile = (home) => path.join(home, "update.json");
export const readState = (home) => readJson(stateFile(home)) ?? {};
const saveState = (home, patch) => writeJson(stateFile(home), { ...readState(home), schema: 1, ...patch });
const programIn = (dir) => path.join(dir, "node_modules", ...PKG.name.split("/"));
const installedPlatforms = (home) => {
  const record = readJson(path.join(home, "install.json"));
  return isObj(record?.platforms) ? Object.keys(record.platforms) : typeof record?.platform === "string" ? [record.platform] : [];
};

// ---- settings and whether this installation updates itself

/** The install-level config and the team file it names, in the order the engine applies them. */
function configFiles(home) {
  const config = readJson(path.join(home, "config.json"));
  const team = typeof config?.teamConfig === "string" ? readJson(path.resolve(home, config.teamConfig)) : null;
  return [config, team].filter(isObj);
}

export function settingsOf(home, env = process.env) {
  const s = Object.assign({}, DEFAULTS, ...configFiles(home).map((c) => (isObj(c.update) ? c.update : {})));
  const forced = env.LAOSHI_UPDATE?.trim();
  if (forced) s.mode = forced;
  // A setting that cannot be read never means "install by itself".
  if (!MODES.includes(s.mode)) s.mode = "notify";
  if (s.channel !== "beta") s.channel = "latest";
  if (typeof s.delayHours !== "number" || !(s.delayHours >= 0)) s.delayHours = DEFAULTS.delayHours;
  return s;
}

/** Why the version in use does not update itself, or null when it does. */
export function notUpdatable(home) {
  const current = currentInstall(home);
  if (!current) return "还没有安装（没有 install.json）";
  if (fs.existsSync(path.join(current.root, ".git"))) return "正在使用源码目录";
  if (fs.existsSync(path.join(current.root, "BUILD.txt"))) return "用离线安装包安装，请用新的离线安装包升级";
  if (installedPlatforms(home).includes("mogao")) return "摸高上的版本由专家包决定，请更换专家包";
  return null;
}

/** Starts a check in the background when one is due. Never fails and never waits. */
export function maybeStartUpdate(kitRoot, env = process.env) {
  try {
    if (env.CI || env.LAOSHI_UPDATE === "off") return false;
    const home = homeFor(kitRoot, env);
    const state = readState(home);
    if (state.status !== "switching" && state.nextCheckAt && Date.parse(state.nextCheckAt) > Date.now()) return false;
    if (notUpdatable(home) || settingsOf(home, env).mode === "off") return false;
    const script = path.join(currentInstall(home).root, "bin", "update.mjs");
    if (!fs.existsSync(script)) return false;
    const child = spawn(process.execPath, [script, "--auto"], { cwd: home, detached: true, stdio: "ignore", windowsHide: true, env: { ...env, LAOSHI_HOME: home } });
    child.on("error", () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** What an update has to tell the person, once: printed to stderr after a command. */
export function showNotice(kitRoot, env = process.env) {
  try {
    // Only the command the person ran says it, not one whose output another command reads.
    if (env.LAOSHI_NO_NOTICE) return;
    const home = homeFor(kitRoot, env);
    const { notice } = readState(home);
    if (!notice) return;
    console.error(`\n${notice}`);
    saveState(home, { notice: null });
  } catch {
    // Telling it is best effort.
  }
}

function dshHomeOf(home) {
  const configured = readJson(path.join(home, "config.json"))?.platform?.dsh?.home;
  return path.resolve(typeof configured === "string" && configured ? configured : (process.env.DSH_HOME ?? path.join(os.homedir(), ".dsh")));
}

/** The plugin a running dsh has loaded (written by the plugin itself), or null. */
function runningDshPlugin(home) {
  const info = readJson(path.join(dshHomeOf(home), "laoshi", "plugin.json"));
  return info && pidAlive(info.pid) ? info : null;
}

/** For `laoshi doctor`, `laoshi api version` and the plugins. */
export function updateSummary(home) {
  const state = readState(home);
  const settings = settingsOf(home);
  const current = currentInstall(home);
  const dsh = installedPlatforms(home).includes("dsh") ? runningDshPlugin(home) : null;
  return {
    mode: settings.mode,
    channel: settings.channel,
    unavailable: notUpdatable(home),
    checkedAt: state.checkedAt ?? null,
    latest: state.latest ?? null,
    status: state.status ?? null,
    message: state.message ?? null,
    updatedAt: state.updatedAt ?? null,
    restart: dsh && current && dsh.version !== current.version ? [`dsh 还在运行旧版插件（${dsh.version}），重启 dsh 后换成 ${current.version}`] : [],
  };
}

// ---- which version

const npmEnv = { value: undefined };
/** npm runs in the install root, so that a project's own .npmrc never decides where laoshi comes from. */
const npm = (home, args, options = {}) => runNpm(args, { cwd: home, env: npmEnv.value ?? childEnv(null), ...options });

function npmJson(home, args) {
  const r = npm(home, ["view", ...args, "--json"], { timeout: 120_000 });
  if (r.status !== 0) die(`npm 源上查不到（${(r.stderr || r.stdout).trim().split("\n").find((l) => /\bE[A-Z0-9]{3,}\b/.test(l))?.replace(/^npm (error|ERR!)\s*/, "") ?? "网络不通或超时"}）`);
  try {
    const value = JSON.parse(r.stdout);
    return Array.isArray(value) ? value.at(-1) : value;
  } catch {
    return die("npm 源的回答读不懂");
  }
}

function manifestOf(home, wanted) {
  const m = npmJson(home, [`${PKG.name}@${wanted}`, "version", "engines", "reqKit", "laoshiUpdate", "deprecated", "time"]);
  // A single field that exists comes back as its bare value.
  const manifest = isObj(m) ? m : { version: m };
  if (typeof manifest.version !== "string") die(`npm 源上没有 ${PKG.name}@${wanted}。镜像可能还没有同步这个版本`);
  return { ...manifest, publishedAt: manifest.time?.[manifest.version] ?? null };
}

/** The newest version of the channel; on beta, a release newer than the last beta counts too. */
function newest(home, channel) {
  const tags = npmJson(home, [PKG.name, "dist-tags"]);
  const { latest, beta } = isObj(tags?.["dist-tags"]) ? tags["dist-tags"] : (tags ?? {});
  if (!latest) die("npm 源没有给出最新版本");
  return channel === "beta" && beta && newer(beta, latest) ? beta : latest;
}

function platformVersion(id) {
  let cmd = null;
  if (id === "paseo") cmd = process.env.LAOSHI_PASEO_BIN ?? (WINDOWS ? "paseo.cmd" : "paseo");
  else if (id === "dsh") cmd = WINDOWS ? "dsh.cmd" : "dsh";
  if (!cmd) return null;
  const r = run(cmd, ["--version"], { env: process.env, timeout: 30_000 });
  return r.status === 0 ? (/\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(r.stdout)?.[1] ?? null) : null;
}

/** requiredVersion of the install-level and team config, and of the projects with requirements on this machine. */
function requiredVersions(home) {
  const found = configFiles(home).map((c) => ({ range: c.requiredVersion, where: "本机或团队配置" }));
  const index = path.join(home, "index");
  const repos = new Set();
  for (const f of fs.existsSync(index) ? fs.readdirSync(index) : []) {
    const e = f.endsWith(".json") ? readJson(path.join(index, f)) : null;
    const repo = e?.sourceRepo || e?.repo;
    if (typeof repo === "string") repos.add(repo);
  }
  for (const repo of repos) {
    const c = readJson(path.join(repo, ".laoshi.json")) ?? readJson(path.join(repo, ".requirement-pipeline.json"));
    found.push({ range: c?.requiredVersion, where: `项目 ${path.basename(repo)}` });
  }
  return found.filter((r) => typeof r.range === "string" && r.range.trim());
}

/** Why this machine must not move to a version, or null. What the current version already misses does not count. */
function incompatible(home, manifest, current) {
  const node = manifest.engines?.node;
  if (typeof node === "string" && !satisfies(process.versions.node, node)) return `需要 Node.js ${node}，当前是 ${process.versions.node}`;
  const now = readJson(path.join(current.root, "package.json"))?.reqKit ?? {};
  for (const id of installedPlatforms(home)) {
    const range = manifest.reqKit?.[id];
    const version = typeof range === "string" ? platformVersion(id) : null;
    if (version && !satisfies(version, range) && (typeof now[id] !== "string" || satisfies(version, now[id]))) return `不支持本机的 ${id} ${version}（需要 ${range}）`;
  }
  for (const { range, where } of requiredVersions(home)) {
    if (!satisfies(manifest.version, range) && satisfies(current.version, range)) return `${where}要求 laoshi ${range}`;
  }
  return null;
}

/** Whether to install a version without asking: { ok } or { status, message }. */
function mayInstall(home, manifest, current, settings) {
  const v = manifest.version;
  const state = readState(home);
  if (state.hold && !newer(v, state.hold)) return { status: "held", message: `${v} 不会自动安装（${state.holdReason ?? "已跳过"}）；要装它：laoshi upgrade ${v}` };
  if (manifest.deprecated) return { status: "blocked", message: `${v} 已被发布者标为不建议使用` };
  if (manifest.laoshiUpdate?.auto === false) return { status: "blocked", message: `${v} 需要人工升级，请先看更新说明，再运行 laoshi upgrade ${v}` };
  const mine = PKG.laoshiUpdate?.stateVersion;
  if (manifest.laoshiUpdate?.stateVersion !== mine) return { status: "blocked", message: `${v} 的需求状态格式不同，需要人工升级：laoshi upgrade ${v}` };
  const problem = incompatible(home, manifest, current);
  if (problem) return { status: "blocked", message: `${v} 暂不能自动安装：${problem}` };
  // A mirror may not say when a version was published: count from when this machine first saw it.
  const since = Date.parse(manifest.publishedAt ?? (state.latest === v ? state.seenAt : null) ?? new Date().toISOString());
  const readyAt = since + settings.delayHours * HOUR;
  if (readyAt > Date.now()) return { status: "waiting", message: `${v} 发布还不满 ${settings.delayHours} 小时，之后自动安装`, readyAt };
  return { ok: true };
}

// ---- installing and switching

function takeLock(home) {
  const file = path.join(home, "update.lock");
  fs.mkdirSync(home, { recursive: true });
  for (let i = 0; i < 2; i += 1) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: "wx" });
      return () => fs.rmSync(file, { force: true });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const holder = readJson(file);
      // A lock without a readable holder is being written right now, unless it is old.
      const stale = holder ? !pidAlive(holder.pid) : Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) > 60_000;
      if (!stale) return null;
      // Another process may be replacing the same stale lock: take it away by renaming, and put it
      // back when it turns out to be that process's new one.
      const taken = `${file}.${process.pid}`;
      try {
        fs.renameSync(file, taken);
      } catch {
        return null;
      }
      const got = readJson(taken);
      if (got && got.pid !== holder?.pid && pidAlive(got.pid)) {
        fs.renameSync(taken, file);
        return null;
      }
      fs.rmSync(taken, { force: true });
    }
  }
  return null;
}

const childOf = (home) => ({ ...process.env, LAOSHI_HOME: home, LAOSHI_NO_FORWARD: "1", LAOSHI_UPDATE: "off" });

/** The program in `root` starts, and is the version it should be. Returns the problem, or null. */
function selfCheck(home, root, version) {
  const r = spawnSync(process.execPath, [path.join(root, "bin", "req.mjs"), "api", "version"], { encoding: "utf8", env: childOf(home), cwd: home, timeout: 120_000, windowsHide: true });
  try {
    if (JSON.parse(r.stdout.trim().split("\n").at(-1)).data.kitVersion === version) return null;
  } catch {
    // Reported below.
  }
  return `新版本不能正常启动：${(r.stderr || r.stdout || r.error?.message || "没有输出").trim().split("\n").slice(-3).join(" ")}`;
}

/** Antivirus software on Windows may hold new files for a moment. */
function rename(from, to) {
  for (let i = 0; ; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      if (i >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(error?.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}

/** Puts a version into versions/<version>, checked, without touching the one in use. */
function download(home, spec, version, io) {
  const base = versionsDir(home);
  if (version) {
    const root = programIn(path.join(base, version));
    if (readJson(path.join(root, "package.json"))?.version === version && !selfCheck(home, root, version)) {
      io.say(`✓ ${version} 已经在本机`);
      return { root, version };
    }
  }
  const staging = path.join(base, `.staging-${process.pid}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    fs.writeFileSync(path.join(staging, "package.json"), '{ "private": true }\n');
    io.say(`下载 ${spec}…`);
    const r = npm(home, ["install", "--prefix", staging, "--omit=dev", "--no-audit", "--no-fund", spec], { inherit: io.inherit });
    if (r.status !== 0) die(`npm 安装 ${spec} 失败${r.stderr ? `：${r.stderr.trim().split("\n").slice(0, 3).join(" ")}` : ""}`);
    const got = readJson(path.join(programIn(staging), "package.json"))?.version;
    if (!got || (version && got !== version)) die(`npm 装到的版本不对（${got ?? "没有找到程序"}）`);
    const problem = selfCheck(home, programIn(staging), got);
    if (problem) throw Object.assign(new Stop(problem), { bad: got });
    const dir = path.join(base, got);
    if (fs.existsSync(dir)) {
      // Leftovers, or a version cleaned up earlier (only its forwarding scripts are left).
      if (usersOf(dir).length) die(`${dir} 正在使用中，不能重新安装`);
      fs.rmSync(dir, { recursive: true, force: true });
    }
    rename(staging, dir);
    return { root: programIn(dir), version: got };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/** Runs a version's own installer for this install root; returns its exit code. */
function runInstaller(home, root, args, io) {
  // Versions from before ADR 0009 do not know --refresh.
  const refresh = io.auto && readJson(path.join(root, "package.json"))?.laoshiUpdate ? ["--refresh"] : [];
  const r = spawnSync(process.execPath, [path.join(root, "bin", "install.mjs"), "--home", home, ...refresh, ...args], {
    encoding: "utf8",
    env: childOf(home),
    cwd: home,
    timeout: 900_000,
    windowsHide: true,
    stdio: io.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
  });
  if (!io.inherit) io.say(`${r.stdout ?? ""}${r.stderr ?? ""}`.trim());
  return r.status ?? 1;
}

async function paseoPlugin(home) {
  if (!installedPlatforms(home).includes("paseo")) return null;
  const { pluginState } = await import("../adapters/paseo/plugin-cmd.mjs");
  return pluginState({ env: { ...process.env, LAOSHI_HOME: home } });
}

/** A plugin that ran before must run after; one that was already broken, or cannot be asked, does not count. */
async function pluginBroke(home, before) {
  if (before?.status !== "running") return null;
  let now = null;
  for (let i = 0; i < 10; i += 1) {
    now = await paseoPlugin(home);
    if (!now || now.status === "running") return null;
    if (now.error) break;
    await new Promise((r) => setTimeout(r, 1_500));
  }
  return `Paseo 插件没有运行（${now.error ?? now.status}）`;
}

/** Forwards commands by path to the version in use, once a version's files are gone. */
const stub = (home, script) => `// This version was cleaned up; the one in use runs instead.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const { root } = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(home, "install.json"))}, "utf8"));
const r = spawnSync(process.execPath, [path.join(root, "bin", ${JSON.stringify(script)}), ...process.argv.slice(2)], { stdio: "inherit", windowsHide: true });
process.exit(r.status ?? 1);
`;

/**
 * Removes versions out of use for two weeks. Never the current one, the one to go back to, or one
 * something still runs from. Commands written down with their path (a schedule, a chat waiting for
 * an approval) keep working through a forwarding script.
 */
export function cleanUp(home, now = Date.now()) {
  const base = versionsDir(home);
  if (!fs.existsSync(base)) return [];
  const keep = [currentInstall(home)?.root, readState(home).previous?.root, runningDshPlugin(home)?.kitRoot].filter((r) => typeof r === "string");
  const removed = [];
  for (const name of fs.readdirSync(base)) {
    const dir = path.join(base, name);
    const staging = /^\.staging-(\d+)$/.exec(name);
    if (staging) {
      if (!pidAlive(Number(staging[1]))) fs.rmSync(dir, { recursive: true, force: true });
      continue;
    }
    const root = programIn(dir);
    if (!fs.existsSync(path.join(root, "package.json"))) continue;
    const retired = path.join(dir, ".retired");
    if (keep.some((k) => samePath(k, root))) {
      fs.rmSync(retired, { force: true });
      continue;
    }
    const since = Date.parse(readJson(retired)?.at ?? "");
    if (Number.isNaN(since)) {
      writeJson(retired, { at: new Date(now).toISOString() });
      continue;
    }
    if (now - since < RETIRED_KEEP || usersOf(dir).length) continue;
    try {
      fs.rmSync(path.join(dir, "node_modules"), { recursive: true, force: true });
      fs.mkdirSync(path.join(root, "bin"), { recursive: true });
      for (const script of ["req.mjs", "start-pipeline.mjs", "req-doctor.mjs"]) fs.writeFileSync(path.join(root, "bin", script), stub(home, script));
      removed.push(name);
    } catch {
      // Files still held on Windows: the next time.
    }
  }
  return removed;
}

/** Switches to an installed version; switches back when that does not work out. */
async function switchTo(home, target, current, args, io) {
  const before = await paseoPlugin(home);
  const configPath = path.join(home, "config.json");
  const config = fs.existsSync(configPath) ? fs.readFileSync(configPath) : null;
  saveState(home, { status: "switching", message: `正在换到 ${target.version}`, switching: { from: current, to: target } });
  let problem = null;
  const code = runInstaller(home, target.root, args, io);
  const now = currentInstall(home);
  if (code !== 0) problem = `${target.version} 的安装没有完成（退出码 ${code}）`;
  else if (!now || !samePath(now.root, target.root)) problem = `安装记录没有指向 ${target.version}`;
  else problem = await pluginBroke(home, before);
  if (!problem) {
    saveState(home, { status: "updated", message: `已从 ${current.version} 更新到 ${target.version}`, updatedAt: new Date().toISOString(), previous: current, switching: null });
    cleanUp(home);
    return;
  }
  io.say(`✗ ${problem}，换回 ${current.version}`);
  if (config) fs.writeFileSync(configPath, config);
  const back = runInstaller(home, current.root, [], io);
  const restored = back === 0 && samePath(currentInstall(home)?.root ?? "", current.root);
  const message = `更新到 ${target.version} 没有成功：${problem}。${restored ? `已换回 ${current.version}` : `换回 ${current.version} 也没有完成，请运行 laoshi install`}`;
  saveState(home, { status: "failed", message, switching: null, hold: target.version, holdReason: "上次更新到它没有成功", ...(io.auto ? { notice: `laoshi 自动${message}` } : {}) });
  throw new Stop(message);
}

/** An update that was cut off (power, a killed process) while switching: go back to where it started. */
function recover(home, io) {
  const { status, switching } = readState(home);
  if (status !== "switching") return;
  const from = switching?.from;
  if (from && fs.existsSync(path.join(from.root, "bin", "install.mjs"))) {
    io.say(`上次更新中途断了，恢复到 ${from.version}`);
    if (runInstaller(home, from.root, [], io) !== 0) die(`恢复到 ${from.version} 没有完成，请运行 laoshi install`);
  }
  saveState(home, { status: "failed", message: `上次更新中途断了${from ? `，已恢复到 ${from.version}` : ""}`, switching: null });
}

// ---- the commands

function logTo(home) {
  const file = path.join(home, "logs", "update.log");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 512 * 1024) fs.renameSync(file, `${file}.1`);
  return (text) => fs.appendFileSync(file, `[${new Date().toISOString()}] ${text}\n`);
}

/** Records a check; returns the channel's newest version, or null when the current one is not older. */
function check(home, current, settings) {
  const version = newest(home, settings.channel);
  const state = readState(home);
  const at = new Date().toISOString();
  saveState(home, { checkedAt: at, nextCheckAt: new Date(Date.now() + CHECK_EVERY).toISOString(), latest: version, seenAt: state.latest === version ? (state.seenAt ?? at) : at });
  if (newer(version, current.version)) return version;
  saveState(home, { status: "current", message: `已是最新（${current.version}）` });
  return null;
}

async function auto(home) {
  const release = takeLock(home);
  if (!release) return 0;
  const io = { say: logTo(home), inherit: false, auto: true };
  try {
    recover(home, io);
    const settings = settingsOf(home);
    const current = currentInstall(home);
    if (settings.mode === "off" || notUpdatable(home)) return 0;
    const version = check(home, current, settings);
    if (!version) return 0;
    const manifest = manifestOf(home, version);
    const verdict = mayInstall(home, manifest, current, settings);
    const told = readState(home).noticed === version;
    if (!verdict.ok || settings.mode === "notify") {
      const message = verdict.ok || verdict.status === "waiting" ? `有新版本 ${version}（当前 ${current.version}）` : verdict.message;
      const tell = !told && verdict.status !== "held" && (settings.mode === "notify" || verdict.status === "blocked");
      saveState(home, {
        status: verdict.status ?? "available",
        message: verdict.message ?? message,
        ...(verdict.readyAt ? { nextCheckAt: new Date(Math.min(verdict.readyAt, Date.now() + CHECK_EVERY)).toISOString() } : {}),
        ...(tell ? { notice: verdict.status === "blocked" ? `laoshi 有新版本：${message}` : `laoshi ${message}。更新：laoshi update now`, noticed: version } : {}),
      });
      return 0;
    }
    io.say(`更新：${current.version} → ${version}`);
    const target = download(home, `${PKG.name}@${version}`, version, io);
    await switchTo(home, target, current, [], io);
    const restart = installedPlatforms(home).includes("dsh") ? "；dsh 的插件在重启 dsh 后生效" : "";
    saveState(home, { notice: `laoshi 已自动更新到 ${version}（原来是 ${current.version}）${restart}。变化：laoshi docs；换回去：laoshi update rollback；关闭自动更新：laoshi update off`, noticed: version });
    io.say(`已更新到 ${version}`);
    return 0;
  } catch (error) {
    io.say(`没有更新：${error.message}`);
    // A version that does not start is not tried again; the network, a mirror or npm is, in a few hours.
    const hold = error.bad ? { hold: error.bad, holdReason: "上次下载后不能启动" } : {};
    saveState(home, { status: "failed", message: error.message, nextCheckAt: new Date(Date.now() + RETRY_AFTER).toISOString(), ...hold });
    return 1;
  } finally {
    release();
  }
}

/** Runs `work` holding the lock, talking to the person. */
async function byHand(home, work) {
  const release = takeLock(home);
  if (!release) die("另一个更新正在进行，请稍后再试（进度见 laoshi update status）");
  const io = { say: (t) => console.log(t), inherit: true, auto: false };
  try {
    recover(home, io);
    const current = currentInstall(home);
    if (!current) die("本机没有可用的安装记录，请运行 laoshi install --platform <平台>");
    return await work(current, io);
  } finally {
    release();
  }
}

const done = (home, version) => {
  saveState(home, { notice: null, noticed: version });
  console.log(`\n✓ laoshi 现在是 ${version}。换回去：laoshi update rollback`);
  for (const line of updateSummary(home).restart) console.log(`· ${line}`);
};

async function updateNow(home, rest) {
  return byHand(home, async (current, io) => {
    const settings = settingsOf(home);
    const blocked = notUpdatable(home);
    if (blocked) die(`不能在这里更新：${blocked}`);
    const version = check(home, current, settings);
    if (!version) {
      console.log(`✓ 已是最新版本 ${current.version}`);
      return 0;
    }
    const problem = incompatible(home, manifestOf(home, version), current);
    if (problem) die(`${version} ${problem}。确认仍要安装：laoshi upgrade ${version}`);
    const target = download(home, `${PKG.name}@${version}`, version, io);
    await switchTo(home, target, current, rest, io);
    saveState(home, { hold: null, holdReason: null });
    done(home, version);
    return 0;
  });
}

async function upgrade(argv) {
  const { chooseRegistry, main: bootstrap, parseArgs, resolveHome } = await import("./bootstrap.mjs");
  const wanted = argv[0] && !argv[0].startsWith("-") ? argv.shift() : "latest";
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(HELP);
    return 0;
  }
  const home = resolveHome(opts.rest);
  // Without an install root to put versions in, and on 摸高 (its expert pins the program's place): in place, as before.
  if (!currentInstall(home) || installedPlatforms(home).includes("mogao")) return bootstrap([...(opts.spec ? [] : ["--spec", `${PKG.name}@${wanted}`]), ...argv]);
  const rest = opts.rest.filter((a, i, all) => !a.startsWith("--home=") && a !== "--home" && all[i - 1] !== "--home");
  npmEnv.value = childEnv(chooseRegistry(opts));
  return byHand(home, async (current, io) => {
    let target;
    if (opts.spec) target = download(home, fs.existsSync(opts.spec) ? path.resolve(opts.spec) : opts.spec, null, io);
    else {
      const { version } = manifestOf(home, wanted);
      const exact = /^\d+\.\d+\.\d+/.test(wanted);
      if (!exact && newer(current.version, version)) {
        console.log(`✓ 当前 ${current.version} 比 ${wanted}（${version}）新，不降级。确实要换回：laoshi upgrade ${version}`);
        return 0;
      }
      if (version === current.version) {
        console.log(`✓ 已经是 ${version}，重新刷新 skill 和插件`);
        return runInstaller(home, current.root, rest, io);
      }
      target = download(home, `${PKG.name}@${version}`, version, io);
    }
    await switchTo(home, target, current, rest, io);
    holdBack(home, target.version, `你选择了 ${target.version}`);
    done(home, target.version);
    return 0;
  });
}

/** After going to an older version on purpose: only versions newer than today's newest come automatically. */
function holdBack(home, version, why) {
  let latest = readState(home).latest ?? null;
  try {
    latest = newest(home, settingsOf(home).channel);
  } catch {
    // Offline: what the last check saw.
  }
  const hold = latest && newer(latest, version) ? latest : null;
  saveState(home, { hold, holdReason: hold ? why : null });
}

async function rollback(home) {
  return byHand(home, async (current, io) => {
    const { previous } = readState(home);
    if (!previous) die("没有可以换回的版本。指定版本：laoshi upgrade <版本>");
    const there = readJson(path.join(previous.root, "package.json"))?.version === previous.version;
    const target = there ? previous : download(home, `${PKG.name}@${previous.version}`, previous.version, io);
    await switchTo(home, target, current, [], io);
    const { latest } = readState(home);
    saveState(home, { hold: latest && newer(latest, current.version) ? latest : current.version, holdReason: `你从 ${current.version} 换回了 ${target.version}` });
    done(home, target.version);
    return 0;
  });
}

function setMode(home, mode) {
  const file = path.join(home, "config.json");
  const config = readJson(file);
  if (!isObj(config)) die(`读不了 ${file}，请先运行 laoshi install --platform <平台>`);
  writeJson(file, { ...config, update: { ...(isObj(config.update) ? config.update : {}), mode } });
  const now = settingsOf(home).mode;
  console.log({ auto: "✓ 已开启自动更新", notify: "✓ 有新版本时只提醒，不自动安装", off: "✓ 已关闭自动更新，也不再检查新版本" }[mode]);
  if (now !== mode) console.log(`⚠ 实际仍是 ${now}：团队配置或环境变量 LAOSHI_UPDATE 优先`);
  return 0;
}

function status(home) {
  const s = updateSummary(home);
  const state = readState(home);
  const current = currentInstall(home);
  const time = (iso) => new Date(iso).toLocaleString("zh-CN", { hour12: false });
  console.log(`当前版本：${current ? `${current.version}（${current.root}）` : "没有安装记录"}`);
  console.log(`自动更新：${s.unavailable ? `不适用，${s.unavailable}` : { auto: "开启", notify: "只提醒", off: "关闭" }[s.mode]}${s.channel === "beta" ? "（测试版）" : ""}`);
  console.log(`上次检查：${s.checkedAt ? `${time(s.checkedAt)}，最新是 ${s.latest}` : "还没有检查过"}`);
  if (s.message) console.log(`结果：${s.message}`);
  if (state.previous) console.log(`可以换回：${state.previous.version}（laoshi update rollback）`);
  for (const line of s.restart) console.log(`⚠ ${line}`);
  const log = path.join(home, "logs", "update.log");
  if (fs.existsSync(log)) console.log(`记录：${log}`);
  return 0;
}

const HELP = `用法：
  laoshi update                查看版本、自动更新的设置和上次结果
  laoshi update check          现在检查有没有新版本，不安装
  laoshi update now            现在更新到最新版本（程序、skill 和插件）
  laoshi update rollback       换回上一个版本
  laoshi update on             自动更新（默认）
  laoshi update notify         有新版本时只提醒
  laoshi update off            关闭

  laoshi upgrade [版本|beta] [--registry <npm 源>] [laoshi install 的选项]
                               换到指定的版本（也可以是旧版本）`;

async function main(argv) {
  const [sub = "status", ...rest] = argv;
  if (sub === "upgrade") return upgrade(rest);
  const home = homeFor(KIT);
  switch (sub) {
    case "--if-due":
      maybeStartUpdate(KIT);
      return 0;
    case "--auto":
      return auto(home);
    case "status":
      return status(home);
    case "check": {
      const current = currentInstall(home) ?? die("本机没有可用的安装记录，请运行 laoshi install --platform <平台>");
      const version = check(home, current, settingsOf(home));
      if (!version) console.log(`✓ 已是最新版本 ${current.version}`);
      else {
        const problem = incompatible(home, manifestOf(home, version), current);
        saveState(home, { status: "available", message: `有新版本 ${version}（当前 ${current.version}）` });
        console.log(`↑ 有新版本 ${version}（当前 ${current.version}）${problem ? `，但${problem}` : "。更新：laoshi update now"}`);
      }
      return 0;
    }
    case "now":
      return updateNow(home, rest);
    case "rollback":
      return rollback(home);
    case "on":
    case "auto":
      return setMode(home, "auto");
    case "notify":
    case "off":
      return setMode(home, sub);
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return 0;
    default:
      console.error(`没有 "${sub}" 这个子命令。\n\n${HELP}`);
      return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  markInUse(KIT);
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error?.constructor?.name === "Stop" || error?.constructor?.name === "Abort" ? `✗ ${error.message}` : error);
      process.exit(1);
    },
  );
}
