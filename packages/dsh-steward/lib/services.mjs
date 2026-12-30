// Running the changed services of one change together on this machine, beside a shared development
// environment that other people use. What is decided here is only text: which settings keep a service
// out of the others' way, what in its code those settings cannot hold back, and what its log says it
// did all the same. A remote configuration (Nacos through bootstrap) can overrule every setting given
// at the start, so the log has the last word.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseYaml } from "./yaml.mjs";

const text = (v, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const list = (v) => (Array.isArray(v) ? v : []).map((x) => text(x)).filter(Boolean).slice(0, 50);
const inside = (p) => p && !path.isAbsolute(p) && !/^[A-Za-z]:/.test(p) && !p.split(/[\\/]/).includes("..");

/** How a repository's service is run, from the map; null when it says nothing. Problems go to `problems`. */
export function runOf(name, raw, problems) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return void problems.push(`仓库 ${name} 的 run 要是一个对象`) ?? null;
  const flat = (o) => Object.fromEntries(Object.entries(o && typeof o === "object" ? o : {}).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v)).slice(0, 100));
  const run = { service: text(raw.service, 100), module: text(raw.module) || ".", build: text(raw.build, 1000), start: text(raw.start, 1000), ready: text(raw.ready), config: list(raw.config), env: list(raw.env), properties: flat(raw.properties), addresses: flat(raw.addresses) };
  for (const p of [run.module, ...run.config]) if (!inside(p)) problems.push(`仓库 ${name} 的 run 里，${p} 要写成仓库里的相对路径`);
  for (const e of [...run.env, ...Object.keys(run.addresses)]) if (!/^[A-Za-z_]\w*$/.test(e)) problems.push(`仓库 ${name} 的 run 里，${e} 不能用作环境变量名`);
  if (run.start && !run.start.includes("{port}")) problems.push(`仓库 ${name} 的 run.start 要包含 {port}，程序会换成分配的端口`);
  if (run.ready && !run.ready.startsWith("/")) problems.push(`仓库 ${name} 的 run.ready 要以 / 开头`);
  return run;
}

/** Nested settings as `a.b.c` names. */
function flatten(o, at = "", out = {}) {
  if (Array.isArray(o)) o.forEach((v, i) => flatten(v, `${at}[${i}]`, out));
  else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) flatten(v, at ? `${at}.${k}` : k, out);
  else if (o !== null && o !== undefined) out[at] = String(o);
  return out;
}
/** The settings in one file; {} when it cannot be read as such. */
export function settingsIn(name, source) {
  try {
    if (/\.ya?ml$/.test(name)) return Object.assign({}, ...source.split(/^---\s*$/m).map((d) => (d.trim() ? flatten(parseYaml(d)) : {})));
    if (/\.json$/.test(name)) return flatten(JSON.parse(source));
    return Object.fromEntries(source.split(/\r?\n/).map((l) => /^\s*(?:export\s+)?([\w.[\]-]+)\s*[=:]\s*(.*?)\s*$/.exec(l)).filter(Boolean).map(([, k, v]) => [k, v.replace(/^(["'])(.*)\1$/, "$2")]));
  } catch {
    return {};
  }
}

/** The files of a repository that `inspectCode` reads. */
export const READ = (n) => !/(^|\/)src\/test\//.test(n) && (/\.(java|kt|go)$/.test(n) || /(^|\/)(application|bootstrap)[\w-]*\.(ya?ml|properties)$/.test(n) || /(^|\/)db\/(migration|changelog)\//.test(n));

/**
 * What a service would do to a shared environment. `listeners`: RocketMQ consumers that can be switched
 * off; `unknown`: consumers whose names could not be read; `dangers`: what no setting holds back.
 */
export function inspectCode(files, given = {}) {
  const props = {};
  for (const [n, s] of files) if (/\.(ya?ml|properties)$/.test(n)) for (const [k, v] of Object.entries(settingsIn(n, s))) props[k] ??= v;
  Object.assign(props, given);
  const code = files.filter(([n]) => /\.(java|kt|go)$/.test(n)).map(([n, s]) => [n, s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")]);
  const constants = new Map();
  for (const [, s] of code) for (const [, k, v] of s.matchAll(/\b(?:String|val)\s+(\w+)\s*=\s*"([^"]*)"/g)) constants.set(k, constants.has(k) && constants.get(k) !== v ? null : v);
  const fill = (v, depth = 0) => {
    let known = true;
    const out = v.replace(/\$\{([^{}:]+)(?::([^{}]*))?\}/g, (_, k, or) => {
      const x = props[k] ?? or;
      if (x === undefined) known = false;
      return x ?? "";
    });
    return !known ? null : /\$\{/.test(out) && depth < 5 ? fill(out, depth + 1) : out;
  };
  const value = (args, key) => {
    const m = new RegExp(`\\b${key}\\s*=\\s*(?:"([^"]*)"\\s*(?=[,)])|([\\w.]+)\\s*(?=[,)]))`).exec(args);
    const raw = m && (m[1] ?? constants.get(m[2].split(".").at(-1)));
    return raw === undefined || raw === null ? null : fill(raw);
  };
  const out = { listeners: [], unknown: [], dangers: [], service: fill(props["spring.application.name"] ?? "") || null };
  const danger = (re, what) => {
    const at = code.filter(([, s]) => re.test(s)).map(([n]) => path.posix.basename(n));
    if (at.length) out.dangers.push(`${what}（${at.slice(0, 5).join("、")}${at.length > 5 ? ` 等 ${at.length} 个文件` : ""}）`);
  };
  for (const [n, s] of code) for (const [, args] of s.matchAll(/@RocketMQMessageListener\s*(\((?:[^()"]|"[^"]*"|\([^()]*\))*\))/g)) {
    const [group, topic] = [value(args, "consumerGroup"), value(args, "topic")];
    if (group && topic) out.listeners.push({ group, topic });
    else out.unknown.push(`${path.posix.basename(n)} 的 @RocketMQMessageListener 读不出${group ? "主题" : "消费组"}`);
  }
  danger(/\bnew\s+(?:DefaultMQPushConsumer|DefaultLitePullConsumer)\b|\bPushConsumerBuilder\b|@StreamListener\b|rocketmq\.NewPushConsumer/, "用别的方式消费 RocketMQ 消息，程序关不掉，会和开发环境抢消息");
  danger(/@(?:Scheduled|Schedules)\b|\bcron\.New\(/, "有定时任务，启动后会照常执行");
  danger(/@XxlJob\b|\bXxlJobSpringExecutor\b/, "会注册为 XXL-JOB 执行器，开发环境的调度可能派到这台机器");
  danger(/@(?:DubboService|DubboReference)\b|org\.apache\.dubbo\.config\.annotation|com\.alibaba\.dubbo\.config\.annotation/, "用到 Dubbo：本机不注册，但改过的服务之间的 Dubbo 调用仍走开发环境");
  danger(/\b(?:rocketMQTemplate|kafkaTemplate|rabbitTemplate|streamBridge)\s*\.\s*\w*[sS]end/, "会发消息，开发环境里的消费者会收到");
  if (files.some(([n]) => /(^|\/)db\/(migration|changelog)\//.test(n))) out.dangers.push("有数据库脚本，不会自动执行；表结构没有更新时，相关功能会出错");
  return out;
}

/**
 * Settings that keep a Spring service to itself. `peers`: { service name: address } of the changed
 * services running here; everything else is still found through the shared registry.
 */
export function isolation({ port, listeners = [], peers = {}, properties = {} }) {
  const out = {
    // Not ours to change in a shared database. A project that needs one of these says so in the map.
    "spring.flyway.enabled": false,
    "spring.liquibase.enabled": false,
    "spring.jpa.hibernate.ddl-auto": "none",
    "spring.kafka.listener.auto-startup": false,
    "spring.rabbitmq.listener.simple.auto-startup": false,
    "spring.rabbitmq.listener.direct.auto-startup": false,
    ...properties,
    "server.port": port,
    "server.address": "127.0.0.1",
    "spring.cloud.nacos.discovery.register-enabled": false,
    "spring.cloud.service-registry.auto-registration.enabled": false,
    "dubbo.registry.register": false,
  };
  // By topic inside group, as an object: names may hold dots, which a flat name would split.
  const off = {};
  for (const l of listeners) (off[l.group] ??= {})[l.topic] = false;
  if (listeners.length) for (const [g, topics] of Object.entries(off)) for (const t of Object.keys(topics)) out[`rocketmq.consumer.listeners[${g}][${t}]`] = false;
  const names = Object.entries(peers);
  if (names.length) out["spring.cloud.discovery.client.simple.order"] = -1;
  for (const [name, url] of names) {
    out[`spring.cloud.discovery.client.simple.instances[${name}][0].uri`] = url;
    // Ribbon, before Spring Cloud 2020.
    out[`${name}.ribbon.listOfServers`] = url.replace(/^http:\/\//, "");
    out[`${name}.ribbon.NIWSServerListClassName`] = "com.netflix.loadbalancer.ConfigurationBasedServerList";
  }
  return out;
}

/** What a log shows a service doing that it was told not to; null when nothing. */
export function broke(log) {
  if (/nacos registry, .* register finished/i.test(log)) return "已经注册到 Nacos";
  const group = /running container: DefaultRocketMQListenerContainer\{consumerGroup='([^']*)'/.exec(log)?.[1];
  if (group !== undefined) return `已经开始消费 RocketMQ 消息（消费组 ${group}）`;
  return null;
}
/** The port a Spring service says it took. */
export const portIn = (log) => Number([...log.matchAll(/(?:Tomcat|Netty|Undertow|Jetty) started on ports?\s*(?:\(s\))?:?\s*(\d+)/g)].at(-1)?.[1]) || null;

const SECRET = /pass(?:word|wd)?$|pwd$|secret|token|credential|(?:access|private|api)[-_.]?key|(?:^|[-_.])[as]k$/i;
/** The values among settings that must not be shown. */
export function secretValues(settings, names = []) {
  const out = [];
  for (const [k, v] of Object.entries(settings)) {
    if ((SECRET.test(k) || names.includes(k)) && v.length >= 3 && !/^\$\{[^}]*\}$/.test(v)) out.push(v);
    const inUrl = /\/\/[^/\s:@]*:([^/\s@]+)@/.exec(v)?.[1];
    if (inUrl) out.push(inUrl);
  }
  return [...new Set(out)].sort((a, b) => b.length - a.length);
}
export const mask = (s, secrets) => secrets.reduce((t, x) => t.split(x).join("******"), s);

/** Where a file that is not in git comes from: the person's checkout, or their own directory of settings. */
export function findConfig(file, { checkout, name, own }) {
  const base = path.basename(file);
  const at = [path.join(checkout, file), ...(own ? [path.join(own, name, file), path.join(own, name, base), path.join(own, base)] : [])];
  return at.find((p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile()) ?? null;
}

export const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on("error", reject);
  s.listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});
export const listening = (port) => new Promise((resolve) => {
  const c = net.connect({ port, host: "127.0.0.1" });
  const end = (v) => (c.destroy(), resolve(v));
  c.on("connect", () => end(true)).on("error", () => end(false)).setTimeout(1000, () => end(false));
});
export const answers = async (port, where) => {
  try {
    return (await fetch(`http://127.0.0.1:${port}${where}`, { signal: AbortSignal.timeout(3000) })).status < 400;
  } catch {
    return false;
  }
};

/** The runnable jar a build left in a module's directory. */
export function bootJar(dir) {
  const target = path.join(dir, "target");
  const jars = fs.existsSync(target) ? fs.readdirSync(target).filter((f) => f.endsWith(".jar") && !/-(?:sources|javadoc|tests)\.jar$/.test(f)).map((f) => path.join(target, f)) : [];
  return jars.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0] ?? null;
}

/** For Java programs: what they write goes to a directory of the worktree, the only place they may write to. */
export const javaOptions = (dir) => ["java.io.tmpdir", "JM.SNAPSHOT.PATH", "JM.LOG.PATH", "nacos.logging.path", "com.alibaba.nacos.naming.cache.dir", "rocketmq.client.logRoot"].map((k) => `"-D${k}=${dir}"`).join(" ");
/** The name a repository's address has in the environment of the joint checks. */
export const addressName = (repo) => `${repo.replace(/\W+/g, "_").toUpperCase()}_URL`;
