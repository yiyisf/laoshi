import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { decodeTable, parseDay, parseTable, plainText } from "../src/survey/csv.js";
import { bulkImports, mentions } from "../src/survey/history.js";
import { mapColumns, readDefects, readRequirements } from "../src/survey/import.js";
import { surveyDir } from "../src/survey/store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "survey-"));
const csv = (text: string | Buffer) => {
  const file = path.join(tmp(), "缺陷.csv");
  fs.writeFileSync(file, text);
  return file;
};
/** "标题,描述,发现时间\n取消订单,库存没有恢复,2026/8/1\n" as Chinese Excel writes it. */
const GBK = Buffer.from("b1eacce22cc3e8caf62cb7a2cfd6cab1bce40ac8a1cffbb6a9b5a52cbfe2b4e6c3bbd3d0bbd6b8b42c323032362f382f310a", "hex");

test("tables: GBK, UTF-8 with a BOM and UTF-16 are recognised; other bytes are refused with advice", () => {
  assert.equal(decodeTable(GBK).encoding, "GBK");
  assert.match(decodeTable(GBK).text, /^标题,描述,发现时间\n取消订单,库存没有恢复/);
  assert.deepEqual(parseTable(decodeTable(Buffer.from("\uFEFF标题,描述\n甲,乙")).text), [["标题", "描述"], ["甲", "乙"]]);
  assert.match(decodeTable(Buffer.from("\uFEFF标题\t描述", "utf16le")).text, /标题\t描述/);
  assert.throws(() => decodeTable(Buffer.from([0x41, 0xff, 0xff, 0x0a])), /CSV UTF-8/);
});

test("tables: quoted cells keep commas, quotes and line breaks; blank rows go; an open quote is an error", () => {
  assert.deepEqual(parseTable('a,b\r\n"1,""x""\r\n第二行",2\r\n,\r\n'), [["a", "b"], ['1,"x"\r\n第二行', "2"]]);
  assert.deepEqual(parseTable("a;b\n1;2"), [["a", "b"], ["1", "2"]]);
  assert.throws(() => parseTable('a,b\n1,2\n"没有结束,3\n4,5'), /第 3 行/);
});

test("tables: HTML becomes text, code in angle brackets stays, images are counted", () => {
  assert.deepEqual(plainText("<p>第一步&nbsp;点击</p><p>A &amp; B<img src='x'></p>"), { text: "第一步 点击\nA & B", images: 1 });
  assert.equal(plainText("返回 List<String> 为空").text, "返回 List<String> 为空");
});

test("tables: dates in the usual spellings, also Excel's day number; impossible ones are refused", () => {
  for (const v of ["2026-08-01", "2026/8/1 10:20", "2026年8月1日", "20260801", "2026.8.1", "46235", "2026-08-01T10:00:00Z"]) assert.equal(parseDay(v), "2026-08-01", v);
  for (const v of ["", "上周", "2026-13-01", "2026-02-30", "8/1/2026"]) assert.equal(parseDay(v), null, v);
});

test("columns: known names are matched, a given one wins, an unknown one lists what there is", () => {
  assert.deepEqual(mapColumns(["Bug编号", "Bug标题", "重现步骤", "创建日期"]), { id: 0, title: 1, description: 2, found: 3 });
  assert.equal(mapColumns(["标题", "一句话"], ["标题=一句话"]).title, 1);
  assert.throws(() => mapColumns(["标题"], ["标题=概要"]), /没有“概要”这一列/);
  assert.throws(() => mapColumns(["标题"], ["题目=标题"]), /没有“题目”这一项/);
});

test("import: a missing column says which and how to name it", () => {
  assert.throws(() => readDefects(csv("名字,描述\n甲,乙")), /没有找到这些列：标题、发现时间[\s\S]*--column/);
});

test("import: production only, newest first, limited, with what was left out", () => {
  const t = readDefects(
    csv(["编号,标题,描述,创建时间,环境,关联提交", "1,旧,x,2026-01-02,生产环境,", "2,测试的,x,2026-03-01,测试环境,", "3,新,x,2026-05-01,线上,http://git/x/-/commit/ABCDEF1234", "4,预,x,2026-06-01,预生产,", "3,重复,x,2026-05-02,线上,", "5,没日期,x,上周,生产,", "6,中,x,2026-02-01,生产,"].join("\n")),
    { limit: 2 },
  );
  assert.deepEqual(t.defects.map((d) => d.id), ["3", "6"]);
  assert.deepEqual(t.defects[0].commits, ["abcdef1234"]);
  assert.deepEqual([t.rows, t.eligible], [7, 3]);
  assert.equal(t.problems.length, 2);
});

test("import: an environment column without production values asks for the value", () => {
  const file = csv("标题,描述,创建时间,环境\n甲,x,2026-01-02,PRD\n乙,x,2026-01-02,SIT");
  assert.throws(() => readDefects(file), /PRD、SIT[\s\S]*--env/);
  assert.deepEqual(readDefects(file, { env: "PRD" }).defects.map((d) => [d.id, d.generated]), [["D0001", true]]);
  assert.equal(readDefects(file, { allEnv: true }).eligible, 2);
});

test("requirements: a table or a directory of files named by number", () => {
  assert.deepEqual(readRequirements(csv("需求编号,标题,正文\nR1,取消,可以取消\nR2,空,")), [{ id: "R1", title: "取消", text: "可以取消" }]);
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "REQ-12 取消订单.md"), "# 取消订单\n正文");
  fs.writeFileSync(path.join(dir, "说明.docx"), "x");
  assert.deepEqual(readRequirements(dir), [{ id: "REQ-12", title: "取消订单", text: "# 取消订单\n正文" }]);
});

test("numbers in commit messages: whole numbers only, short plain ones need a marker", () => {
  assert.ok(mentions("fix BUG-102: 库存", "BUG-102"));
  assert.ok(!mentions("fix BUG-1024", "BUG-102"));
  assert.ok(mentions("修复bug#102 库存", "102"));
  assert.ok(!mentions("超时改为 102 秒", "102"));
  assert.ok(mentions("48213 修复库存", "48213"));
  assert.ok(!mentions("版本 1.48213", "48213"));
  assert.ok(mentions("修复BUG-102库存", "BUG-102"));
});

test("bulk imports: a commit that brings in much of the code", () => {
  const c = (hash: string, n: number, parents: string[] = []) => ({ hash, parents, day: "2020-01-01", message: "", files: Array.from({ length: n }, (_, i) => `f${i}`), added: hash === "b" ? n : 0 });
  assert.deepEqual([...bulkImports([c("a", 150, ["b"]), c("b", 120)], 120)], ["b"]);
});

function repo(): string {
  const dir = path.join(tmp(), "业务 系统");
  fs.mkdirSync(path.join(dir, "docs", "features", "20260101-cancel"), { recursive: true });
  fs.writeFileSync(path.join(dir, "docs", "features", "20260101-cancel", "spec.md"), "# 取消订单\n");
  fs.writeFileSync(path.join(dir, "OrderService.java"), "@Transactional\nclass OrderService {}\n");
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "BUG-1 init");
  return dir;
}

function run(cwd: string, home: string, ...args: string[]) {
  const main = path.resolve(import.meta.dirname, "../src/survey/main.ts");
  const r = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), main, ...args], { cwd, encoding: "utf8", env: { ...process.env, LAOSHI_HOME: home } });
  return { code: r.status, out: r.stdout + r.stderr };
}

test("commands: check writes fit.md; import shows the mapping and waits for --yes; a shallow clone stops", () => {
  const dir = repo();
  const home = tmp();
  const checked = run(dir, home, "check");
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /提交信息带编号（符合）/);
  assert.match(checked.out, /下一步：/);
  const survey = surveyDir(fs.realpathSync(dir), { LAOSHI_HOME: home });
  assert.ok(fs.existsSync(path.join(survey, "fit.md")));

  const file = csv(GBK);
  const asked = run(dir, home, "import", file);
  assert.equal(asked.code, 1);
  assert.match(asked.out, /标题 ← 标题[\s\S]*取消订单[\s\S]*--yes/);
  assert.ok(!fs.existsSync(path.join(survey, "survey.json")));
  const done = run(dir, home, "import", file, "--yes");
  assert.equal(done.code, 0, done.out);
  assert.equal(JSON.parse(fs.readFileSync(path.join(survey, "source", "defects.json"), "utf8"))[0].title, "取消订单");
  assert.equal(JSON.parse(fs.readFileSync(path.join(survey, "source", "requirements.json"), "utf8"))[0].id, "20260101-cancel");
  // Nothing is written into the business repository.
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }), "");

  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "2"], { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  const shallow = path.join(tmp(), "shallow");
  execFileSync("git", ["clone", "-q", "--depth", "1", `file://${dir}`, shallow], { stdio: "pipe" });
  const stopped = run(shallow, home, "check");
  assert.equal(stopped.code, 1);
  assert.match(stopped.out, /unshallow/);
});
