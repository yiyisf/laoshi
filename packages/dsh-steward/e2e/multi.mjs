// The person's side of `run.mjs --scenario multi`: three repositories with remotes, one change over
// them, pushed by the steward and merged on "the server" by the person.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hands } from "./person.mjs";

const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@localhost", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function make(dir, name, files, branches = []) {
  const at = path.join(dir, name);
  fs.mkdirSync(at, { recursive: true });
  git(at, "init", "-q", "-b", "main");
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(at, f), t);
  git(at, "add", "-A");
  git(at, "commit", "-q", "-m", "base");
  for (const b of branches) git(at, "branch", b);
  const remote = `${at}.git`.replace(dir, `${dir}-remotes`);
  execFileSync("git", ["clone", "-q", "--bare", at, remote], { stdio: "ignore" });
  git(at, "remote", "add", "origin", remote);
  return { at, remote };
}

/** Whether a service started from this run is still there; another run may be going on beside it. */
const serving = (out) => fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).some((p) => {
  try {
    return /server\.mjs\0\d+/.test(fs.readFileSync(`/proc/${p}/cmdline`, "utf8")) && fs.readlinkSync(`/proc/${p}/cwd`).startsWith(fs.realpathSync(out));
  } catch {
    return false; // gone meanwhile
  }
});

export async function run({ page, shot, until, sleep, check, mission, modelCalls, out }) {
  const dir = path.join(out, "mall");
  const pom = (id, ...deps) => `<project><groupId>com.mall</groupId><artifactId>${id}</artifactId><dependencies>${deps.map((dep) => `<dependency><groupId>com.mall</groupId><artifactId>${dep}</artifactId></dependency>`).join("")}</dependencies></project>\n`;
  const serve = (reply) => `import http from "node:http"; import fs from "node:fs";\nhttp.createServer(async (q, r) => r.end(String(${reply}))).listen(Number(process.argv[2]), "127.0.0.1", () => console.log("up"));\n`;
  const common = make(dir, "mall-common", { "pom.xml": pom("mall-common") });
  const stock = make(dir, "stock-service", { "pom.xml": pom("stock-service", "mall-common"), "api.json": '{ "get": "/stock" }\n', ".gitignore": "dev.env\n", "server.mjs": serve('fs.readFileSync("dev.env", "utf8").length + " " + q.url') }, ["release/3.9", "release/3.10"]);
  const order = make(dir, "order-service", { "pom.xml": pom("order-service", "mall-common", "stock-service"), "order.js": "export const url = (id) => `/stock?id=${id}`;\n", "server.mjs": serve('await (await fetch(process.env.STOCK_URL + (await import("./order.js")).url(1, "WH-01"))).text()') });
  const specs = make(dir, "project-specs", { "README.md": "# 商城资料\n\n- 库存.md\n", "库存.md": "仓库编号由 WMS 分配，形如 WH-01。\n" });
  fs.writeFileSync(path.join(stock.at, "dev.env"), "DB_PASSWORD=hunter22\n");
  const { text, say, open } = hands({ page, until, sleep });
  const allow = page.getByRole("button", { name: /^允许/ }).first();

  await open(dir);
  await say("先扫描仓库，看看有哪些");
  await allow.waitFor({ timeout: 20_000 });
  const file = path.join(specs.at, ".laoshi", "system.json");
  check("地图保存前请用户批准", !fs.existsSync(file));
  await shot("m1-map");
  await allow.click();
  await until(() => fs.existsSync(file), "地图保存");
  const map = JSON.parse(fs.readFileSync(file, "utf8"));
  check("有资料库时地图存在里面，从构建文件里认出依赖", map.repos["order-service"].path === "../order-service" && map.repos["order-service"].consumes?.[0] === "com.mall:mall-common" && Object.keys(map.repos).length === 4);
  await until(async () => (await text()).includes("共 4 个仓库"), "总管答复");

  await say("库存接口要能按仓库编号查，订单也用上");
  await until(async () => (await text()).includes("请选一条开始"), "总管问基线");
  check("动态版本分支按版本号列出，由用户选", /release\/3\.10、release\/3\.9/.test(await text()));
  await say("从 release/3.10 开始");
  await allow.waitFor({ timeout: 20_000 });
  check("约定先请用户确认，确认前不建分支", !mission() && /warehouse/.test(await text()) && git(stock.at, "branch", "--list", "feature/*") === "");
  const asked = /启动这些服务[\s\S]*【服务 1】[\s\S]*dev\.env/.test(await text());
  await shot("m1b-contract");
  await allow.click();
  await until(() => mission()?.repos, "多仓库任务单");
  await until(async () => (await page.locator(".stw-card li").count()) === 2, "任务卡");
  await page.locator(".stw-strip").getByRole("button", { name: "查看" }).click();
  await page.locator(".stw-repos tbody tr").first().waitFor();
  await sleep(400);
  await shot("m2-running");
  await until(() => mission().status === "ready", "全部完成");
  await sleep(700);
  await shot("m3-ready");
  const m = mission();
  const repo = (n) => m.repos.find((r) => r.name === n);
  check("每个仓库从各自的分支开始", repo("stock-service").baseBranch === "release/3.10" && repo("order-service").baseBranch === "main");
  check("旁边的仓库只能读", !fs.existsSync(path.join(repo("stock-service").tree.path, "stray")), m.tasks[1].attempts.map((a) => `${a.role}:${a.outcome}`).join(" "));
  check("改动前就没通过的检查单独说明，不拦住工作", repo("order-service").lastChecks.some((c) => !c.ok && c.before) && /改动前就没通过/.test(await page.locator(".stw-repos").innerText()));
  const told = modelCalls().filter((c) => c.who === "worker").map((c) => c.prompt ?? "").join("\n");
  check("两边的执行者拿到同一份约定，并知道资料库在哪", /你是提供方[\s\S]*warehouse/.test(told) && /你是使用方[\s\S]*warehouse/.test(told) && /\.\.\/project-specs/.test(told));
  check("执行者能读到资料库", modelCalls().some((c) => c.who === "worker" && /WH-01/.test(c.last)));
  const use = m.tasks.find((t) => t.id === "use");
  check("改过的公共包提供给使用方，不写进个人仓库", use.lastChecks.some((c) => c.ok && /maven\.repo\.local/.test(c.command)) && /MAVEN_OPTS/.test(told) && !fs.existsSync(path.join(out, "personal")) && m.shared.length === 1);
  check("启动服务前请用户同意，写明用到的本机配置", asked);
  check("改动的服务在本机一起启动，用完停掉，配置收回", m.joint?.ok && m.joint.services.length === 2 && !fs.existsSync(path.join(repo("stock-service").tree.path, "dev.env")) && !serving(out), m.joint ? "" : m.events.slice(-4).map((e) => e.text).join("；"));
  check("检查了只合并库存、订单还是旧版的情况", m.steps?.length === 1 && m.steps[0].ok && m.steps[0].merged[0] === "stock-service" && !fs.existsSync(path.join(path.dirname(path.dirname(repo("stock-service").tree.path)), "before")), JSON.stringify(m.steps));
  check("记录里没有配置里的密码", !JSON.stringify(m).includes("hunter22"));
  check("联合检查在并排的目录里通过", m.lastChecks?.every((c) => c.ok));
  check("交付之前仓库和远程都没有变化", [common, stock, order].every((r) => git(r.at, "status", "--porcelain") === "" && git(r.remote, "branch", "--list", "feature/*") === ""));
  await page.getByRole("button", { name: "查看 stock-service 的改动" }).click();
  await page.locator(".stw-diff summary").first().waitFor();
  check("能按仓库看改动", /stock-service\/api\.json/.test(await page.locator(".stw-diff").innerText()) && !/order\.js/.test(await page.locator(".stw-diff").innerText()));
  await page.locator(".stw-detail").getByRole("button", { name: "关闭" }).click();

  await page.getByRole("button", { name: "推送，准备合并" }).click();
  await page.getByRole("button", { name: "确认推送 2 个仓库？" }).click();
  await until(() => mission().status === "merging", "推送");
  check("只推送有改动的仓库，同一个分支名", git(stock.remote, "branch", "--list", "feature/M-7") !== "" && git(order.remote, "branch", "--list", "feature/M-7") !== "" && git(common.remote, "branch", "--list", "feature/M-7") === "");
  check("按依赖的先后交付", mission().order.indexOf("stock-service") < mission().order.indexOf("order-service"));
  await sleep(500);
  await shot("m4-merging");
  for (const [r, base] of [[stock, "release/3.10"], [order, "main"]]) {
    const work = path.join(out, `merge-${path.basename(r.at)}`);
    git(out, "clone", "-q", "-b", base, r.remote, work);
    git(work, "merge", "-q", "--squash", "origin/feature/M-7");
    git(work, "commit", "-q", "-m", "squash");
    git(work, "push", "-q", "origin", `HEAD:${base}`);
    await page.getByRole("button", { name: "现在核对" }).click();
    await until(() => mission().repos.find((x) => x.repo === fs.realpathSync(r.at)).delivery.state === "merged", `核对 ${base}`);
  }
  await until(() => mission().status === "delivered", "全部合并后结束");
  check("平台上压缩合并后能核对出来，任务单结束", true);
  check("没有留下工作区和本地分支", [common, stock, order, specs].every((r) => git(r.at, "worktree", "list").split("\n").length === 1 && git(r.at, "branch", "--list", "feature/*", "steward/*") === ""));
  await sleep(500);
  await shot("m5-done");
  await page.emulateMedia({ colorScheme: "dark" });
  await sleep(300);
  await shot("m6-dark");

  // Only looking: no question about a base, no branch, and it ends as done.
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("button", { name: "和总管说" }).click();
  await sleep(400);
  await say("帮我看看谁在调用这个接口，不改代码");
  await until(() => mission(1)?.status === "finished", "只读的任务单完成");
  const look = mission(1);
  check("几个仓库只看不改时，不用选基线，不建分支，结束为完成", look.repos.every((r) => !r.branch) && look.repos.find((r) => r.name === "stock-service").baseBranch === "main" && [stock, order].every((r) => git(r.at, "branch", "--list", "feature/*", "steward/*") === "" && git(r.at, "worktree", "list").split("\n").length === 1), JSON.stringify(look.repos.map((r) => [r.name, r.baseBranch, r.branch])));
  await sleep(1500);
  await shot("m7-look");
  const bad = modelCalls().find((c) => String(c.reply).startsWith("script error"));
  check("模型脚本没有出错", !bad, bad?.reply);
}
