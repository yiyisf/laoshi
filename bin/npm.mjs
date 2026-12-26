// Running npm for the installer and the updater. On Windows npm runs through cmd.exe, never
// PowerShell. Tests: LAOSHI_NPM is a script standing in for npm.
import { spawnSync } from "node:child_process";

export const WINDOWS = process.platform === "win32";

/** The environment for npm: without the settings npx adds for itself; the registry set explicitly. */
export function childEnv(registry) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    const k = key.toLowerCase();
    if (["npm_config_package", "npm_config_yes", "npm_config_call", "npm_config_local_prefix", "npm_command", "npm_package_json", "npm_config_registry"].includes(k) || k.startsWith("npm_lifecycle_")) delete env[key];
  }
  if (registry) env.npm_config_registry = registry;
  return env;
}

const quoteForCmd = (args) => args.map((a) => (/[\s&()^|<>"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a));

/** Runs a command; on Windows the npm.cmd shim needs cmd.exe (the shell node uses there). */
export function run(command, args, { inherit = false, env = childEnv(null), timeout = 900_000, cwd } = {}) {
  const shell = WINDOWS && !/\.exe$/i.test(command);
  const r = spawnSync(command, shell ? quoteForCmd(args) : args, { encoding: "utf8", windowsHide: true, shell, env, timeout, cwd, stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"] });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

export function npm(args, options = {}) {
  const fake = process.env.LAOSHI_NPM?.trim();
  if (fake) return run(process.execPath, [fake, ...args], options);
  return run(WINDOWS ? "npm.cmd" : "npm", args, options);
}
