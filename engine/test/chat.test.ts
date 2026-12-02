// O-B1/O-B3/O-B8: the conversation's facts and gates, decided by the program.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chatNext, checkInterview, checkSpec, parseExampleMap, workspaceFacts } from "../src/chat.js";
import { pendingVerifySuggestions } from "../src/verify-suggestions.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });

function repoWithCommit(): string {
  const repo = tmp("laoshi-chat-");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  return repo;
}

test("对话现状（O-B1）：项目主目录、worktree、不是 git 仓库，各给出明确的做法", () => {
  const repo = repoWithCommit();
  const main = workspaceFacts(repo);
  assert.equal(main.mode, "auto-worktree");
  assert.equal(main.onDefaultBranch, true);
  assert.match(main.advice, /启动（自动新建工作区）/);
  const wt = path.join(tmp("laoshi-chat-wt-"), "wt");
  git(repo, "worktree", "add", "-q", "-b", "feature/x", wt);
  const inWt = workspaceFacts(wt);
  assert.equal(inWt.mode, "in-worktree");
  assert.equal(inWt.branch, "feature/x");
  assert.equal(workspaceFacts(tmp("laoshi-chat-nogit-")).mode, "no-git");
});

const MAP = `# 对齐记录

## 例子地图

### R-1 下单 30 分钟未支付自动取消
- 例子：10:00 下单、10:31 未支付 → 已取消
- 反例：10:20 用户主动取消 → 按用户取消处理

### R-2 已取消的订单不能支付
- 例子：已取消后点支付 → 提示"订单已取消"

### 疑问
- Q-1 要不要通知用户？（交给需求方：推荐站内信）
- Q-2 从哪个时间算起？

## 其他
`;

test("例子地图（O-B3）：解析规则、例子、反例和疑问；标准档要反例，疑问要有去处", () => {
  const map = parseExampleMap(MAP)!;
  assert.deepEqual(map.rules.map((r) => [r.id, r.examples, r.counterExamples]), [["R-1", 1, 1], ["R-2", 1, 0]]);
  assert.deepEqual(map.questions.map((q) => q.settled), [true, false]);
  const standard = checkInterview(MAP, "standard");
  assert.equal(standard.length, 2);
  assert.match(standard[0], /R-2.*反例/);
  assert.match(standard[1], /从哪个时间算起/);
  assert.equal(checkInterview(MAP, "quick").length, 1);
  assert.match(checkInterview("# 对齐\n", "quick")[0], /例子地图/);
  assert.match(checkInterview(null, "quick")[0], /alignment\.md/);
});

test("需求说明检查（O-B1）：头部、编号的需求和验收标准、每条需求都有验收标准、规则数对得上", () => {
  const good = "# x\n\n- 状态：草稿\n- 档位：标准\n\n### FR-1 a\n- **AC-1.1** x\n- **AC-1.2** y\n\n### FR-2 b\n- **AC-2.1** z\n";
  assert.deepEqual(checkSpec(good, MAP), []);
  const bad = "# x\n\n### FR-1 a\n- **AC-1.1** x\n\n### FR-2 b\n";
  const problems = checkSpec(bad, MAP);
  assert.ok(problems.some((p) => /档位/.test(p)));
  assert.ok(problems.some((p) => /状态/.test(p)));
  assert.ok(problems.some((p) => /FR-2 没有验收标准/.test(p)));
  assert.ok(problems.some((p) => /2 条规则，但只有 1 条验收标准/.test(p)));
});

test("对话现状（O-B1）：需求所处的阶段和下一步；命令行 --chat-next / --chat-check", () => {
  const repo = repoWithCommit();
  const feature = "docs/features/20261203-chat";
  const configPath = path.join(repo, "no-config.json");
  assert.equal(chatNext({ repo, featureDir: feature, configPath, profile: null }).feature?.stage, "not-created");
  fs.mkdirSync(path.join(repo, feature), { recursive: true });
  assert.equal(chatNext({ repo, featureDir: feature, configPath, profile: null }).feature?.stage, "listen");
  fs.writeFileSync(path.join(repo, feature, "alignment.md"), MAP);
  const interview = chatNext({ repo, featureDir: feature, configPath, profile: null }).feature!;
  assert.equal(interview.stage, "interview");
  assert.equal(interview.problems.length, 2);
  fs.writeFileSync(path.join(repo, feature, "spec.md"), "# x\n\n- 状态：草稿\n- 档位：快速\n\n### FR-1 a\n- **AC-1.1** x\n- **AC-1.2** y\n");
  const spec = chatNext({ repo, featureDir: feature, configPath, profile: null }).feature!;
  assert.equal(spec.stage, "confirm");
  assert.equal(spec.profile, "quick");
  fs.writeFileSync(path.join(repo, feature, "spec.md"), "# x\n\n- 状态：已确认（2026-12-03）\n- 档位：快速\n\n### FR-1 a\n- **AC-1.1** x\n- **AC-1.2** y\n");
  assert.equal(chatNext({ repo, featureDir: feature, configPath, profile: null }).feature?.stage, "start");

  const env: NodeJS.ProcessEnv = { ...process.env, LAOSHI_HOME: tmp("laoshi-chat-home-") };
  delete env.PASEO_AGENT_ID;
  delete env.PASEO_AGENT_CWD;
  const launcher = path.join(ROOT, "bin", "start-pipeline.mjs");
  const next = spawnSync(process.execPath, [launcher, "--chat-next", "--repo", repo, "--feature", feature, "--json"], { env, encoding: "utf8" });
  assert.equal(next.status, 0, next.stderr);
  assert.equal(JSON.parse(next.stdout).feature.stage, "start");
  const check = spawnSync(process.execPath, [launcher, "--chat-check", "interview", "--repo", repo, "--feature", feature], { env, encoding: "utf8" });
  assert.equal(check.status, 1);
  assert.match(check.stdout, /访谈还不能结束/);
});

test("验证方法的建议（O-B8）：验证时写下的建议晚于 verify.md 时列出；写了\"无\"的不算", () => {
  const repo = repoWithCommit();
  fs.mkdirSync(path.join(repo, ".requirement-pipeline"));
  fs.writeFileSync(path.join(repo, ".requirement-pipeline", "verify.md"), "# 验证\n");
  const old = Date.now() / 1000 - 3600;
  fs.utimesSync(path.join(repo, ".requirement-pipeline", "verify.md"), old, old);
  const a = path.join(repo, "docs", "features", "20261201-a");
  const b = path.join(repo, "docs", "features", "20261202-b");
  fs.mkdirSync(a, { recursive: true });
  fs.mkdirSync(b, { recursive: true });
  fs.writeFileSync(path.join(a, "spec.md"), "# a\n");
  fs.writeFileSync(path.join(b, "spec.md"), "# b\n");
  fs.writeFileSync(path.join(a, "verification.md"), "## 8. 建议写入 verify.md 的内容\n\n- 先运行 docker compose up -d db\n");
  fs.writeFileSync(path.join(b, "verification.md"), "## 8. 建议写入 verify.md 的内容\n\n无\n");
  const pending = pendingVerifySuggestions(repo);
  assert.deepEqual(pending.map((p) => p.feature), ["20261201-a"]);
  assert.match(pending[0].lines[0], /docker compose/);
});
