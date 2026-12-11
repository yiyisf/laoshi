// `laoshi team-server`: one Paseo daemon per person on a shared team server (ADR 0009,
// docs/design/team-server.md). Run as root on the server.
//
//   laoshi team-server add <账号> [--port <端口>] [--create-account] [--reset-password]
//   laoshi team-server remove <账号>
//   laoshi team-server list
//   laoshi team-server status
//   laoshi team-server proxy               write the reverse proxy config from the registry
//   laoshi team-server sync [--restart]    re-apply the team templates to every person
//   laoshi team-server report [--out <dir>] [--since 30d]   usage and governance across people
//
// Each person gets a system account, a daemon listening on 127.0.0.1:<port> under that account
// (systemd unit laoshi-paseo@<账号>), their own daemon password and their own laoshi install root.
// What the team shares comes from /etc/laoshi-team (LAOSHI_TEAM_ETC): team.json (settings),
// team.env (environment for every daemon: proxy, model endpoints and keys), paseo.json (merged
// into every daemon's config.json) and laoshi.json (every person's laoshi config).
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

export const UNIT = "laoshi-paseo";
const PASSWORD_ENV = "LAOSHI_DAEMON_PASSWORD";

/** Accounts as Linux accepts them (also AD accounts mapped by sssd with short names). */
export function validUser(user) {
  return typeof user === "string" && /^[a-z_][a-z0-9_.-]{0,31}$/.test(user);
}

/** Deep merge for plain objects; arrays and scalars from `over` replace. */
export function merge(base, over) {
  if (!isObject(base) || !isObject(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObject(v) && isObject(base[k]) ? merge(base[k], v) : v;
  return out;
}
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const DEFAULT_SETTINGS = {
  // "host": one name per person (wildcard DNS and certificate); "port": one public port per person.
  routing: "host",
  hostPattern: "{user}.paseo.example.com",
  publicHost: "paseo.example.com",
  publicPortBase: 17100,
  portRange: [17000, 17099],
  tls: { cert: "/etc/laoshi-team/tls/fullchain.pem", key: "/etc/laoshi-team/tls/privkey.pem" },
  paseoBin: "/opt/laoshi-team/node_modules/.bin/paseo",
  laoshiBin: "/opt/laoshi-team/node_modules/.bin/laoshi",
  proxyFormat: "nginx",
  proxyOut: "/etc/laoshi-team/proxy.conf",
  readySeconds: 180,
};

/** Everything the commands touch outside their arguments; tests replace it. */
export function defaultDeps(env = process.env) {
  return {
    etc: env.LAOSHI_TEAM_ETC || "/etc/laoshi-team",
    /** Runs a command; `user` runs it as that account (runuser), with that account's HOME. */
    exec(cmd, args, { user, home, env: extra = {}, input } = {}) {
      const childEnv = { PATH: process.env.PATH, LANG: process.env.LANG ?? "C.UTF-8", ...extra };
      const full = user ? ["runuser", ["-u", user, "--", "env", `HOME=${home}`, ...Object.entries(childEnv).map(([k, v]) => `${k}=${v}`), cmd, ...args]] : [cmd, args];
      const r = spawnSync(full[0], full[1], { encoding: "utf8", input, env: user ? process.env : { ...process.env, ...extra }, timeout: 10 * 60_000 });
      return { status: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}` };
    },
    /** The account's uid, gid and home, or null when it does not exist. */
    account(user) {
      const r = spawnSync("getent", ["passwd", user], { encoding: "utf8" });
      if (r.status !== 0) return null;
      const f = r.stdout.trim().split(":");
      return { uid: Number(f[2]), gid: Number(f[3]), home: f[5] };
    },
    chown(file, uid, gid) {
      fs.chownSync(file, uid, gid);
    },
    hash: null, // set from the Paseo install on first use (bcrypt, as Paseo stores the password)
    sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    log: (line) => console.log(line),
  };
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (fallback !== undefined && error.code === "ENOENT") return fallback;
    throw new Error(`读不了 ${file}：${error.message}`);
  }
}

export function loadTeam(deps) {
  const settings = merge(DEFAULT_SETTINGS, readJson(path.join(deps.etc, "team.json"), {}));
  return {
    settings,
    paseo: readJson(path.join(deps.etc, "paseo.json"), {}),
    laoshi: readJson(path.join(deps.etc, "laoshi.json"), {}),
    registry: readJson(path.join(deps.etc, "users.json"), { users: {} }),
  };
}

function saveRegistry(deps, registry) {
  fs.mkdirSync(deps.etc, { recursive: true });
  fs.writeFileSync(path.join(deps.etc, "users.json"), `${JSON.stringify(registry, null, 2)}\n`);
}

/** The address a person's clients use: host name and port as the Paseo client asks for them. */
export function publicAddress(settings, user, port) {
  if (settings.routing === "port") {
    const offset = port - settings.portRange[0];
    return { host: settings.publicHost, port: settings.publicPortBase + offset };
  }
  return { host: settings.hostPattern.replace("{user}", user), port: 443 };
}

export function nextPort(settings, registry) {
  const used = new Set(Object.values(registry.users).map((u) => u.port));
  for (let p = settings.portRange[0]; p <= settings.portRange[1]; p++) if (!used.has(p)) return p;
  throw new Error(`端口范围 ${settings.portRange.join("-")} 已用完，在 team.json 的 portRange 中放宽`);
}

/**
 * The person's daemon config: the team's paseo.json, then what must be per person. Voice
 * dictation is off unless the team turns it on: each daemon would download its own speech model
 * (about 630 MB, English only by default).
 */
export function paseoConfig(team, user, port, passwordHash, current = {}) {
  const { host } = publicAddress(team.settings, user, port);
  // Relay is left to the team template (and to the person, who may pair a phone in the app).
  const base = merge({ version: 1, features: { dictation: { enabled: false }, webUi: { enabled: true } } }, team.paseo);
  // Keep what the person changed in the app (e.g. relay pairing) unless the team sets it.
  const merged = merge(merge(current, base), {
    daemon: {
      listen: `127.0.0.1:${port}`,
      hostnames: [...new Set([...(team.paseo.daemon?.hostnames ?? []), host])],
      auth: { password: passwordHash },
    },
  });
  return merged;
}

export function laoshiConfig(team, port) {
  return merge(merge({ platform: { adapter: "paseo" } }, team.laoshi), {
    daemonUrl: `ws://127.0.0.1:${port}/ws`,
    daemonPasswordEnv: PASSWORD_ENV,
  });
}

function bcrypt(deps, settings) {
  if (deps.hash) return deps.hash;
  // Paseo depends on bcryptjs; use the copy next to the Paseo CLI the team installed.
  const real = fs.realpathSync(settings.paseoBin);
  const req = createRequire(real);
  let lib;
  for (const id of ["bcryptjs", "@getpaseo/server/node_modules/bcryptjs"]) {
    try {
      lib = req(id);
      break;
    } catch {
      // next
    }
  }
  if (!lib) throw new Error(`在 ${settings.paseoBin} 的安装目录里找不到 bcryptjs（Paseo 的依赖）`);
  deps.hash = (pw) => lib.hashSync(pw, 12);
  return deps.hash;
}

function writeOwned(deps, file, text, account, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let dir = path.dirname(file); dir.startsWith(account.home) && dir !== account.home; dir = path.dirname(dir)) deps.chown(dir, account.uid, account.gid);
  fs.writeFileSync(file, text, { mode });
  fs.chmodSync(file, mode);
  deps.chown(file, account.uid, account.gid);
}

function readEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** Writes the person's three files; returns the password when a new one was made. */
function applyPerson(deps, team, user, account, port, { resetPassword = false } = {}) {
  const paseoFile = path.join(account.home, ".paseo", "config.json");
  // Read by systemd as root before it switches to the account (EnvironmentFile): root only.
  const envFile = path.join(deps.etc, "users", `${user}.env`);
  const current = readJson(paseoFile, {});
  const env = readEnvFile(envFile);
  let password = null;
  let hash = current.daemon?.auth?.password;
  if (resetPassword || !hash || !env[PASSWORD_ENV]) {
    password = crypto.randomBytes(18).toString("base64url");
    hash = bcrypt(deps, team.settings)(password);
  }
  writeOwned(deps, paseoFile, `${JSON.stringify(paseoConfig(team, user, port, hash, current), null, 2)}\n`, account);
  // The daemon's own environment: who this is, and the password laoshi uses to reach the daemon.
  // Not PASEO_PASSWORD: in a foreground daemon that would override config.json.
  fs.mkdirSync(path.dirname(envFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(envFile, `LAOSHI_USER=${user}\n${PASSWORD_ENV}=${password ?? env[PASSWORD_ENV]}\n`, { mode: 0o600 });
  fs.chmodSync(envFile, 0o600);
  writeOwned(deps, path.join(account.home, ".laoshi", "config.json"), `${JSON.stringify(laoshiConfig(team, port), null, 2)}\n`, account, 0o644);
  return password;
}

function waitReady(deps, settings, user, account) {
  for (let waited = 0; waited <= settings.readySeconds; waited += 3) {
    // Health answers before the WebSocket accepts sessions (503 while starting): ask for agents.
    if (deps.exec(settings.paseoBin, ["ls", "-a", "--json"], { user, home: account.home }).status === 0) return true;
    deps.sleep(3000);
  }
  return false;
}

export function add(deps, user, opts = {}) {
  if (!validUser(user)) throw new Error(`账号名不合法：${user}`);
  const team = loadTeam(deps);
  const { settings, registry } = team;
  let account = deps.account(user);
  if (!account) {
    if (!opts.createAccount) throw new Error(`系统里没有账号 ${user}。域账号请先确认 sssd 能解析（getent passwd ${user}）；本地账号加 --create-account`);
    const r = deps.exec("useradd", ["--create-home", "--shell", "/bin/bash", user]);
    if (r.status !== 0) throw new Error(`创建账号失败：${r.out}`);
    account = deps.account(user);
  }
  if (!fs.existsSync(account.home)) {
    const r = deps.exec("mkhomedir_helper", [user]);
    if (r.status !== 0) throw new Error(`账号 ${user} 没有主目录 ${account.home}，创建失败：${r.out}`);
  }
  const known = registry.users[user];
  const port = opts.port ?? known?.port ?? nextPort(settings, registry);
  if (Object.entries(registry.users).some(([u, v]) => u !== user && v.port === port)) throw new Error(`端口 ${port} 已分配给别人`);
  registry.users[user] = { port, added: known?.added ?? new Date().toISOString() };
  saveRegistry(deps, registry);

  const password = applyPerson(deps, team, user, account, port, { resetPassword: opts.resetPassword });
  const unit = `${UNIT}@${user}`;
  let r = deps.exec("systemctl", ["enable", "--now", unit]);
  if (r.status !== 0) throw new Error(`启动 ${unit} 失败：${r.out}`);
  if (known && password) deps.exec("systemctl", ["restart", unit]); // a new password needs a restart
  if (!waitReady(deps, settings, user, account)) throw new Error(`${unit} 在 ${settings.readySeconds} 秒内没有就绪，看 journalctl -u ${unit}`);
  // Skills, the requirement plugin (installed into this person's daemon) and the install record.
  r = deps.exec(settings.laoshiBin, ["install", "--platform", "paseo"], { user, home: account.home, env: { LAOSHI_HOME: path.join(account.home, ".laoshi") } });
  if (r.status !== 0) throw new Error(`为 ${user} 安装 laoshi 失败：${r.out}`);
  writeProxy(deps, loadTeam(deps));

  const addr = publicAddress(settings, user, port);
  deps.log(`✓ ${user}：daemon ${unit} 已就绪（127.0.0.1:${port}）`);
  deps.log(`  Paseo 客户端：设置 → 添加主机 → Direct connection：主机 ${addr.host}，端口 ${addr.port}，打开 Use SSL`);
  deps.log(`  浏览器：https://${addr.host}${addr.port === 443 ? "" : `:${addr.port}`}/`);
  if (password) deps.log(`  daemon 密码（只显示这一次，请当面或经安全渠道交给本人）：${password}`);
  else deps.log("  daemon 密码不变（重新生成加 --reset-password）");
  deps.log(`  反向代理配置已更新：${settings.proxyOut}，重新加载代理后生效`);
  return { port, password };
}

export function remove(deps, user) {
  const team = loadTeam(deps);
  if (!team.registry.users[user]) throw new Error(`${user} 不在名单里（${path.join(deps.etc, "users.json")}）`);
  deps.exec("systemctl", ["disable", "--now", `${UNIT}@${user}`]);
  delete team.registry.users[user];
  saveRegistry(deps, team.registry);
  writeProxy(deps, loadTeam(deps));
  deps.log(`✓ 已停用 ${user} 的 daemon，并从反向代理中移除。主目录中的代码、对话和需求记录保留，需要时手动删除`);
}

/** Re-applies the team templates to everyone (after editing paseo.json / laoshi.json, or upgrading). */
export function sync(deps, { restart = false } = {}) {
  const team = loadTeam(deps);
  for (const [user, { port }] of Object.entries(team.registry.users)) {
    const account = deps.account(user);
    if (!account) {
      deps.log(`✗ ${user}：系统里找不到这个账号，跳过`);
      continue;
    }
    applyPerson(deps, team, user, account, port);
    const unit = `${UNIT}@${user}`;
    // reload applies provider definitions and the other runtime-safe settings without stopping agents.
    const r = restart ? deps.exec("systemctl", ["restart", unit]) : deps.exec(team.settings.paseoBin, ["daemon", "reload"], { user, home: account.home });
    const installed = restart && !waitReady(deps, team.settings, user, account) ? { status: 1, out: "daemon 没有就绪" } : deps.exec(team.settings.laoshiBin, ["install", "--platform", "paseo"], { user, home: account.home, env: { LAOSHI_HOME: path.join(account.home, ".laoshi") } });
    deps.log(`${r.status === 0 && installed.status === 0 ? "✓" : "✗"} ${user}${r.status === 0 ? "" : `：${restart ? "重启" : "重新加载"}失败 ${r.out.trim().split("\n").pop()}`}${installed.status === 0 ? "" : `：laoshi 刷新失败 ${installed.out.trim().split("\n").pop()}`}`);
  }
  writeProxy(deps, loadTeam(deps));
}

export function list(deps) {
  const team = loadTeam(deps);
  const rows = Object.entries(team.registry.users).map(([user, { port }]) => {
    const a = publicAddress(team.settings, user, port);
    return `${user}\t127.0.0.1:${port}\t${a.host}:${a.port}`;
  });
  deps.log(rows.length === 0 ? "还没有人。添加：laoshi team-server add <账号>" : ["账号\tdaemon\t客户端地址", ...rows].join("\n"));
}

export function status(deps) {
  const team = loadTeam(deps);
  for (const [user] of Object.entries(team.registry.users)) {
    const account = deps.account(user);
    const active = deps.exec("systemctl", ["is-active", `${UNIT}@${user}`]).out.trim();
    const ready = account && active === "active" ? deps.exec(team.settings.paseoBin, ["ls", "-a", "--json"], { user, home: account.home }).status === 0 : false;
    deps.log(`${ready ? "✓" : "✗"} ${user}：服务 ${active || "未知"}${active === "active" && !ready ? "，但连接不上（启动中，或看 journalctl）" : ""}`);
  }
}

/** Usage and governance across everyone: each person's export, merged into one report. */
export function report(deps, { out, since = "30d" } = {}) {
  const team = loadTeam(deps);
  const dir = path.resolve(out ?? `laoshi-team-report-${new Date().toISOString().slice(0, 10)}`);
  const parts = path.join(dir, "exports");
  fs.mkdirSync(parts, { recursive: true });
  const stats = [];
  const governance = [];
  for (const [user] of Object.entries(team.registry.users)) {
    const account = deps.account(user);
    if (!account) continue;
    const env = { LAOSHI_HOME: path.join(account.home, ".laoshi") };
    // Written by the person's account into a file only it can write, then copied out by root.
    const tmp = path.join(account.home, ".laoshi", "team-export");
    fs.mkdirSync(tmp, { recursive: true });
    deps.chown(tmp, account.uid, account.gid);
    for (const [kind, list] of [["stats", stats], ["governance", governance]]) {
      const file = path.join(tmp, `${kind}.json`);
      const r = deps.exec(team.settings.laoshiBin, [kind, "--since", since, "--export", file], { user, home: account.home, env });
      if (r.status === 0 && fs.existsSync(file)) {
        const copy = path.join(parts, `${kind}-${user}.json`);
        fs.copyFileSync(file, copy);
        list.push(copy);
      } else deps.log(`✗ ${user}：导出 ${kind} 失败 ${r.out.trim().split("\n").pop() ?? ""}`);
    }
  }
  const env = { LAOSHI_HOME: path.join(dir, "home") };
  if (stats.length > 0) deps.exec(team.settings.laoshiBin, ["stats", "--merge", ...stats, "--report", "--out", path.join(dir, "stats")], { env });
  if (governance.length > 0) deps.exec(team.settings.laoshiBin, ["governance", "--merge", ...governance, "--report", "--out", path.join(dir, "governance")], { env });
  deps.log(`✓ 汇总了 ${stats.length} 人的运行记录、${governance.length} 人的合规记录：${dir}`);
  return dir;
}

/** Reverse proxy config: TLS, WebSocket upgrade, no buffering, long timeouts, 404 for unknown names. */
export function proxyConfig(team) {
  const { settings, registry } = team;
  const people = Object.entries(registry.users).sort(([a], [b]) => a.localeCompare(b));
  if (settings.proxyFormat === "caddy") {
    const blocks = people.map(([user, { port }]) => {
      const a = publicAddress(settings, user, port);
      return `${a.host}:${a.port} {\n\ttls ${settings.tls.cert} ${settings.tls.key}\n\treverse_proxy 127.0.0.1:${port} {\n\t\tflush_interval -1\n\t}\n}`;
    });
    return [`# laoshi team-server 生成，不要手改（laoshi team-server proxy 重新生成）`, ...blocks, ""].join("\n\n");
  }
  const servers = people.map(([user, { port }]) => {
    const a = publicAddress(settings, user, port);
    return [
      "server {",
      `    listen ${a.port} ssl;`,
      `    server_name ${a.host};`,
      `    ssl_certificate ${settings.tls.cert};`,
      `    ssl_certificate_key ${settings.tls.key};`,
      "    location / {",
      `        proxy_pass http://127.0.0.1:${port};`,
      "        proxy_http_version 1.1;",
      "        proxy_set_header Upgrade $http_upgrade;",
      "        proxy_set_header Connection $connection_upgrade;",
      "        proxy_set_header Host $host;",
      "        proxy_set_header X-Forwarded-Proto $scheme;",
      "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
      "        proxy_buffering off;",
      "        proxy_read_timeout 1d;",
      "        proxy_send_timeout 1d;",
      "    }",
      "}",
    ].join("\n");
  });
  const listens = [...new Set(people.map(([user, { port }]) => publicAddress(settings, user, port).port))];
  const fallback = listens.map((p) => `server {\n    listen ${p} ssl default_server;\n    server_name _;\n    ssl_certificate ${settings.tls.cert};\n    ssl_certificate_key ${settings.tls.key};\n    return 404;\n}`);
  return [
    "# laoshi team-server 生成，不要手改（laoshi team-server proxy 重新生成）",
    "map $http_upgrade $connection_upgrade {\n    default upgrade;\n    ''      close;\n}",
    ...(settings.routing === "host" ? fallback : []),
    ...servers,
    "",
  ].join("\n\n");
}

export function writeProxy(deps, team = loadTeam(deps)) {
  fs.mkdirSync(path.dirname(team.settings.proxyOut), { recursive: true });
  fs.writeFileSync(team.settings.proxyOut, proxyConfig(team));
  return team.settings.proxyOut;
}

const HELP = `用法（在团队服务器上以 root 运行）：
  laoshi team-server add <账号> [--port <端口>] [--create-account] [--reset-password]
  laoshi team-server remove <账号>
  laoshi team-server list | status
  laoshi team-server proxy                 按名单重新生成反向代理配置
  laoshi team-server sync [--restart]      把团队模板重新应用到每个人（默认只重新加载，不打断运行中的 agent）
  laoshi team-server report [--out <目录>] [--since 30d]
团队配置目录：/etc/laoshi-team（LAOSHI_TEAM_ETC），说明见 docs/guide/团队服务部署.md`;

export function main(argv, deps = defaultDeps()) {
  const [cmd, ...rest] = argv;
  const flag = (name) => rest.includes(name);
  const value = (name) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const positional = rest.filter((a, i) => !a.startsWith("--") && !(i > 0 && ["--port", "--out", "--since"].includes(rest[i - 1])));
  switch (cmd) {
    case "add": {
      const port = value("--port");
      add(deps, positional[0], { port: port ? Number(port) : undefined, createAccount: flag("--create-account"), resetPassword: flag("--reset-password") });
      return 0;
    }
    case "remove":
      remove(deps, positional[0]);
      return 0;
    case "list":
      list(deps);
      return 0;
    case "status":
      status(deps);
      return 0;
    case "proxy":
      deps.log(`✓ 已写入 ${writeProxy(deps)}，重新加载代理后生效`);
      return 0;
    case "sync":
      sync(deps, { restart: flag("--restart") });
      return 0;
    case "report":
      report(deps, { out: value("--out"), since: value("--since") });
      return 0;
    default:
      console.log(HELP);
      return cmd && cmd !== "help" && cmd !== "--help" ? 1 : 0;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`✗ ${error.message}`);
    process.exitCode = 1;
  }
}
