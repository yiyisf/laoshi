# dsh-steward（总管）

DeepSeek Harness（dsh）插件。你只和一个助手说要做什么，由它拆分任务、安排多个 agent 并行执行、验收、汇报；你点头后它才合并。

![总览：所有对话里等你处理的事、进行中的任务，以及 laoshi 的需求](docs/overview.png)

![对话里的实时任务卡](docs/chat.png)

## 安装

需要 Node 22+、git，dsh `>=0.2.2-rc.5 <0.4.0`。目前随 laoshi 的安装包提供，以后单独发布（[ADR 0010](../../docs/adr/0010-steward-ships-with-laoshi.md)）：

```sh
npx -y @yiyi_zhang/laoshi@beta install --platform dsh --steward
```

重新启动 dsh，新建会话时把预设选为“总管”。之后随 laoshi 更新。移除：`laoshi install --platform dsh --no-steward`，任务记录保留。

不装 laoshi 时，从源码安装（需要 pnpm）：`dsh plugin --profile web add file:/path/to/laoshi/packages/dsh-steward`。这样装的，laoshi 不会改动它。

## 怎么用

在项目目录里新建会话，直接说需求，例如“todo 命令想支持截止日期，过期的要能看出来”。之后：

1. 总管读代码，必要时问你一两个问题，然后分好任务并告诉你。
2. 任务在后台执行，对话可以继续，也可以关掉页面。进度看对话里的任务卡，或侧栏的“总管”页。
3. 做完后总管汇报结果，问你是否合并。你同意后还会弹窗确认一次，然后合并到你开始时所在的分支，不推送。

中途改主意，直接告诉总管。它可以追加、取消、暂停任务，也可以把补充说明转给正在工作的执行者。

## 同时管多件事

侧栏“总管”页的**总览**汇总所有对话里的任务单。有事等你时，侧栏图标上有圆点。

- **等你处理**：执行者的提问、卡住的任务、待批准的操作、待合并的改动。可以就地答复、重试、合并。你在页面上做的操作，总管会随下一条进展得知。
- **先后**：任务单有高、普通、低三档优先级。后一件依赖前一件时可以排队，前一件合并后自动开始。
- **改动重叠**：两份任务单改了同样的文件时会提示。合并时如果目标分支已有新提交，先合到一起重跑总检查，通过才合并；有冲突就自动安排一个任务解决，你的分支保持原样。
- **用量上限**：可以给每份任务单设 token 上限，超过就暂停，问你要不要继续。

结束的任务单可以手动**归档**，14 天后也会自动归档。归档后仍能打开，能按标题、任务或改过的文件搜索，能导出复盘（结果、退回原因、没处理的评审建议）。总管也会查这些记录，回答“上次是怎么做的”。

## 看清每一步

![步骤回放：每个操作的耗时、输入和输出](docs/replay.png)

点开任务，“过程”里是每一步：实现、检查、评审、返工、合入。

- agent 做的步骤：回放它的每次操作，带耗时、输入、输出，可以只看出错的或最慢的。
- **打开会话**：进入那个 agent 的完整对话，结束后、dsh 重启后都能打开。
- **让总管分析**：总管读这一步的记录，在对话里告诉你为什么返工、慢在哪里。
- 程序做的步骤：检查的命令和输出，或者合入的代码改动。

## 和 laoshi 配合

两者分工不同：**laoshi** 把一个业务需求从对齐带到验收；**总管**安排工程上的事，如修缺陷、重构、调研、批量修改。

同一个 dsh 里装了 laoshi 的插件时，会自动连上：

- laoshi 的需求显示在总览里；等你确认方案、回答问题、继续开发的，在“等你处理”里直接处理。
- 对总管说一个业务需求，它可以交给 laoshi。laoshi 会新开一个对话和你对齐，需要你或做完时，总管会告诉你。
- 方案只能由你确认，总管代为提交时也会先弹窗问你。

这里只用 laoshi 公开的 JSON 接口（`laoshi api`），两边互不依赖，没装 laoshi 不影响使用。

## 程序保证什么

拆任务和写汇报由模型决定；下面这些由程序执行，不依赖模型是否听话：

- 每个改代码的任务在自己的 git worktree 里做，互不影响，你的工作目录在合并前不变。
- 执行者交付后，依次运行检查命令、独立评审，通过后合入任务单自己的分支。失败就带着原因返工，默认最多 3 轮，仍不通过就停下来告诉总管。
- 全部任务合在一起后，再跑一次总检查。
- dsh 重启后，没做完的任务接着做。
- 总管没有改文件和跑命令的工具；执行者不能再转包，也不能绕过总管问你；评审没有改文件的工具，它留下的改动会被丢弃。

## 配置

不配置也能用。日常调整在“总管”页的**设置**里，保存后下一步就生效；角色名单和项目名单的变化对新对话生效。页面会检查模型是否可用、项目目录是否存在，并标明每个值来自哪里。

![设置页](docs/settings.png)

设置分三层，后面的优先：

| 层 | 放在哪里 | 适合 |
|---|---|---|
| 内置默认 | — | |
| 配置文件 | `$DSH_HOME/profiles/web/cordis.patch.yml` | 管理员统一下发 |
| 设置页 | `$DSH_HOME/steward/settings.json` | 个人调整；可以复制出来给同事导入 |

配置文件的写法：

```yaml
- id: dsh-steward
  config:
    concurrency: 3            # 每个对话同时工作的 agent
    maxAgents: 6              # 全部对话合计
    maxRounds: 3              # 一个任务最多做几轮
    taskTimeoutMinutes: 45
    checkTimeoutMinutes: 10
    tokenBudget: 0            # 每份任务单的 token 上限，0 为不限
    autoArchiveDays: 14       # 0 为不自动归档
    laoshi: true
    projects:                 # 登记后，可以在任何对话里让总管去做
      billing:
        path: /work/billing
        notes: 接口改动要同步更新文档
        taskChecks: [npm run lint]   # 每个任务完成后运行
        checks: [npm test]           # 全部合在一起后运行
    roles:                    # provider 和 model 要一起写
      reviewer:
        provider: my-provider
        model: my-strong-model
      security:               # 也可以新增角色
        name: 安全检查
        notes: 检查权限、注入和密钥泄露；只交报告
```

`roles.<id>` 还可以写 `writes`（能否改文件，新角色默认不能）、`reasoningEffort`、`preset`。只能在配置文件里写的：`workerPreset`（执行者用的 dsh 预设，默认 `standard`）、`links`（从你的目录借给 worktree 的目录，默认 `node_modules`，以符号链接提供，不会提交）、`home`（数据目录，默认 `$DSH_HOME/steward`）。

**项目自己的规矩**放在仓库根目录的 `.steward.json`，提交后团队共用，会加到登记的内容上：

```json
{ "notes": "提交信息用中文", "taskChecks": ["npm run lint"], "checks": ["npm test"] }
```

## 和 Paseo 的对照

| Paseo | 这里 |
|---|---|
| 自己创建 agent、写提示词 | 总管拆任务、写说明，程序启动 agent |
| 自己建 workspace / worktree | 每个任务自动建立，合并后清理 |
| agent profile | `roles`，可以在设置页改 |
| 打开某个 agent 的对话 | 每一步都能打开会话，另有逐步回放 |
| 归档 agent / workspace | 任务单整份归档，可搜索 |
| committee（两个 agent 会诊） | 总管安排两个调研任务并行，再判断 |
| 订阅 agent 状态、逐个查看 | 只在需要总管判断时通知它 |
| 定时任务 | dsh 自带的定时工具，总管可以使用 |
| 没有对应 | 自动检查、独立评审、失败返工、合并前确认 |

没有做：调度其他厂商的 agent（Claude Code、Codex 等）、跨机器执行、终端和浏览器控制。

## 限制

- 目录不是 git 仓库时，直接在目录里改，写任务逐个执行；没有隔离、评审和合并确认。
- 工作开始于最近一次提交，未提交的改动执行者看不到；合并前要先提交或收起它们。
- 检查命令在 dsh 沙箱里运行，只能写自己的 worktree。命令按本机 dsh 的 shell 写；dsh 的 shell 是 PowerShell 时（Windows 上的默认值）改由 `cmd.exe` 执行，不启动 PowerShell，命令里不能用 `%变量%`。
- dsh 的 Windows 沙箱不允许两类命令：由 Node 再启动子进程的（多数前端测试框架，报 `spawn EPERM`）和 Git Bash 脚本。遇到时任务会停下并说明原因，不会当成代码没通过；在这个对话的权限里改为“完全权限”再重试，命令就不经过沙箱，也就不再限制它能写哪里。
- 执行者自己运行命令用的是 dsh 提供的命令工具。禁止 PowerShell 的 Windows 机器上，要在同一个 profile 里启用团队的 bash 插件。
- 交给 laoshi 后新开的对话在 dsh 侧栏里列在“未分组”下，从总览可以直接打开。
- 每个改代码的任务至少用两个 agent（实现和评审），比单个对话更费 token。

## 开发

```sh
npm test                       # 内核测试，真实 git，无需 dsh
node e2e/run.mjs --dsh <装有 @deepseek-ai/dsh 的目录> --playwright <装有 playwright-core 的目录>
```

端到端测试启动真实的 dsh 和浏览器，只有模型是按脚本回答的；浏览器路径用环境变量 `CHROMIUM` 指定。一次一分钟多，截图在输出目录的 `shots/`。

| 文件 | 内容 |
|---|---|
| `lib/engine.mjs` | 任务状态机：并行、检查、评审、返工、合并、恢复 |
| `lib/git.mjs`、`lib/store.mjs` | worktree 与合并；落盘 |
| `lib/settings.mjs` | 分层的配置、校验、`.steward.json` |
| `lib/trace.mjs`、`lib/recap.mjs` | 步骤回放；复盘和搜索 |
| `lib/laoshi.mjs` | 通过 `laoshi api` 配合 laoshi |
| `lib/api.mjs` | 页面用的接口 |
| `lib/prompts.mjs`、`cordis.patch.yml` | 执行者和评审的提示词；总管的提示词 |
| `index.mjs`、`tools.mjs`、`client.js` | 接入 dsh：服务、总管的工具、界面 |
