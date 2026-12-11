#!/usr/bin/env node
// `paseo-req-kit` 2.0 thin shim for `start-pipeline`: forwards directly to `@yiyi_zhang/laoshi/bin/start-pipeline.mjs`.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

function resolveTarget() {
  const override = process.env.LAOSHI_START_PIPELINE_TARGET;
  if (override?.trim()) return path.resolve(override.trim());
  const require = createRequire(import.meta.url);
  const pkgJson = require.resolve("@yiyi_zhang/laoshi/package.json");
  return path.join(path.dirname(pkgJson), "bin", "start-pipeline.mjs");
}

const target = resolveTarget();
const res = spawnSync(process.execPath, [target, ...process.argv.slice(2)], { stdio: "inherit", windowsHide: true });
if (res.error) {
  console.error(res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 1);
