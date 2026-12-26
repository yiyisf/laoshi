#!/usr/bin/env node
// laoshi doctor: read-only health check. Same in bash, PowerShell and cmd:
//   node "<laoshi>/bin/req-doctor.mjs" [--repo <dir>] [--no-project] [--offline]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureVersion } from "./ensure-version.mjs";
import { findTsxCli } from "./locate.mjs";
import { maybeStartUpdate, showNotice } from "./update.mjs";

const kitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
{
  const { name, version } = JSON.parse(fs.readFileSync(path.join(kitRoot, "package.json"), "utf8"));
  ensureVersion({ kitRoot: kitRoot, version, packageName: name, script: fileURLToPath(import.meta.url), argv: process.argv.slice(2) });
}
const tsxCli = findTsxCli(kitRoot) ?? path.join(kitRoot, "node_modules", "tsx", "dist", "cli.mjs");
if (!fs.existsSync(tsxCli)) {
  console.log(`✗ 依赖未安装：找不到 tsx`);
  console.log(`    修复：在 ${kitRoot} 中执行 npm install，然后运行 node install.mjs`);
  process.exit(1);
}
const result = spawnSync(process.execPath, [tsxCli, path.join(kitRoot, "engine", "src", "doctor.ts"), ...process.argv.slice(2)], {
  stdio: "inherit",
  windowsHide: true,
});
// Skills run this file directly: see the end of req.mjs.
showNotice(kitRoot);
maybeStartUpdate(kitRoot);
process.exit(result.status ?? 1);
