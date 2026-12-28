// The board and `api serve` read a requirement again only when its files changed (features.ts fromFiles).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { apiList, apiSessions } from "../src/api.js";
import { fromFiles, setWorktreeCacheMs } from "../src/features.js";

test("常驻进程的需求列表：没有变化的不重读；状态、文件一变马上看到；一次性命令不缓存", () => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-list-cache-")));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const featureDir = "docs/features/20261228-cache";
  const dir = path.join(repo, featureDir);
  fs.mkdirSync(path.join(dir, ".pipeline"), { recursive: true });
  fs.writeFileSync(path.join(dir, "spec.md"), "# 缓存\n\n- 状态：已确认\n");
  const state = (status: string, history: unknown[] = []) =>
    fs.writeFileSync(path.join(dir, ".pipeline", "state.json"), JSON.stringify({ version: 2, repo, featureDir, status, outcome: "completed", attempt: 1, specHash: "x", originSessionId: "chat-1", pid: 1, startedAt: "", updatedAt: "2026-12-28T00:00:00.000Z", results: {}, history, profile: "quick", branch: null, milestones: [] }));
  state("completed");
  let computed = 0;
  const count = () => fromFiles("count", [path.join(dir, "spec.md"), path.join(dir, "missing.md")], () => ++computed);
  const stage = () => apiList({ repo, all: false })[0].stage;
  try {
    count();
    count();
    assert.equal(computed, 2, "一次性命令每次都读");
    setWorktreeCacheMs(2_000);
    count();
    count();
    assert.equal(computed, 3);
    fs.writeFileSync(path.join(dir, "missing.md"), "有了");
    assert.equal(count(), 4);

    assert.equal(stage(), "待验收");
    assert.deepEqual(apiSessions(repo, featureDir), ["chat-1"]);
    state("phase_done", [{ key: "design", agentId: "step-1", startedAt: "", outcome: "completed" }]);
    assert.equal(stage(), "研发完成，待测试验证");
    assert.deepEqual(apiSessions(repo, featureDir), ["chat-1", "step-1"]);
    fs.writeFileSync(path.join(dir, "acceptance.md"), "- 验收结论：通过\n");
    assert.equal(stage(), "已验收");
  } finally {
    setWorktreeCacheMs(0);
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
