// The steward (packages/dsh-steward) for `laoshi install --platform dsh`: a dsh plugin of its own
// that ships in laoshi's package until it is published separately (ADR 0010). It is installed only
// when asked for (--steward) and afterwards updated along with laoshi. A steward that someone
// installed another way (`dsh plugin add dsh-steward`) is theirs: laoshi leaves it alone.
import fs from "node:fs";
import path from "node:path";
import { newer, satisfies } from "../../bin/versions.mjs";
import { extractVersion, overwriteFiles, reasonOf, runDsh, slash } from "./install.mjs";

const NAME = "dsh-steward";

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** The copy a dsh profile depends on: a fixed place, whichever laoshi version is in use. */
const stagedSteward = (home) => path.join(home, NAME);
const samePlace = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Whether dsh itself will accept the range: unlike satisfies(), prereleases count (0.2.2-alpha.2 is before 0.2.2-rc.5). */
const accepts = (range, version) => satisfies(version, range) && !newer(extractVersion(range), version);

/** "none", "ours" (the profile depends on laoshi's staged copy) or "other". */
export function stewardState(profileDir, home) {
  const manifest = readJson(path.join(profileDir, "package.json"));
  const spec = manifest?.dependencies?.[NAME] ?? manifest?.devDependencies?.[NAME];
  if (typeof spec !== "string") return manifest?.dsh?.profile?.bundles?.includes?.(NAME) ? "other" : "none";
  if (!/^(file|link):/.test(spec)) return "other";
  return samePlace(path.resolve(profileDir, spec.replace(/^(file|link):/, "")), path.resolve(stagedSteward(home))) ? "ours" : "other";
}

/** Every file dsh needs, relative to the package: its package.json and what that lists in `files`. */
function shippedFiles(dir) {
  const walk = (rel) => {
    const full = path.join(dir, rel);
    if (!fs.existsSync(full)) throw new Error(`安装包里缺少总管的文件 ${rel}`);
    return fs.statSync(full).isDirectory() ? fs.readdirSync(full).flatMap((n) => walk(path.join(rel, n))) : [rel];
  };
  return ["package.json", ...readJson(path.join(dir, "package.json")).files.flatMap((f) => walk(path.normalize(f)))];
}

const isCurrent = (from, to) =>
  shippedFiles(from).every((f) => {
    try {
      return fs.readFileSync(path.join(from, f)).equals(fs.readFileSync(path.join(to, f)));
    } catch {
      return false;
    }
  });

/** What `dsh plugin add` does, for machines where it cannot (no pnpm): the files, the dependency, the bundle. */
function addByHand({ staged, installed, profileDir, dsh }) {
  const file = path.join(profileDir, "package.json");
  if (!Array.isArray(readJson(file)?.dsh?.profile?.bundles)) dsh("--profile", path.basename(profileDir), "--dump-config"); // dsh writes a new profile's manifest
  const manifest = readJson(file);
  if (!Array.isArray(manifest?.dsh?.profile?.bundles)) throw new Error(`${file} 里没有 dsh 的插件列表`);
  fs.rmSync(installed, { recursive: true, force: true });
  overwriteFiles(staged, installed, shippedFiles(staged));
  manifest.dependencies = { ...manifest.dependencies, [NAME]: `file:${slash(staged)}` };
  if (!manifest.dsh.profile.bundles.includes(NAME)) manifest.dsh.profile.bundles.push(NAME);
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Installs, updates or removes the steward in a profile. Never fails laoshi's own installation. */
export function setupSteward({ kit, args, env, dry, report, home, dshHome, profile, profileDir }) {
  const state = stewardState(profileDir, home);
  if (args.steward && args["no-steward"]) throw new Error("--steward 和 --no-steward 不能同时写");
  if (args["no-steward"]) {
    if (state === "ours" && !dry) removeSteward({ args, env, report, home, dshHome, profile, profileDir });
    else report("info", state === "ours" ? "将移除总管" : state === "other" ? "总管不是 laoshi 装的，不改动" : "没有装总管");
    return [];
  }
  if (state === "other") {
    if (args.steward) report("info", "这个 profile 已经单独装了总管（dsh-steward），laoshi 不改动它");
    return [];
  }
  if (state === "none" && !args.steward) {
    if (!args.refresh) report("info", "可选：总管（一个替你拆任务、安排 agent 并行执行的助手，测试中）。要装：laoshi install --platform dsh --steward");
    return [];
  }

  const shipped = path.join(kit, "packages", NAME);
  const staged = stagedSteward(home);
  const installed = path.join(profileDir, "node_modules", NAME);
  const { version, engines } = readJson(path.join(shipped, "package.json"));
  const dsh = (...cli) => runDsh(args, env, dshHome, cli);
  if (state === "none" || readJson(path.join(installed, "package.json"))?.engines?.dsh !== engines.dsh) {
    // dsh does not start with a bundle whose requirements it does not meet: ask first.
    let running = null;
    try {
      running = extractVersion(String(dsh("--version")));
    } catch {}
    if (!running || !accepts(engines.dsh, running)) {
      report("warn", `没有${state === "none" ? "装" : "更新"}总管：它需要 dsh ${engines.dsh}，${running ? `这里是 ${running}` : "没有查到这里的 dsh 版本"}`, running ? "升级 dsh 后再运行 laoshi install --platform dsh --steward" : "确认 dsh 在 PATH 中，或用 --dsh-bin 指定它的 bin.js");
      return [];
    }
  }
  if (dry) {
    report("info", state === "ours" ? (isCurrent(shipped, installed) ? `总管 ${version} 已是这个版本的` : `将更新总管到 ${version}`) : `将安装总管 ${version}`);
    return [];
  }
  overwriteFiles(shipped, staged, shippedFiles(shipped));
  if (state === "ours") {
    if (!isCurrent(staged, installed)) overwriteFiles(staged, installed, shippedFiles(staged));
    report("ok", `总管 ${version} 的文件已更新，重启 dsh 后生效`);
    return [];
  }
  try {
    dsh("plugin", "--profile", profile, "add", `file:${slash(staged)}`);
    if (!isCurrent(staged, installed)) overwriteFiles(staged, installed, shippedFiles(staged));
    report("ok", `已用 dsh plugin add 把总管 ${version} 装进 profile ${profile}`);
  } catch (error) {
    report("info", `dsh plugin add 没有装上总管（${reasonOf(error)}），改为直接复制到 profile`);
    try {
      addByHand({ staged, installed, profileDir, dsh });
    } catch (e) {
      report("warn", `没有装总管：${reasonOf(e)}`, `先运行一次 dsh --profile ${profile}，再运行 laoshi install --platform dsh --steward`);
      return [];
    }
    report("ok", `总管 ${version} 放到 ${installed}`);
  }
  return ["用总管：重启 dsh 后新建对话，把预设选为「总管」，直接说要做什么；左侧导航栏的「总管」页汇总全部任务"];
}

/** Removes the steward laoshi installed. Its records in $DSH_HOME/steward stay. */
export function removeSteward({ args, env, report, home, dshHome, profile, profileDir }) {
  if (stewardState(profileDir, home) !== "ours") return;
  try {
    runDsh(args, env, dshHome, ["plugin", "--profile", profile, "remove", NAME]);
  } catch {
    // Without pnpm: the same by hand below.
  }
  const file = path.join(profileDir, "package.json");
  const manifest = readJson(file);
  if (manifest?.dependencies?.[NAME] || manifest?.dsh?.profile?.bundles?.includes?.(NAME)) {
    delete manifest.dependencies?.[NAME];
    if (Array.isArray(manifest.dsh?.profile?.bundles)) manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter((b) => b !== NAME);
    fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  fs.rmSync(path.join(profileDir, "node_modules", NAME), { recursive: true, force: true });
  fs.rmSync(stagedSteward(home), { recursive: true, force: true });
  report("ok", `已从 dsh 的 profile ${profile} 移除总管（任务记录保留在 ${path.join(dshHome, "steward")}）`);
}
