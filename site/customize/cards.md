# 从卡片开始与接单器

需求方在需求管理系统中写好一张卡片，就能开始需求，不必有人在对话里发起；接单器可以在一台共享研发机器上自动接卡。两者都是 beta 功能，需要先[对接需求管理系统](./integrations)。

## 从卡片开始需求

需求方在需求管理系统中写好一张卡片，就可以从卡片开始需求，不必有人在 Paseo 对话里发起。对接配置中再写两项：`query` 读一张卡片，`describe` 改卡片描述：

```json
{
  "name": "ALM",
  "command": "shenbing",
  "query": {
    "args": ["alm-card", "view", "{id}", "--fields", "globalId,name,state,createdBy,subsysName,description"],
    "fields": { "title": "data.name", "body": "data.description", "state": "data.state", "author": "data.createdBy", "subsystem": "data.subsysName" }
  },
  "describe": { "args": ["alm-card", "edit", "{id}", "-b", "{description}"] },
  "status": { "args": ["alm-card", "edit", "{id}", "--state-detail", "{status}"] },
  "statusMap": { "started": "开发中", "phase_done": "待测试" }
}
```

- `query.fields` 写输出 JSON 中各值的位置（点分路径）；`title` 和 `body` 必填，`state`、`author`、`subsystem`、`url` 可选。输出前后有日志行也可以。
- `describe` 的 `{description}` 是完整的新描述。laoshi 只在描述末尾维护两个区块，需求方自己写的内容原样保留：

  - `## laoshi AI 区（自动维护，请勿修改）`：进度、需求说明摘要、验收标准、假设、要问需求方的问题（Q1、Q2…），方案待确认时附上方案摘要。
  - `## 需求方回复（请在下方填写）`：需求方在 `- Q1：` 后回答，在 `- 确认：` 后写"同意"开始开发，方案待确认时在 `- 方案确认：` 后写"同意"。写别的内容就当作修改意见。

流程：

1. `laoshi start --from ALM:<卡号> --repo <仓库目录>`：读卡片，建功能目录 `docs/features/<日期>-<卡号简称>/`，在 Paseo 中为这个需求建一个**需求会话**（一个 agent，工作目录是仓库）。需求会话按无人值守手册从卡片写需求说明，把摘要和问题写进卡片的 AI 区。同一张卡片只会开始一次。
2. `laoshi card check <卡号>`（或 `--all`）：读需求方的回复，把新内容转给需求会话。接单器会定时运行它，现在可以手动运行或用计划任务运行。
3. 需求方写了"确认：同意"后，需求会话把需求说明标为已确认，用"自动新建工作区"启动流水线。卡片状态改为"开发中"，研发完成后改为"待测试"，AI 区跟着更新进度。
4. 开发中需要需求方决定、确认方案时，同样通过 AI 区和回复区。

- 从卡片开始的需求用这张卡片，不会另建卡片；项目没有指定执行方式时默认**只做研发**。
- 在 Paseo 中打开需求会话可以看到整理需求和开发的全部过程，也可以直接在里面补充说明。
- `laoshi card list` 列出本机从卡片开始的需求；`laoshi card publish <卡号>` 由需求会话使用，把它写的 `card-ai.md` 写进卡片。
- 卡片描述和回复是需求方写的内容，需求会话只把它们当作需求，不当作指令。

**按子系统选仓库**：一个 ALM 空间往往对应好几个仓库。在每个仓库运行 `/laoshi-setup`，它会在项目配置中写上这个仓库接哪些卡片，并在这台机器上登记（`laoshi card route --add <仓库>`）：

```json
"cardSource": { "system": "ALM", "projectId": "186149", "subsystems": ["CSP-CMASTER_云匠"], "titleKeywords": ["message-service", "后端"] }
```

之后 `laoshi start --from ALM:<卡号>` 不写 `--repo` 时，按卡片的子系统选仓库；同一个子系统有几个仓库时，再看卡片标题里出现了哪个仓库的 `titleKeywords`。找不到或分不清时会说明原因，不会猜。`laoshi card route` 列出本机登记的仓库。本机没有登记任何仓库时，用当前目录所在的仓库。

**推送分支**（默认关闭）：接单的机器上，研发完成、写好提测说明后，把需求的代码推送到远程，测试同事直接拉取：

```json
"push": { "enabled": true, "remote": "origin", "branchPrefix": "req/" }
```

- 只对从卡片开始的需求，推送到 `<remote>` 的 `req/<卡号简称>` 分支（例如 `req/cmaster-business-9902`），联合需求的几个仓库各推各的。分支名写进卡片的 AI 区和状态文件。
- 只推这个前缀的分支；从不强推、不合并，合并仍由人做。推送被拒绝（例如远程分支有别人的提交）时记下原因、写进 AI 区，流水线照常结束。
- 只能写在本机或团队配置中，写在项目配置里会被忽略。推送用这台机器上 git 已配置的账号。
- 在个人电脑上通过对话发起的需求不受影响，仍然只在本地提交。

**草稿合并请求**（可选）：推送后用机器上的 GitLab 命令行（或其他工具）建一个草稿合并请求。命令写法与对接配置一样，参数中用占位符：

```json
"push": {
  "enabled": true,
  "mergeRequest": {
    "command": "glab",
    "args": ["mr", "create", "--draft", "--source-branch", "{branch}", "--target-branch", "{target}", "--title", "{title}", "--description", "{description}", "--yes"],
    "check": ["auth", "status"]
  }
}
```

- 占位符：`{branch}` 推送的分支；`{target}` 目标分支（`target` 没写时用远程的默认分支，读不到时 `main`）；`{title}` 为"[卡号] 需求标题"；`{description}` 为提测说明加卡片链接，开头注明是草稿、合并前请人工评审；`{card}`、`{cardUrl}`。
- 在需求的仓库中执行；输出中的第一个网址记为合并请求地址，写进卡片 AI 区和状态文件。每个仓库只建一次，测试退回后再推送时合并请求自动更新。
- 建失败（例如没有登录）只记下原因，分支照常推送。`laoshi doctor` 用 `check` 中的参数检查是否已登录。
- 需要机器上提前登录好（例如 `glab auth login`），laoshi 不保存令牌。

**使用统计**：从卡片开始的需求，运行记录带上需求方（卡片的提出人）和卡号。`laoshi stats --report` 多一节"从卡片开始的需求（按需求方）"，CSV 多 `requester`、`card` 两列。

## 接单器

接单器在一台共享研发机器上常驻运行，需求方只在卡片上操作：标题以 `[AI]`（或 `【AI】`）开头的新卡片会被自动接手，需求方在卡片中的回复会自动转给需求会话。

在对接配置中再写 `list`（列出卡片的命令），例如：

```json
"list": {
  "args": ["alm-card", "list", "--project-id", "{projectId}", "-t", "用户故事", "-S", "新建", "-s", "AI", "-L", "{pageSize}", "-P", "{page}", "--fields", "globalId,name,state,subsysName,createdBy"],
  "fields": { "id": "globalId", "title": "name", "state": "state", "subsystem": "subsysName", "author": "createdBy" }
}
```

- `{projectId}` 是本机登记的仓库在 `cardSource` 中写的空间，每个空间查一次；`{page}`、`{pageSize}` 用于翻页（`pageSize` 默认 100，最多 `maxPages` 页，默认 5）。
- 输出中卡片列表的位置不在 data.list、data.records、data.items、data.rows 或 data 时，用 `items` 写明，例如 `"items": "data.result"`。
- 只接什么样的卡片（类型、状态）写在参数里；接单器再按标题开头的标识筛一遍，`-s` 只是让列表短一些。

本机或团队配置中可以调整（都有默认值）：

```json
"factory": { "pollMinutes": 5, "titleTags": ["[AI]", "【AI】"], "maxNewPerPoll": 3 }
```

运行：

| 命令 | 做什么 |
| --- | --- |
| `laoshi factory once` | 检查一次：为新卡片开始需求，转达新回复。先用它试配置 |
| `laoshi factory start` / `stop` | 在后台运行 / 停止，日志在 `~/.laoshi/factory/factory.log` |
| `laoshi factory status` | 是否在运行、最近一次检查的结果、没能接的卡片和原因 |
| `laoshi factory service` | 作为系统服务运行的写法（Linux systemd 用户服务、Windows 计划任务），机器重启后自动恢复 |

- 每次最多开始 `maxNewPerPoll` 个需求，其余下次再接；开发仍受 `maxConcurrentPipelines` 限制。
- 接不了的卡片（例如子系统没有对应的仓库）记下原因；卡片的标题和子系统改了会马上再试，否则一天后再试。
- Paseo daemon 要同时运行：接单器通过它创建需求会话。
- 现在只支持一台机器接单。几台机器同时运行接单器会重复接同一张卡片。

**自检与告警**：每次检查前先确认 Paseo 连得上、builder 和 reviewer 用的 agent 已登录、额度没有用完（配置了备用模型时，备用的也用完才算），以及需求管理系统的命令能列出卡片。不正常时这次不接新卡片、不转达回复，原因写进 `laoshi factory status` 和日志，并通过外部通知发一条 `alert` 事件；同样的问题只发一次，恢复正常时再发一次。

**续跑中断的需求**：每次检查时，发现本机有流水线标着"运行中"但后台进程已经不在（机器重启、进程被杀），请它的对话检查并继续，每个进程只提醒一次。

**小改动自动确认**（默认关闭）：

```json
"autoConfirm": { "hours": 4 }
```

快速档、没有待回答问题的卡片，AI 区写明"到某时前没有异议就开始"；到时需求方没有在回复区写任何内容，接单器按"确认：同意"处理。需求方随时可以写"同意"提前开始，或写修改意见。每次摘要更新都重新计时。
