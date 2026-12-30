// How a check command is run on this machine. dsh's own shell is used wherever it can be; on Windows
// that shell is PowerShell, which company machines often forbid outright, so checks go through
// cmd.exe there. Either way the command stays in dsh's sandbox, in the mode the chat has.

const MAX_OUTPUT = 64_000;

/** dsh 0.2 does not name its shell's dialect; its PowerShell executor has a `pwshPath`. */
const isPowerShell = (shell) => (shell.program ? shell.program.dialect === "pwsh" : typeof shell.pwshPath === "string");

/** Whether checks are written for cmd.exe rather than for dsh's own shell. */
export const usesCmd = (ctx, platform = process.platform) => platform === "win32" && isPowerShell(ctx.shell) && Boolean(ctx.get("subprocess"));

const ADVICE = "可以在这个对话的权限里改为“完全权限”再点重试，检查命令就不经过沙箱；或者换一个不受影响的检查命令。";

/** The sandbox itself did not start: nothing about the code was checked, and no rework can fix it. */
const sandboxBroken = (detail) => new Error(`检查命令没有运行：dsh 的沙箱在这台机器上启动不了它（${String(detail).trim().slice(0, 300)}）。${ADVICE}`);

/**
 * What dsh's Windows sandbox does not let a command do, whatever the code is like: Node starting a
 * process it talks to through pipes (most test runners), and Git Bash creating its shared objects.
 */
const REFUSED = [/\bspawn(?:Sync)? (?:\S+ )?EPERM\b/, /fatal error - (?:NtCreateDirectoryObject|couldn't create signal pipe).*/];
const refusedBySandbox = (text) => REFUSED.map((re) => re.exec(text)?.[0]).find(Boolean);

/**
 * The command travels in a variable that cmd.exe expands before it parses the line. As an argument
 * its quotes would be escaped the way C programs expect, which cmd.exe does not understand.
 */
export function cmdLine(command, env = process.env) {
  return {
    argv: [env.ComSpec || "cmd.exe", "/d", "/s", "/c", "%STEWARD_CHECK%"],
    // UTF-8 for cmd.exe's own messages, which are in the system's code page otherwise.
    env: { NO_COLOR: "1", STEWARD_CHECK: `chcp 65001 >nul 2>nul & ${command}` },
  };
}

async function runInCmd(ctx, { command, cwd, signal, timeoutMs, sandboxPolicy, env: extra }) {
  const { argv: plain, env: own } = cmdLine(command);
  const env = { ...extra, ...own };
  let argv = plain;
  let rules = null; // what tells that the sandbox failed; null outside it
  if (sandboxPolicy && sandboxPolicy.mode !== "danger-full-access") {
    const sandbox = ctx.get("sandbox");
    if (!sandbox) throw sandboxBroken("没有可用的沙箱");
    const confined = await sandbox.confine(plain, sandboxPolicy, signal);
    argv = confined.argv;
    rules = confined.runnerFailureRules ?? [];
  }
  const deadline = AbortSignal.timeout(timeoutMs);
  const collect = { maxBytes: MAX_OUTPUT };
  const handle = ctx.get("subprocess").spawn({ argv, cwd, env, stdio: { stdin: "ignore", stdout: collect, stderr: collect }, graceMs: 3000, signal: AbortSignal.any([signal, deadline]) });
  let exitCode = null;
  try {
    ({ exitCode } = await handle.done);
  } catch (e) {
    if (!signal.aborted && !deadline.aborted) throw e;
  }
  const [stdout, stderr] = [handle.collected.stdout, handle.collected.stderr].map((r) => r?.readFrom(0).text ?? "");
  const broken = exitCode && stderr.split(/\r?\n/).find((line) => rules?.some((r) => (!r.allowedExitCodes || r.allowedExitCodes.includes(exitCode)) && r.fatalSignatures.some((s) => s.trim() && line.toLowerCase().includes(s.toLowerCase()))));
  if (broken) throw sandboxBroken(broken);
  // Windows ends a process with an exit code of 1, not with a signal.
  const timedOut = deadline.aborted && exitCode !== 0;
  const refused = rules && exitCode && !timedOut && !signal.aborted && refusedBySandbox(`${stdout}\n${stderr}`);
  if (refused) throw new Error(`检查没有得到结果：dsh 的沙箱不允许 \`${command}\` 启动它需要的程序（${refused.slice(0, 200)}），和代码对不对无关。${ADVICE}`);
  return { exitCode, timedOut, aborted: signal.aborted, stdout: { text: stdout }, stderr: { text: stderr } };
}

async function runInShell(ctx, { command, cwd, signal, timeoutMs, sandboxPolicy, env }) {
  const spec = ctx.shell.resolve({ command, workdir: cwd, timeoutMs, signal, ...(env ? { env } : {}), ...(sandboxPolicy ? { sandboxPolicy } : {}) });
  try {
    return await (await ctx.shell.execute(spec)).result();
  } catch (e) {
    throw e?.code === "SANDBOX_UNAVAILABLE" ? sandboxBroken(e.message.split("Runner failure: ").at(-1)) : e;
  }
}

export async function runCheck(ctx, request, platform = process.platform) {
  const r = await (usesCmd(ctx, platform) ? runInCmd : runInShell)(ctx, request);
  const output = [r.stdout?.text, r.stderr?.text].filter((s) => s?.trim()).join("\n");
  return { ok: r.exitCode === 0 && !r.timedOut && !r.aborted, code: r.exitCode, timedOut: r.timedOut, output };
}
