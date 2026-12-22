# 对接需求管理系统

流水线可以把需求同步到团队的需求管理系统：开始时建卡片，之后每到一个阶段改卡片状态，卡片编号和链接显示在进度、报告和看板里。

流水线可以把需求同步到团队的需求管理系统：需求开始时建一张卡片，之后每到一个阶段改卡片的状态，卡片编号和链接写回需求，显示在进度、完成报告和 Paseo 插件里。对接的是本机已有的命令行工具（例如需求管理系统的 CLI），写在本机或团队配置中（它会运行命令，项目配置中的会被忽略）：

```json
"integrations": [
  {
    "name": "ALM",
    "command": "alm",
    "create": {
      "args": ["card", "create", "--title", "{title}", "--type", "{field.issueType}", "--project", "{field.projectId}", "--priority", "{card.priority}", "--body", "{body}"],
      "id": "(?<id>[A-Z][A-Z0-9-]*#\\d+)",
      "url": "(https?://\\S+)"
    },
    "status": { "args": ["card", "edit", "{id}", "--state", "{status}"] },
    "statusMap": { "started": "开发中", "phase_done": "待测试", "verify": "测试中", "completed": "已完成", "not_completed": "已挂起" },
    "cardFields": { "priority": "优先级：高 / 中 / 低" },
    "defaults": { "issueType": "用户故事" }
  }
],
"integrationDefaults": { "ALM": { "projectId": "<团队的项目编号>" } }
```

- **命令**：`args` 是参数数组，引擎不经过 shell 运行，标题或描述里有空格、换行、引号都不会出问题。Windows 上 npm 安装的命令（`.cmd`）会改用 node 直接运行它的脚本。
- **占位符**：`{title}`（`card.json` 的标题，否则需求说明的标题）、`{body}`（`card.json` 的描述，否则 `spec.md` 全文）、`{card.<字段>}`（`card.json` 中需求方确认过的字段）、`{field.<名称>}`（`defaults` 和项目配置的 `integrationDefaults`，项目可以只写自己的项目编号）、`{id}`、`{url}`、`{status}`、`{feature}`、`{branch}`、`{type}`、`{outcome}`。一个参数只是占位符且没有值时，它和前面的选项一起省略。
- **卡片编号**：`create.id` 是从建卡命令输出中取编号的正则表达式（取名为 `id` 的组或第一个组），`url` 同理，可以不写。
- **状态**：`statusMap` 的键是流水线事件：`started`（开始开发）、`approval`（等待确认方案）、`blocked`（等待需求方决定）、`phase_done`（研发完成，待测试）、`verify`（开始测试验证）、`completed`（完成；可以用 `completed_with_issues`、`not_completed` 细分）、`failed`（中断）。没写的事件不改状态。"只做研发"的需求在研发完成时发的是 `phase_done`。
- **卡片字段由 AI 整理、需求方确认**：写了 `cardFields` 时，`/laoshi` 在请需求方确认需求说明时，从需求说明中整理出这些字段的取值一起确认，写进功能目录的 `card.json`。命令的写法固定在配置里，运行时不让 AI 决定怎么调用。
- **失败不影响流水线**：调用失败或超时（`timeoutSeconds`，默认 60）记在状态文件里，下一个事件时先按顺序补发；等待中的状态只留最新的一个，不会重复建卡。流水线没在运行时，`laoshi sync <需求>` 立即补发（插件中也有"同步到外部系统"）。
- **先试再用**：`laoshi integration test [需求]` 显示每个事件会执行的完整命令（用这个需求的需求说明和 `card.json` 填好），不真正调用；`laoshi integration fields` 显示需求方要确认的字段。
- 认证由工具自己负责（例如工具已登录本机账号）。不要把口令写进配置；工具需要时放在环境变量里。
