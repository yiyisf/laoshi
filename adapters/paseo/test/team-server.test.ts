import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test as nodeTest } from "node:test";
// @ts-expect-error plain ESM script without types
import * as team from "../team-server/laoshi-team.mjs";

// The team server runs on Linux (systemd, runuser, file modes); these tests do not apply on Windows.
const skip = process.platform === "win32" ? "团队服务器只支持 Linux" : false;
const test = (name: string, fn: () => void) => nodeTest(name, { skip }, fn);

interface Call {
  cmd: string;
  args: string[];
  user?: string;
  env?: Record<string, string>;
}

/** A team server in temporary directories: accounts, systemctl and runuser are recorded, not run. */
function server(settings: Record<string, unknown> = {}, paseo: Record<string, unknown> = { daemon: { relay: { enabled: false } } }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "laoshi-team-"));
  const etc = path.join(root, "etc");
  fs.mkdirSync(etc);
  fs.writeFileSync(
    path.join(etc, "team.json"),
    JSON.stringify({ hostPattern: "{user}.paseo.corp.test", proxyOut: path.join(etc, "proxy.conf"), paseoBin: "/opt/paseo", laoshiBin: "/opt/laoshi", ...settings }),
  );
  fs.writeFileSync(path.join(etc, "paseo.json"), JSON.stringify(paseo));
  fs.writeFileSync(path.join(etc, "laoshi.json"), JSON.stringify({ agents: { builder: { provider: "claude/intranet" } }, archiveStepAgents: true }));
  const accounts = new Set(["alice", "bob"]);
  const calls: Call[] = [];
  const logs: string[] = [];
  let n = 0;
  const deps = {
    etc,
    exec(cmd: string, args: string[], opts: { user?: string; env?: Record<string, string> } = {}) {
      calls.push({ cmd, args, user: opts.user, env: opts.env });
      if (cmd === "useradd") accounts.add(args[args.length - 1]);
      return { status: 0, out: cmd === "systemctl" && args[0] === "is-active" ? "active\n" : "" };
    },
    account: (user: string) => (accounts.has(user) ? { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0, home: path.join(root, "home", user) } : null),
    chown() {},
    hash: (pw: string) => `$2b$12$fake-${pw}-${++n}`,
    sleep() {},
    log: (line: string) => logs.push(line),
  };
  for (const u of accounts) fs.mkdirSync(path.join(root, "home", u), { recursive: true });
  const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
  return { root, etc, deps, calls, logs, read, home: (u: string) => path.join(root, "home", u) };
}

test("团队服务器：add 为一个人分配端口、写 daemon 配置、环境文件、laoshi 配置，启动服务并安装 laoshi", () => {
  const s = server();
  const { port, password } = team.add(s.deps, "alice");
  assert.equal(port, 17000);
  assert.match(password, /^[A-Za-z0-9_-]{24}$/);

  const paseo = s.read(path.join(s.home("alice"), ".paseo", "config.json"));
  assert.equal(paseo.daemon.listen, "127.0.0.1:17000", "只监听本机，经反向代理访问");
  assert.deepEqual(paseo.daemon.hostnames, ["alice.paseo.corp.test"]);
  assert.match(paseo.daemon.auth.password, /^\$2b\$12\$fake-/, "密码以 bcrypt 散列写进 config.json");
  assert.equal(paseo.features.dictation.enabled, false, "默认关闭语音听写：否则每人下载约 630 MB 的模型");
  assert.equal(paseo.features.webUi.enabled, true, "浏览器版客户端需要");
  assert.equal(paseo.daemon.relay.enabled, false, "团队模板里的设置生效");
  assert.equal(fs.statSync(path.join(s.home("alice"), ".paseo", "config.json")).mode & 0o777, 0o600);

  const envFile = path.join(s.etc, "users", "alice.env");
  assert.equal(fs.readFileSync(envFile, "utf8"), `LAOSHI_USER=alice\nLAOSHI_DAEMON_PASSWORD=${password}\n`);
  assert.equal(fs.statSync(envFile).mode & 0o777, 0o600, "systemd 以 root 读取，使用者不需要读权限");
  assert.doesNotMatch(fs.readFileSync(envFile, "utf8"), /PASEO_/, "PASEO_* 会在前台 daemon 中覆盖 config.json");

  const laoshi = s.read(path.join(s.home("alice"), ".laoshi", "config.json"));
  assert.equal(laoshi.daemonUrl, "ws://127.0.0.1:17000/ws");
  assert.equal(laoshi.daemonPasswordEnv, "LAOSHI_DAEMON_PASSWORD");
  assert.equal(laoshi.agents.builder.provider, "claude/intranet", "团队统一的模型配置");
  assert.equal(laoshi.platform.adapter, "paseo");

  const summary = s.calls.map((c) => `${c.user ?? "root"}: ${c.cmd} ${c.args.join(" ")}`);
  assert.deepEqual(summary, [
    "root: systemctl enable --now laoshi-paseo@alice",
    "alice: /opt/paseo ls -a --json",
    "alice: /opt/laoshi install --platform paseo",
  ]);
  assert.equal(s.calls[2].env?.LAOSHI_HOME, path.join(s.home("alice"), ".laoshi"));
  assert.ok(s.logs.some((l) => l.includes("Direct connection：主机 alice.paseo.corp.test，端口 443，打开 Use SSL")));
  assert.ok(s.logs.some((l) => l.includes(password)), "新密码只在这里显示一次");
});

test("团队服务器：再次 add 保留端口和密码；--reset-password 换密码并重启；第二个人分到下一个端口", () => {
  const s = server();
  const first = team.add(s.deps, "alice");
  const hash = s.read(path.join(s.home("alice"), ".paseo", "config.json")).daemon.auth.password;
  s.calls.length = 0;

  const again = team.add(s.deps, "alice");
  assert.equal(again.port, first.port);
  assert.equal(again.password, null, "密码不变，也不再显示");
  assert.equal(s.read(path.join(s.home("alice"), ".paseo", "config.json")).daemon.auth.password, hash);
  assert.ok(!s.calls.some((c) => c.args[0] === "restart"));

  const reset = team.add(s.deps, "alice", { resetPassword: true });
  assert.notEqual(reset.password, first.password);
  assert.ok(s.calls.some((c) => c.cmd === "systemctl" && c.args.join(" ") === "restart laoshi-paseo@alice"), "新密码要重启才生效");
  assert.match(fs.readFileSync(path.join(s.etc, "users", "alice.env"), "utf8"), new RegExp(`LAOSHI_DAEMON_PASSWORD=${reset.password}`));

  assert.equal(team.add(s.deps, "bob").port, 17001);
  assert.throws(() => team.add(s.deps, "bob", { port: 17000 }), /端口 17000 已分配给别人/);
});

test("团队服务器：账号不存在时说明怎么办；本地账号可以 --create-account；非法账号名拒绝", () => {
  const s = server();
  assert.throws(() => team.add(s.deps, "carol"), /没有账号 carol。域账号请先确认 sssd 能解析/);
  fs.mkdirSync(s.home("carol"), { recursive: true });
  team.add(s.deps, "carol", { createAccount: true });
  assert.ok(s.calls.some((c) => c.cmd === "useradd" && c.args.includes("carol")));
  assert.throws(() => team.add(s.deps, "Bad Name"), /账号名不合法/);
  assert.equal(team.validUser("zhang.san"), true);
});

test("团队服务器：反向代理配置——每人一个主机名、WebSocket 升级、不缓冲、未知主机名返回 404", () => {
  const s = server();
  team.add(s.deps, "alice");
  team.add(s.deps, "bob");
  const conf = fs.readFileSync(path.join(s.etc, "proxy.conf"), "utf8");
  assert.match(conf, /server_name alice\.paseo\.corp\.test;[\s\S]*?proxy_pass http:\/\/127\.0\.0\.1:17000;/);
  assert.match(conf, /server_name bob\.paseo\.corp\.test;[\s\S]*?proxy_pass http:\/\/127\.0\.0\.1:17001;/);
  assert.match(conf, /proxy_set_header Upgrade \$http_upgrade;/);
  assert.match(conf, /proxy_buffering off;/);
  assert.match(conf, /proxy_read_timeout 1d;/);
  assert.match(conf, /listen 443 ssl default_server;\n    server_name _;[\s\S]*?return 404;/, "实测：没有兜底时，未知主机名得到空的 200");

  const caddy = team.proxyConfig({ ...team.loadTeam(s.deps), settings: { ...team.loadTeam(s.deps).settings, proxyFormat: "caddy" } });
  assert.match(caddy, /alice\.paseo\.corp\.test:443 \{\n\ttls [^\n]+\n\treverse_proxy 127\.0\.0\.1:17000 \{\n\t\tflush_interval -1/);

  team.remove(s.deps, "bob");
  assert.ok(s.calls.some((c) => c.cmd === "systemctl" && c.args.join(" ") === "disable --now laoshi-paseo@bob"));
  assert.doesNotMatch(fs.readFileSync(path.join(s.etc, "proxy.conf"), "utf8"), /bob/);
  assert.ok(fs.existsSync(s.home("bob")), "主目录保留");
});

test("团队服务器：按端口区分时，每人一个对外端口，主机名相同", () => {
  const s = server({ routing: "port", publicHost: "paseo.corp.test", publicPortBase: 17100 });
  team.add(s.deps, "alice");
  team.add(s.deps, "bob");
  assert.deepEqual(team.publicAddress(team.loadTeam(s.deps).settings, "bob", 17001), { host: "paseo.corp.test", port: 17101 });
  const conf = fs.readFileSync(path.join(s.etc, "proxy.conf"), "utf8");
  assert.match(conf, /listen 17101 ssl;\n    server_name paseo\.corp\.test;/);
  assert.doesNotMatch(conf, /default_server/);
});

test("团队服务器：sync 把改过的团队模板应用到每个人，保留各自的密码和本人在 App 里的设置，默认只重新加载", () => {
  const s = server({}, {});
  team.add(s.deps, "alice");
  const file = path.join(s.home("alice"), ".paseo", "config.json");
  const before = s.read(file);
  fs.writeFileSync(file, JSON.stringify({ ...before, daemon: { ...before.daemon, relay: { enabled: true } } })); // 本人在 App 里配对了手机
  fs.writeFileSync(path.join(s.etc, "laoshi.json"), JSON.stringify({ agents: { builder: { provider: "pi/intranet-v2" } } }));
  s.calls.length = 0;

  team.sync(s.deps);
  const after = s.read(file);
  assert.equal(after.daemon.auth.password, before.daemon.auth.password);
  assert.equal(after.daemon.relay.enabled, true, "团队模板没有规定的设置不覆盖");
  assert.equal(s.read(path.join(s.home("alice"), ".laoshi", "config.json")).agents.builder.provider, "pi/intranet-v2");
  assert.deepEqual(s.calls.map((c) => `${c.user ?? "root"}: ${c.cmd} ${c.args.join(" ")}`), [
    "alice: /opt/paseo daemon reload",
    "alice: /opt/laoshi install --platform paseo",
  ]);
});

test("团队服务器：report 以每个人的身份导出，再合并成一份运行记录和合规报告", () => {
  const s = server();
  team.add(s.deps, "alice");
  team.add(s.deps, "bob");
  s.calls.length = 0;
  // The fake exec does not run laoshi: make the exports appear as the real command would.
  const exec = s.deps.exec;
  s.deps.exec = (cmd: string, args: string[], opts: { user?: string; env?: Record<string, string> } = {}) => {
    const i = args.indexOf("--export");
    if (i >= 0) fs.writeFileSync(args[i + 1], "{}");
    return exec(cmd, args, opts);
  };
  const dir = team.report(s.deps, { out: path.join(s.root, "report"), since: "30d" });
  const merges = s.calls.filter((c) => c.args.includes("--merge")).map((c) => `${c.args[0]} ${c.args.filter((a) => a.endsWith(".json")).map((f) => path.basename(f)).join(" ")}`);
  assert.deepEqual(merges, ["stats stats-alice.json stats-bob.json", "governance governance-alice.json governance-bob.json"]);
  assert.ok(s.calls.filter((c) => c.args.includes("--export")).every((c) => c.user === "alice" || c.user === "bob"), "导出以本人身份运行");
  assert.ok(fs.existsSync(path.join(dir, "exports", "governance-bob.json")));
});
