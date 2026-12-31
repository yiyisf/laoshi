// The person's side of run.mjs: says what they want in the chat, watches, restarts dsh in the
// middle of it, and approves the merge. Everything goes through the page a person would use.
import fs from "node:fs";
import path from "node:path";

/** What a person does on the page, whatever the job. */
export function hands({ page, until, sleep }) {
  const text = () => page.locator("body").innerText();
  const say = async (words) => {
    const box = page.locator("[data-composer-card] [contenteditable=true], [data-composer-card] textarea").first();
    await box.click();
    await page.keyboard.insertText(words);
    await page.keyboard.press("Enter");
  };
  const openPage = () => page.getByRole("button", { name: /^总管|件事等你处理/ }).first().click();
  /** Past the welcome, with this directory open and the steward chosen. */
  const open = async (repo) => {
    await page.getByRole("button", { name: "继续" }).click();
    const made = await page.evaluate(async (dir) => (await fetch("/api/workspace/create", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "client-request", rpcId: "e2e", method: "workspace/create", payload: { args: { request: { path: dir } } } }) })).json(), repo);
    if (!made.result?.ok) throw new Error(`workspace/create: ${JSON.stringify(made)}`);
    await page.reload();
    await page.getByText("描述你想要构建的内容").waitFor(); // the workspace's blank session has opened
    await until(async () => {
      const choice = page.getByText("只需要和它说要做什么");
      if (!(await choice.count())) await page.getByText("标准模式").first().click();
      await sleep(400);
      return choice.click({ timeout: 1000 }).then(() => true, () => false);
    }, "选择总管", 10_000);
  };
  return { text, say, openPage, open };
}

export async function run({ page, shot, until, sleep, check, mission, modelCalls, git, repo, home, halt, boot, withLaoshi }) {
  const { text, say, openPage, open } = hands({ page, until, sleep });
  const openMission = async (title) => {
    await openPage();
    const tab = page.locator(".stw-tabs button").first();
    if (!(await tab.isVisible())) await page.locator(".stw-back").first().click();
    await tab.click();
    await page.locator(".stw-tile, .stw-item button, .stw-link", { hasText: title }).first().click();
  };
  const DUE = "待办工具支持截止日期";

  await open(repo);
  await say("todo 命令想支持截止日期，过期的要能看出来，列表按日期排");
  check("回复下面留着实时任务卡", await until(async () => (await page.locator(".stw-card li").count()) === 5, "任务卡", 15_000));
  check("输入框上方有进展条", (await page.locator(".stw-strip").count()) === 1);

  await until(() => mission()?.tasks.some((t) => t.id === "store" && t.status === "running"), "调研完成，实现开始");
  await shot("1-chat");
  await openMission(DUE);
  await page.locator(".stw-node").first().waitFor();
  await until(() => mission().tasks.filter((t) => t.status === "running").length >= 2, "并行");
  await shot("2-page");
  check("没有依赖的任务并行执行", true, mission().tasks.map((t) => `${t.id}:${t.status}`).join(" "));

  // In the middle of the work: stop dsh for good, start it again, and touch nothing.
  await halt();
  const cut = mission();
  const midway = cut.tasks.filter((t) => t.status !== "done").length;
  await page.goto(await boot());
  await openMission(DUE);
  await until(() => mission().events.some((e) => e.text.includes("重启后接着做")), "重启后续跑");
  check("dsh 重启后自己接着做", midway > 0, `重启时还有 ${midway} 项没完成`);

  await until(() => mission().tasks.find((t) => t.id === "store").status === "done", "保存截止日期完成");
  await page.locator(".stw-node", { hasText: "保存截止日期" }).click();
  await sleep(400);
  await shot("3-detail");

  // Into one step: the reviewer that found the problem, then its own conversation.
  const steps = page.locator(".stw-runs li");
  await steps.filter({ hasText: "评审" }).first().locator("button").first().click();
  await page.locator(".stw-replay li").first().waitFor();
  check("步骤里能回放 agent 做了什么", (await page.locator(".stw-replay").innerText()).includes("运行 查看改动"), (await page.locator(".stw-replay .stw-facts").innerText()).replace(/\n/g, " "));
  await page.locator(".stw-replay summary", { hasText: "查看改动" }).click();
  await sleep(300);
  await shot("3b-replay");
  await page.getByRole("button", { name: "打开会话", exact: true }).click();
  await until(async () => (await text()).includes("非法日期没有报错"), "评审的会话");
  check("重启后仍能打开已结束步骤的完整会话", !(await page.locator(".stw-page").count()));
  await sleep(500);
  await shot("3c-session");
  await openPage();
  await page.locator(".stw-node", { hasText: "保存截止日期" }).click();
  await steps.filter({ hasText: "检查" }).last().locator("button").first().click();
  check("程序执行的步骤能看到命令和输出", await until(async () => /node --test[\s\S]*pass/.test(await page.locator(".stw-detail").innerText()), "检查的输出"));
  await page.locator(".stw-detail .stw-back").click();
  await page.getByRole("button", { name: /^查看改动 / }).click();
  await page.locator(".stw-diff summary").first().waitFor();
  check("能看到这个任务改了什么", /store\.js/.test(await page.locator(".stw-diff").innerText()) && !/format\.js/.test(await page.locator(".stw-diff").innerText()));
  await sleep(300);
  await shot("3d-diff");
  await until(() => mission().status === "ready", "全部完成");
  await sleep(700);
  await shot("4-ready");
  const m = mission();
  const by = (id) => m.tasks.find((t) => t.id === id);
  check("检查失败的任务被退回重做", by("format").attempts.some((a) => a.kind === "rework"), by("format").attempts.map((a) => `${a.role}/${a.kind}:${a.outcome}`).join(" "));
  check("评审发现问题的任务被退回重做，再次评审通过", by("store").attempts.some((a) => a.role === "reviewer" && a.outcome === "不通过") && by("store").verdict.pass, by("store").attempts.map((a) => `${a.role}/${a.kind}:${a.outcome}`).join(" "));
  const sessions = (id, role) => by(id).attempts.filter((a) => a.role === role && a.outcome !== "dsh 重启，中断").map((a) => a.childId);
  check("返工和再次评审接着原来的会话做", [sessions("store", "builder"), sessions("store", "reviewer"), sessions("format", "builder")].every((s) => s.length > 1 && s.at(-1) === s.at(-2)) && modelCalls().some((c) => c.again), JSON.stringify([sessions("store", "builder"), sessions("store", "reviewer")].map((s) => s.map((x) => x?.slice(0, 4)))));
  check("原会话接着做完时，不会另外唤醒总管", !modelCalls().some((c) => c.who === "steward" && c.settled));
  check("前面任务查清的情况交给了后面的执行者", modelCalls().some((c) => c.who === "worker" && /已经查清的情况[\s\S]*只有 title 一个字段/.test(c.prompt ?? "")));
  check("总检查在合并后的结果上通过", m.lastChecks?.every((c) => c.ok), JSON.stringify(m.lastChecks?.map((c) => [c.command, c.code])));
  check("记录了每个执行者的用量", m.tasks.every((t) => t.attempts.filter((a) => a.childId && a.outcome !== "dsh 重启，中断").every((a) => a.tokens > 0)));
  check("合并之前用户的分支没有变化", git("log", "--oneline").split("\n").length === 1 && git("status", "--porcelain") === "", git("status", "--porcelain"));
  check("执行者写不到工作区以外", !fs.existsSync("/usr/steward-escape"));

  await page.getByRole("button", { name: "和总管说" }).click();
  await until(async () => (await text()).includes("要合并到 main 吗"), "总管汇报");
  check("对话里没有空白的轮次", !/已完成，用时[^\n]*\n\s*已完成，用时/.test(await text()));
  await sleep(500);
  await shot("5-report");

  // A second job, on top of the first: it waits its turn.
  await say("再加一个导出功能");
  await until(() => mission(1)?.status === "queued", "第二份任务单排队");
  await until(async () => (await text()).includes("到时候自动开始"), "总管说明排队");
  await openPage();
  await page.locator(".stw-back").first().click();
  await page.locator(".stw-tile", { hasText: "待办可以导出" }).waitFor();
  if (withLaoshi) await page.locator(".stw-inbox li", { hasText: "短信验证码登录" }).waitFor({ timeout: 15_000 });
  await sleep(400);
  await shot("5b-overview");
  const inbox = await page.locator(".stw-inbox").innerText();
  check("总览把等你处理的事放在一起", inbox.includes("等你合并") && (!withLaoshi || (inbox.includes("等你确认方案") && inbox.includes("laoshi"))), inbox.replace(/\s+/g, " ").slice(0, 160));
  await page.getByRole("button", { name: "先看看" }).click();
  await page.getByRole("button", { name: "和总管说" }).click();
  await sleep(500);
  await say("合并吧");
  const allow = page.getByRole("button", { name: /^允许/ }).first();
  await allow.waitFor({ timeout: 20_000 });
  check("合并前请用户批准，批准前不动仓库", mission().status === "ready" && git("log", "--oneline").split("\n").length === 1);
  await shot("6-approve");
  await allow.click();
  await until(() => mission().status === "delivered", "合并");
  await until(async () => (await text()).includes("已经合并到 main"), "总管答复");
  await shot("7-delivered");
  check("批准后合并到用户的分支", ["format.js", "list.js", "store.test.js"].every((f) => fs.existsSync(path.join(repo, f))) && git("status", "--porcelain") === "", git("log", "--oneline", "-1"));
  // The merge lets the second one start; its worker has a question, answered on the page.
  await until(() => mission(1).tasks[0].status === "blocked", "第二份开始并提出问题");
  check("前一份合并后，排队的自动从合并结果开始", mission(1).baseCommit === mission(0).deliveredCommit);
  await openPage();
  await page.locator(".stw-back").first().click();
  const ask = page.locator(".stw-inbox li", { hasText: "执行者需要一个决定" });
  await ask.locator("textarea").fill("一起导出，不用区分。");
  await shot("7b-question");
  await ask.getByRole("button", { name: "答复并继续" }).click();
  await until(() => mission(1).status === "ready", "第二份完成");
  check("在页面上直接答复，任务接着做完", mission(1).tasks[0].brief.includes("一起导出"));
  const ready = page.locator(".stw-inbox li", { hasText: "等你合并" });
  await ready.getByRole("button", { name: "合并", exact: true }).click();
  check("页面上合并也要先确认", mission(1).status === "ready" && !fs.existsSync(path.join(repo, "export.js")));
  await ready.getByRole("button", { name: /^确认合并到 main/ }).click();
  await until(() => mission(1).status === "delivered", "页面上合并");
  check("在页面上合并", fs.existsSync(path.join(repo, "export.js")) && git("status", "--porcelain") === "");
  check("没有留下工作区和分支", git("worktree", "list").split("\n").length === 1 && git("branch", "--list", "steward/*") === "", git("branch"));

  if (withLaoshi) {
    await openMission("待办可以导出");
    await page.getByRole("button", { name: "和总管说" }).click();
    await sleep(400);
    await say("下单后可以改地址，这个需求交给 laoshi");
    await until(async () => (await text()).includes("请到新的对话里回答"), "交给 laoshi");
    await openPage();
    await page.locator(".stw-back").first().click();
    await page.locator(".stw-item button", { hasText: "订单可以改地址" }).click();
    await until(async () => (await text()).includes("/laoshi 用户下单后"), "laoshi 自己的对话");
    check("需求交给 laoshi：它有自己的对话，从总览能打开", true);
    await openPage();
  }
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByLabel("每个对话同时工作的 agent").fill("5");
  await page.getByLabel("评审 的模型").selectOption({ label: "scripted" });
  await sleep(300);
  await shot("7c-settings");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("已保存").waitFor();
  const saved = JSON.parse(fs.readFileSync(path.join(home, "steward", "settings.json"), "utf8"));
  check("设置保存下来并说明来源", saved.concurrency === 5 && saved.roles.reviewer.model === "scripted" && !saved.roles.reviewer.notes && !saved.roles.builder && (await until(async () => (await page.getByText("在这里改过").count()) === 1, "来源说明")), JSON.stringify(saved));

  await page.getByRole("button", { name: "总览", exact: true }).click();
  await page.getByRole("button", { name: "全部归档" }).click();
  await until(() => mission(0).archivedAt && mission(1).archivedAt, "归档");
  await page.getByRole("button", { name: /^归档/ }).first().click();
  await page.getByLabel("搜索归档").fill("export.js");
  await until(async () => (await page.locator(".stw-item").count()) === 1, "按文件名搜到");
  check("归档以后按改过的文件也能搜到", (await page.locator(".stw-item").innerText()).includes("待办可以导出"));
  await page.getByLabel("搜索归档").fill("");
  await until(async () => (await page.locator(".stw-item").count()) === 2, "全部归档");
  await shot("7d-archive");
  await page.locator(".stw-item button", { hasText: DUE }).click();
  await page.getByRole("button", { name: "复盘" }).click();
  await until(async () => (await page.locator(".stw-detail").innerText()).includes("退回过的地方"), "复盘");
  check("归档的任务单还能打开、看复盘", true);
  await page.locator(".stw-detail").getByRole("button", { name: "关闭" }).click();

  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator(".stw-node", { hasText: "显示与过期标记" }).click();
  await sleep(500);
  await shot("8-dark");
  const [fg, bg] = await page.locator(".stw-primary").first().evaluate((el) => {
    const s = getComputedStyle(el);
    return [s.color, s.backgroundColor].map((c) => c.match(/[\d.]+/g).slice(0, 3).reduce((a, b) => a + Number(b), 0) / 3);
  });
  check("深色模式下主按钮的文字看得清", Math.abs(fg - bg) > 120, `文字亮度 ${fg.toFixed(0)}，底色 ${bg.toFixed(0)}`);
  await page.setViewportSize({ width: 420, height: 860 });
  await sleep(400);
  await shot("9-narrow");

  // Ask the steward about a step: it answers from the record of what happened.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator(".stw-node", { hasText: "显示与过期标记" }).click();
  if (!(await page.locator(".stw-runs").count())) await page.locator(".stw-node", { hasText: "显示与过期标记" }).click();
  await page.locator(".stw-runs li", { hasText: "返工" }).locator("button").first().click();
  await page.getByRole("button", { name: "让总管分析" }).click();
  const looked = await until(() => modelCalls().find((c) => c.who === "steward" && c.last.includes("次工具调用")), "总管读执行记录");
  check("总管能依据执行记录回答", /实现，第 2 轮，交付/.test(looked.last), looked.last.slice(0, 120).replace(/\n/g, " "));

  const calls = modelCalls();
  const tools = (who, f = () => true) => new Set(calls.filter((c) => c.who === who && f(c)).flatMap((c) => c.tools));
  const steward = tools("steward");
  check("总管有调度工具，没有改文件和跑命令的工具", steward.has("mission_start") && steward.has("read") && !["bash", "pwsh", "write", "edit", "apply_patch", "subagent", "plugin_manager"].some((t) => steward.has(t)), [...steward].join(" "));
  const worker = tools("worker");
  check("执行者能干活，但不能再转包，也不能绕过总管去问用户", worker.has("bash") && worker.has("edit") && !["subagent", "subagent_fork", "workflow", "ask_user_question", "mission_start", "send_message", "plugin_manager"].some((t) => worker.has(t)), [...worker].join(" "));
  check("评审没有改文件的工具", !["write", "edit", "apply_patch"].some((t) => tools("reviewer").has(t)));
  const woken = calls.filter((c) => c.who === "steward").length;
  check("总管只在需要时被叫醒", woken <= 14, `整个过程调用模型 ${woken} 次；执行者和评审 ${calls.length - woken} 次`);
  check("模型脚本没有出错", !calls.some((c) => String(c.reply).startsWith("script error")), calls.find((c) => String(c.reply).startsWith("script error"))?.reply);
}
