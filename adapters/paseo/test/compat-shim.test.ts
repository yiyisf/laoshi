// `paseo-req-kit` 2.0 thin shim package & `/req*` forwarding skills (U15, ADR 0005).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const SHIM_PKG = path.join(ROOT, "packages", "paseo-req-kit");
const SHIM_BIN = path.join(SHIM_PKG, "bin", "shim.mjs");
const START_SHIM_BIN = path.join(SHIM_PKG, "bin", "start-pipeline-shim.mjs");

test("paseo-req-kit 2.0 清单、薄转发 skill 结构与 ADR 0005 合规性", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(SHIM_PKG, "package.json"), "utf8")) as {
    name: string;
    dependencies: Record<string, string>;
    bin: Record<string, string>;
  };
  assert.equal(pkg.name, "paseo-req-kit");
  assert.equal(pkg.dependencies["@yiyi_zhang/laoshi"], "^1.0.0");
  assert.deepEqual(Object.keys(pkg.bin).sort(), ["paseo-req-kit", "req", "req-kit", "start-pipeline"]);

  const expectedForwards: Array<[string, string]> = [
    ["req", "/laoshi"],
    ["req-setup", "/laoshi-setup"],
    ["req-doctor", "/laoshi-doctor"],
    ["req-retro", "/laoshi-retro"],
  ];
  for (const [name, target] of expectedForwards) {
    const file = path.join(SHIM_PKG, "skills", name, "SKILL.md");
    assert.ok(fs.existsSync(file), `missing forwarding skill ${name}`);
    const content = fs.readFileSync(file, "utf8");
    const lines = content.trim().split("\n");
    assert.ok(lines.length <= 20, `${name} 应为薄转发 skill（<=20 行），当前 ${lines.length} 行`);
    assert.match(content, new RegExp(`^name:\\s*${name}$`, "m"));
    assert.ok(content.includes(target), `${name} 应提示并转发至 ${target}`);
  }
});

test("paseo-req-kit shim 转发命令行并同步安装与卸载 /req* 过渡转发 skill", () => {
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-compat-shim-")));
  try {
    const home = path.join(work, "laoshi-home");
    const skillsDir = path.join(work, "skills");
    const userHome = path.join(work, "user-home");
    fs.mkdirSync(userHome, { recursive: true });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      LAOSHI_HOME: home,
      LAOSHI_PASEO_BIN: "",
      LAOSHI_SHIM_TARGET: path.join(ROOT, "bin", "req.mjs"),
      LAOSHI_START_PIPELINE_TARGET: path.join(ROOT, "bin", "start-pipeline.mjs"),
    };

    const ver = spawnSync(process.execPath, [SHIM_BIN, "version"], { env, encoding: "utf8" });
    assert.equal(ver.status, 0, ver.stdout + ver.stderr);
    assert.match(ver.stdout, /^laoshi /);

    const startHelp = spawnSync(process.execPath, [START_SHIM_BIN, "--help"], { env, encoding: "utf8" });
    assert.equal(startHelp.status, 0, startHelp.stdout + startHelp.stderr);

    // Default install installs both /laoshi* and /req* forwarding skills into target.
    const inst = spawnSync(process.execPath, [SHIM_BIN, "install", "--platform", "paseo", "--no-plugin", "--home", home, "--target", skillsDir], {
      env,
      encoding: "utf8",
    });
    assert.equal(inst.status, 0, inst.stdout + inst.stderr);
    assert.ok(fs.existsSync(path.join(skillsDir, "laoshi", "SKILL.md")));
    for (const s of ["req", "req-setup", "req-doctor", "req-retro"]) {
      assert.ok(fs.existsSync(path.join(skillsDir, s, "SKILL.md")), `${s} installed`);
      assert.ok(fs.existsSync(path.join(skillsDir, s, ".req-kit-compat-install.json")), `${s} marker`);
    }

    // Uninstall removes both /laoshi* and /req* compat skills cleanly.
    const uninst = spawnSync(process.execPath, [SHIM_BIN, "install", "--uninstall", "--home", home, "--target", skillsDir], {
      env,
      encoding: "utf8",
    });
    assert.equal(uninst.status, 0, uninst.stdout + uninst.stderr);
    assert.ok(!fs.existsSync(path.join(skillsDir, "laoshi")));
    for (const s of ["req", "req-setup", "req-doctor", "req-retro"]) {
      assert.ok(!fs.existsSync(path.join(skillsDir, s)), `${s} removed`);
    }

    // --no-compat-skills skips installing /req* skills.
    const noCompat = spawnSync(
      process.execPath,
      [SHIM_BIN, "install", "--platform", "paseo", "--no-plugin", "--no-compat-skills", "--home", home, "--target", skillsDir],
      { env, encoding: "utf8" },
    );
    assert.equal(noCompat.status, 0, noCompat.stdout + noCompat.stderr);
    assert.ok(fs.existsSync(path.join(skillsDir, "laoshi", "SKILL.md")));
    assert.ok(!fs.existsSync(path.join(skillsDir, "req")));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});
