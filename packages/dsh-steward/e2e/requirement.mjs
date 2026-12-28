// A requirement as laoshi leaves it while it waits for the person to confirm the design, so the
// real laoshi CLI has something to report. Used by the tests; nothing here runs a pipeline.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function makeRequirement({ kitRoot, laoshiHome, dshHome, repo }) {
  const featureDir = "docs/features/20261220-sms-login";
  const dir = path.join(repo, featureDir);
  fs.mkdirSync(path.join(dir, ".pipeline"), { recursive: true });
  const git = (...a) => execFileSync("git", a, { cwd: repo });
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "spec.md"), "# 需求说明：短信验证码登录\n\n- 状态：已确认\n- 版本：1\n");
  git("add", "-A");
  git("-c", "user.name=e2e", "-c", "user.email=e2e@localhost", "commit", "-q", "-m", "spec");
  const at = new Date(Date.now() - 3_600_000).toISOString();
  fs.writeFileSync(path.join(dir, ".pipeline", "state.json"), JSON.stringify({ version: 2, repo, featureDir, status: "waiting_for_approval", stopKind: "approval", attempt: 1, specHash: "x", originSessionId: "session-of-laoshi", pid: 1, startedAt: at, updatedAt: at, results: {}, history: [], stopReason: "等待确认方案", outcome: null, profile: "standard", branch: null, milestones: [], phase: "develop", approval: { attempt: 1, status: "waiting", at } }));
  fs.mkdirSync(path.join(dshHome, "laoshi"), { recursive: true });
  fs.writeFileSync(path.join(dshHome, "laoshi", "plugin.json"), JSON.stringify({ kitRoot })); // what laoshi's dsh plugin writes when it starts
  execFileSync(process.execPath, [path.join(kitRoot, "bin", "req.mjs"), "api", "index", "--rebuild", repo], { cwd: repo, env: { ...process.env, LAOSHI_HOME: laoshiHome }, stdio: "ignore" });
}
