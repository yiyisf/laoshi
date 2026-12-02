// O-P1: prompts.local overrides: whole file with a recorded base, same-heading sections, appended text.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { baseHeader, overrideFindings, replaceSections, resolvePrompt } from "../src/prompt-overrides.js";

function dirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-prompts-"));
  const shipped = path.join(root, "shipped");
  const local = path.join(root, "local");
  fs.mkdirSync(path.join(shipped, "types"), { recursive: true });
  fs.mkdirSync(local);
  fs.writeFileSync(path.join(shipped, "06-code-review.md"), "# 代码评审\n\n## 目标\n\n找问题。\n\n## 做法\n\n读 diff。\n");
  fs.writeFileSync(path.join(shipped, "types", "defect.md"), "# 缺陷\n\n## 所有步骤\n\n先复现。\n");
  return { shipped, local };
}

test("提示词覆盖：没有覆盖用官方文件；.replace.md 只换同名小节；.append.md 追加在末尾；整份覆盖去掉基准行", () => {
  const { shipped, local } = dirs();
  assert.match(resolvePrompt(shipped, local, "06-code-review.md"), /读 diff。$/);
  fs.writeFileSync(path.join(local, "06-code-review.md.replace.md"), "## 做法\n\n读 diff，再跑测试。\n");
  fs.writeFileSync(path.join(local, "06-code-review.md.append.md"), "## 本公司要求\n\n检查日志脱敏。\n");
  const text = resolvePrompt(shipped, local, "06-code-review.md");
  assert.match(text, /## 目标\n\n找问题。/);
  assert.match(text, /读 diff，再跑测试。/);
  assert.doesNotMatch(text, /读 diff。/);
  assert.match(text, /检查日志脱敏。$/);
});

test("提示词覆盖：replaceSections 报告官方文件中已不存在的小节", () => {
  const { text, missing } = replaceSections("# T\n\n## A\n\na\n\n## B\n\nb\n", "## B\n\nB2\n\n## C\n\nc\n");
  assert.equal(text, "# T\n\n## A\n\na\n\n## B\n\nB2");
  assert.deepEqual(missing, ["## C"]);
});

test("doctor（O-P1）：整份覆盖没有基准、官方已更新、文件名不对、小节已不存在时提醒；基准一致时正常", () => {
  const { shipped, local } = dirs();
  const shippedText = fs.readFileSync(path.join(shipped, "06-code-review.md"), "utf8");
  fs.writeFileSync(path.join(local, "06-code-review.md"), `${baseHeader("0.4.0", shippedText)}\n# 我的评审\n`);
  assert.equal(resolvePrompt(shipped, local, "06-code-review.md"), "# 我的评审");
  let f = overrideFindings(shipped, local);
  assert.equal(f.length, 1);
  assert.equal(f[0].level, "ok");

  fs.appendFileSync(path.join(shipped, "06-code-review.md"), "\n## 新增\n\n官方的改进。\n");
  f = overrideFindings(shipped, local);
  assert.equal(f[0].level, "warn");
  assert.match(f[0].text, /基于 0\.4\.0 的官方 06-code-review\.md，官方文件之后已更新/);

  fs.writeFileSync(path.join(local, "06-code-review.md"), "# 没有基准\n");
  fs.mkdirSync(path.join(local, "types"));
  fs.writeFileSync(path.join(local, "types", "defect.md.replace.md"), "## 不存在的小节\n\nx\n");
  fs.writeFileSync(path.join(local, "07-typo.md"), "x");
  f = overrideFindings(shipped, local);
  const by = (name: string) => f.find((x) => x.file === name);
  assert.match(by("06-code-review.md")!.text, /没有记录基于哪个版本/);
  assert.match(by("07-typo.md")!.text, /不会被使用/);
  assert.match(by("types/defect.md.replace.md")!.text, /已没有这些小节.*## 不存在的小节/);
});
