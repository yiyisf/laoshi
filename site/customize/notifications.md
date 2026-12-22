# 通知与需求总览

流水线默认把消息发回发起的对话。团队可以同时发到企业 IM、在通知里附上看板链接、按人通知，以及定期发送需求总览。

## 进展通知

除了"需要需求方决定""等待批准""中断""完成"这几种通知，流水线默认还会在三个节点各发一句进展：技术方案已经确定、开始写代码；代码通过检查、开始验证；验证发现问题、正在修复。续跑时不会重复发送。不需要的话，在配置中设 `"notifyMilestones": false`。

**同时发到企业 IM**：配置 `notifiers` 后，这些通知还会交给你实现的通知模块，例如转发到企业内部 IM。`notifiers` 只能写在本机或团队配置中（项目配置中的会被忽略）。做法见下文"接入企业 IM"，事件格式见[外部通知事件](/reference/contracts/notifier-event)。

**通知里带上看板链接**（0.4.1 起）：在本机或团队配置中写上看板地址，例如 `"boardUrl": "http://127.0.0.1:7788/"`（`laoshi board --port 7788` 打开的看板，或平台插件托管的看板地址），通知就会附上"在看板中打开"的链接，点开直接到这个需求，在那里确认方案、回答问题或验收。

**按人通知**：从卡片开始的需求，需要需求方处理的事（回答问题、确认方案）和结果（研发完成、流水线结束）在事件中标明发给需求方本人（`people.audience` 为 `requester`）。在本机或团队配置中写上姓名到账号的对应，事件里就带上账号，通知模块可以按人发送；其余事件发到群里：

```json
"people": { "张广祥": { "um": "ZHANGGX001" } }
```

## 接入企业 IM

流水线默认只把消息发回发起的对话。希望"需要你决定""开发中断""已完成"等时刻在企业 IM 中也收到时，需要自己实现一个通知模块（laoshi 不内置任何 IM）：

1. 把程序目录中的 `notifiers/im-template.mjs` 复制到 `~/.laoshi/notifiers/im.mjs`，按其中的 TODO 实现发送（通常是向 IM 机器人的 webhook 发一个 HTTP 请求）。口令放在环境变量中。
2. 在 `~/.laoshi/config.json`（或团队配置）中加上：

   ```json
   "notifiers": [
     { "module": "~/.laoshi/notifiers/im.mjs", "events": ["blocked", "failed", "completed"], "options": { "webhook": "https://…" } }
   ]
   ```

3. 运行 `laoshi notify-test`（可加 `--type blocked` 等）发一条测试消息。

事件的类型和字段见 [外部通知事件](/reference/contracts/notifier-event)。通知失败只记日志，不影响流水线。项目配置（`.laoshi.json`）中的 `notifiers` 会被忽略。

## 需求总览

`laoshi digest` 在项目目录中列出所有工作区里的需求，按"需要处理、待验收、开发中、对齐中、已验收（最近 7 天）"分组，附用时与用量。`--notify` 同时发给外部通知（事件类型 `digest`）；`--schedule "<cron>"` 让 Paseo 按时间表（本机时区）启动一个短暂的 agent 执行 `laoshi digest --notify`，例如每周一 9 点：`laoshi digest --schedule "0 9 * * 1"`；取消：`laoshi digest --cancel <定时任务 ID>`。
