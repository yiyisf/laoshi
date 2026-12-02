#!/usr/bin/env node
// `paseo-req-kit` 2.0 thin CLI shim: forwards `req` / `req-kit` / `paseo-req-kit` to `@yiyi_zhang/laoshi`,
// and installs/uninstalls thin `/req*` forwarding skills alongside `laoshi install` (ADR 0005).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MARKER = ".req-kit-compat-install.json";
const COMPAT_SKILLS = ["req", "req-setup", "req-doctor", "req-retro"];
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const shimVersion = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8")).version;

function resolveLaoshiBin(relPath) {
  const override = relPath.endsWith("start-pipeline.mjs") ? process.env.LAOSHI_START_PIPELINE_TARGET : process.env.LAOSHI_SHIM_TARGET;
  if (override?.trim()) return path.resolve(override.trim());
  const require = createRequire(import.meta.url);
  const pkgJson = require.resolve("@yiyi_zhang/laoshi/package.json");
  return path.join(path.dirname(pkgJson), relPath);
}

function collectInstallOptions(argv) {
  const targets = [];
  let uninstall = false;
  let check = false;
  let dryRun = false;
  let force = false;
  let noCompat = false;
  const forwarded = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-compat-skills") {
      noCompat = true;
      continue;
    }
    forwarded.push(a);
    if (a === "--uninstall") uninstall = true;
    else if (a === "--check") check = true;
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--force") force = true;
    else if (a === "--target" && argv[i + 1] && !argv[i + 1].startsWith("-")) {
      targets.push(path.resolve(argv[i + 1]));
    } else if (a.startsWith("--target=")) {
      targets.push(path.resolve(a.slice("--target=".length)));
    }
  }

  if (targets.length === 0) {
    const home = os.homedir();
    targets.push(path.join(home, ".agents", "skills"));
    if (fs.existsSync(path.join(home, ".claude"))) {
      targets.push(path.join(home, ".claude", "skills"));
    }
  }
  return { targets: [...new Set(targets)], uninstall, check, dryRun, force, noCompat, forwarded };
}

function installCompatSkills(targets, force) {
  const srcRoot = path.join(pkgRoot, "skills");
  let installedDirs = 0;
  for (const dir of targets) {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of COMPAT_SKILLS) {
      const dest = path.join(dir, name);
      if (fs.existsSync(dest)) {
        const owned = fs.existsSync(path.join(dest, MARKER));
        if (!owned && !force) continue;
        fs.rmSync(dest, { recursive: true, force: true });
      }
      fs.cpSync(path.join(srcRoot, name), dest, { recursive: true });
      fs.writeFileSync(path.join(dest, MARKER), `${JSON.stringify({ version: shimVersion, forwardTo: "laoshi" }, null, 2)}\n`, "utf8");
    }
    installedDirs += 1;
  }
  if (installedDirs > 0) {
    console.log(`· 过渡转发 skill（/req、/req-setup、/req-doctor、/req-retro）已同步至 ${targets.join("、")}（跳过可加 --no-compat-skills）`);
  }
}

function uninstallCompatSkills(targets) {
  let removed = 0;
  for (const dir of targets) {
    for (const name of COMPAT_SKILLS) {
      const dest = path.join(dir, name);
      if (fs.existsSync(path.join(dest, MARKER))) {
        fs.rmSync(dest, { recursive: true, force: true });
        removed += 1;
      }
    }
  }
  if (removed > 0) {
    console.log(`✓ 已移除 ${removed} 个过渡转发 skill（/req*）`);
  }
}

const rawArgs = process.argv.slice(2);
const isInstall = rawArgs[0] === "install";
const opts = isInstall ? collectInstallOptions(rawArgs) : null;
const forwardArgs = opts ? opts.forwarded : rawArgs;

const targetBin = resolveLaoshiBin(path.join("bin", "req.mjs"));
const res = spawnSync(process.execPath, [targetBin, ...forwardArgs], { stdio: "inherit", windowsHide: true });
const code = res.error ? 1 : (res.status ?? 1);
if (res.error) console.error(res.error.message);

if (code === 0 && opts && !opts.check && !opts.dryRun) {
  if (opts.uninstall) uninstallCompatSkills(opts.targets);
  else if (!opts.noCompat) installCompatSkills(opts.targets, opts.force);
}

process.exit(code);
