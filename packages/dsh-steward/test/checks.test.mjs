// Where a check command runs: dsh's own shell, or cmd.exe where that shell is PowerShell.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { cmdLine, runCheck, usesCmd } from "../lib/checks.mjs";

/** dsh's services, as far as a check needs them. `end` settles a spawned process. */
function host({ shell, end = () => ({ exitCode: 0 }), stderr = "", confine }) {
  const seen = { spawned: [], confined: [], shell: [] };
  const services = {
    subprocess: {
      spawn(spec) {
        seen.spawned.push(spec);
        return { done: Promise.resolve().then(() => end(spec)), collected: { stdout: { readFrom: () => ({ text: "out" }) }, stderr: { readFrom: () => ({ text: stderr }) } } };
      },
    },
    sandbox: { confine: confine ?? (async (argv, policy) => (seen.confined.push(policy), { argv: ["runner", "--", ...argv], runnerFailureRules: [{ allowedExitCodes: [127], fatalSignatures: ["windows-acl-run:"] }] })) },
  };
  const full = {
    resolve: (r) => r,
    execute: async (spec) => (seen.shell.push(spec), { result: async () => ({ exitCode: 0, stdout: { text: "from shell" } }) }),
    ...shell,
  };
  return { ctx: { shell: full, get: (n) => services[n] }, seen };
}
const request = (extra) => ({ command: 'node -e "1" && echo ok', cwd: "/w", timeoutMs: 5000, signal: new AbortController().signal, sandboxPolicy: { mode: "workspace-write", workspaceRoot: "/w" }, ...extra });
const PWSH = { program: { dialect: "pwsh", executable: "powershell.exe" } };

test("PowerShell is replaced by cmd.exe on Windows only; any other shell is kept", async () => {
  assert.equal(usesCmd(host({ shell: PWSH }).ctx, "win32"), true);
  assert.equal(usesCmd(host({ shell: { pwshPath: "powershell.exe" } }).ctx, "win32"), true); // dsh 0.2
  assert.equal(usesCmd(host({ shell: PWSH }).ctx, "linux"), false);
  const { ctx, seen } = host({ shell: { program: { dialect: "bash", executable: "bash" } } });
  assert.equal((await runCheck(ctx, request(), "win32")).output, "from shell");
  assert.equal(seen.spawned.length, 0);
});

test("a check in cmd.exe stays in the sandbox, unless the chat has full access", async () => {
  const { ctx, seen } = host({ shell: PWSH });
  assert.deepEqual(await runCheck(ctx, request(), "win32"), { ok: true, code: 0, timedOut: false, output: "out" });
  assert.equal(seen.spawned[0].argv[0], "runner");
  assert.equal(seen.confined[0].workspaceRoot, "/w");
  await runCheck(ctx, request({ sandboxPolicy: { mode: "danger-full-access", workspaceRoot: "/w" } }), "win32");
  assert.equal(seen.spawned[1].argv[0], cmdLine("x").argv[0]);
  assert.equal(seen.confined.length, 1);
  assert.equal(seen.shell.length, 0);
});

test("a sandbox that does not start is said plainly, not reported as a failed check", async () => {
  const { ctx } = host({ shell: PWSH, end: () => ({ exitCode: 127 }), stderr: "windows-acl-run: CreateProcessAsUserW failed (Win32 5)" });
  await assert.rejects(runCheck(ctx, request(), "win32"), /没有运行.*Win32 5.*完全权限/);
  const own = host({ shell: { execute: async () => { throw Object.assign(new Error("sandbox mode … Runner failure: windows-acl-run: x"), { code: "SANDBOX_UNAVAILABLE" }); } } });
  await assert.rejects(runCheck(own.ctx, request(), "linux"), /没有运行.*windows-acl-run: x/);
  const failed = host({ shell: PWSH, end: () => ({ exitCode: 1 }), stderr: "1 test failed" });
  assert.deepEqual(await runCheck(failed.ctx, request(), "win32"), { ok: false, code: 1, timedOut: false, output: "out\n1 test failed" });
});

test("what the Windows sandbox refuses is not blamed on the code; outside the sandbox it is a plain failure", async () => {
  for (const stderr of ["Error: spawn EPERM", "Error: spawn node.exe EPERM", "bash.exe: *** fatal error - NtCreateDirectoryObject(x): 0xC0000022", "bash.exe: *** fatal error - couldn't create signal pipe, Win32 error 5"]) {
    const { ctx } = host({ shell: PWSH, end: () => ({ exitCode: 1 }), stderr });
    await assert.rejects(runCheck(ctx, request(), "win32"), /和代码对不对无关.*完全权限/);
    assert.equal((await runCheck(ctx, request({ sandboxPolicy: { mode: "danger-full-access", workspaceRoot: "/w" } }), "win32")).ok, false);
  }
});

test("a check that runs too long is a timeout", async () => {
  const { ctx } = host({ shell: PWSH, end: (spec) => new Promise((resolve) => spec.signal.addEventListener("abort", () => resolve({ exitCode: 1 }))) });
  const alive = setTimeout(() => {}, 5000); // the deadline's own timer does not keep the process up
  const r = await runCheck(ctx, request({ timeoutMs: 30 }), "win32").finally(() => clearTimeout(alive));
  assert.deepEqual([r.ok, r.timedOut], [false, true]);
});

test("cmd.exe reads quotes and && as written, and gives the last exit code", { skip: process.platform !== "win32" }, async () => {
  const run = (command) =>
    new Promise((resolve) => {
      const { argv, env } = cmdLine(command);
      const child = spawn(argv[0], argv.slice(1), { env: { ...process.env, ...env } });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("close", (code) => resolve([code, out.trim().split(/\s*\r?\n/)]));
    });
  assert.deepEqual(await run(`node -e "console.log('a  b')" && echo 中文`), [0, ["a  b", "中文"]]);
  assert.equal((await run('node -e "process.exit(3)"'))[0], 3);
  assert.equal((await run("npm --version && node -e \"process.exit(4)\""))[0], 4);
});
