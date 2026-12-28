# dsh 适配器

让 laoshi 运行在 DeepSeek Harness（dsh）上。设计见 [dsh-adapter](../../docs/design/dsh-adapter.md)，决定见 [ADR 0008](../../docs/adr/0008-capability-sources-and-platform-plugin.md)，摸底结果见 [dsh 摸底报告](../../docs/discovery/dsh/report.md)。

## 组成

| 部分 | 位置 | 做什么 |
| --- | --- | --- |
| 插件（服务端 + 前端面板） | `plugin/`（npm 包 `laoshi-dsh-plugin`，含 `index.mjs` 与 `client.js`） | 运行在 dsh host 与 Web 界面中：在对话下创建步骤 agent、向对话发定时消息、按策略回答步骤的审批请求，把会话的创建、发送消息、取消、状态、历史转给 dsh 的会话控制器；在左侧导航栏挂载需求看板（`/laoshi/`，代理托管的共享看板，复用 dsh 登录校验）和会话顶部栏的"需求：<标题>"入口。不含流程逻辑 |
| 运行时 | `dsh-runtime.ts` | 引擎一侧的 `AgentRuntime` 实现，只通过插件做事，不调用 dsh 的 `/api` |
| 本地通道 | `plugin/channel.mjs` | 两边共用的约定：插件在 `$DSH_HOME/laoshi/` 下监听本地 socket（Windows 上是命名管道），并写一个随机令牌，只有同一用户能读到，调用时必须带上 |
| 测试 | `test/` | 插件配上模拟的 dsh 服务，运行时通过真实的 socket 调用插件；属于 `npm test` |
| 总管的安装 | `steward.mjs` | `--steward` 时另外装上 [dsh-steward](../../packages/dsh-steward/README.md)（见 [ADR 0010](../../docs/adr/0010-steward-ships-with-laoshi.md)） |
| 端到端检查 | `e2e/` | 在真实的 dsh 上跑一条完整的流水线，只有模型是模拟的；需要装好 dsh，不属于 `npm test` |

## 安装与使用

使用者按 [在 DeepSeek Harness 上使用](../../site/install/dsh.md) 安装（`laoshi install --platform dsh`，由 `install.mjs` 完成插件安装、`cordis.patch.yml` 挂载和 skill 渲染）。没有 npm 源的机器用离线安装包（`scripts/pack-intranet.mjs` 生成，见[离线安装](../../site/install/offline.md)）；`intranet/install.mjs` 等同于 `laoshi install --platform dsh`，`intranet/make-sample.mjs` 生成[内网验证清单](../../docs/maintainer/内网验证清单.md)用的样例项目。

手工挂载（调试插件时）：

```sh
dsh plugin --profile web add file:<laoshi>/adapters/dsh/plugin
```

在 `$DSH_HOME/profiles/web/cordis.patch.yml` 末尾加上：

```yaml
- insert:
    - id: laoshi-dsh
      name: 'laoshi-dsh-plugin'
      config:
        approvals: ask   # ask：步骤的审批请求交给人（默认）；allow：直接批准一次
        kitRoot: '<laoshi>'
        board: true      # 随 dsh 启动需求看板，挂在左侧导航栏（/laoshi/）
```

配置中 `platform.adapter` 为 `dsh`（与其他平台并存时写在 `platform.dsh` 中，运行时按 `DSH_SESSION_ID` / `LAOSHI_PLATFORM` 选择）。引擎从 `DSH_SESSION_ID` 识别发起的对话，从 `DSH_HOME` 找到插件；对话的 shell 运行在会话目录中，所以仓库目录就是当前目录。

## 实现范围

已实现：`AgentRuntime` 的全部必需能力（核对发起的对话，创建、等待、追问、打断步骤 agent，续接，向对话发消息），以及定时消息（支持 `expiresAt` 到期由插件自动取消）和取消、定时新建独立会话（`scheduleNewAgent`）、审批（等人时 `wait` 返回 `permission`）、工具调用记录（危险命令拦截、大目录搜索打断、最近活动）、用量、`providerStatus`（列出已配置模型提供方），以及挂在左侧导航栏的共享需求看板（`/laoshi/` 代理）。在新建的工作区中开发（`--worktree`）和由 laoshi 管理的服务使用 laoshi 的内置实现（`git worktree`，以及 `.laoshi/services.json` 中定义的服务，见 [builtin-capabilities](../../docs/design/builtin-capabilities.md)）。

还没有实现：

| 能力 | 现在的行为 | 计划 |
| --- | --- | --- |
| 联合需求（几个仓库各建工作区） | 用内置 worktree，单元测试覆盖了新建工作区，但还没有真实 dsh 端到端检查 | 内网实机验证 |
| 额度、平台 agent profile | 返回 `null` | — |
| 浏览器能力检测（`capabilities`） | 返回 `null` | 需在真实 dsh 上确认插件探测 API 后实现 |
| Windows 上的端到端检查 | 运行时和插件按 Windows 写好（命名管道），已在内网 Windows 上用真实模型跑通需求全流程（2026-11-25，见下文），但 `e2e/run-e2e.mjs` 没有在 Windows 上跑过 | — |

## 等待步骤的开销

步骤要运行几分钟到几十分钟，引擎大部分时间在等。插件用 dsh 的事件通知引擎，不反复查询：

- `wait`：一次调用等到步骤停下、要审批或时间到，最长 50 秒。步骤结束后立即返回，并带上最后一句话和用量。
- 查一个会话时直接问 dsh 里已经加载的 agent。只有没加载的会话才查 `sessions.list`，它的开销随会话总数增长。
- 步骤 agent 的命令随 `session/event` 记在内存里，历史只读一次。

在 dsh 中测量（Linux，100 个历史对话，1 个步骤在运行；`e2e/perf.mjs`，2026-12-28）：

| | dsh 0.2.2-rc.5 之前 | 之后 | dsh 0.3.0-rc.5 之前 | 之后 |
| --- | --- | --- | --- | --- |
| 查一次状态 | 172 ms | 2.4 ms | 63 ms | 2.2 ms |
| 每分钟调用插件 | 35 次 | 11 次 | 36 次 | 11 次 |
| dsh 每分钟的 CPU 时间（含 dsh 自己的） | 7.2 秒 | 3.8 秒 | 2.7 秒 | 2.6 秒 |
| 步骤结束到引擎知道 | 2.1 秒 | 0.3 秒 | 1.5 秒 | 0.3 秒 |

```sh
LAOSHI_E2E_DSH=<装有 @deepseek-ai/dsh 的目录> npx tsx adapters/dsh/e2e/perf.mjs [--root <另一份 laoshi>] [--chats 100]
```

更新 laoshi 后、dsh 重启前，dsh 里运行的还是旧插件：引擎发现它没有 `wait` 时改用定时查询，并在日志里提示。

## 端到端检查

```sh
LAOSHI_E2E_DSH=<装有 @deepseek-ai/dsh 的目录> node adapters/dsh/e2e/run-e2e.mjs [--out <目录>] [--worktree]
```

加 `--worktree` 时，样例仓库在 main 上，带一个服务和一条准备命令（`.laoshi/services.json`）。脚本通过启动器加 `--worktree` 启动流水线，额外检查以下几项：需求的工作区是安装目录下的 `git worktree`；准备命令已运行；步骤 agent 在工作区中工作；验证前内置服务已启动并通过健康检查；流水线结束后服务已停止。

脚本会做这些事：建一个独立的 `DSH_HOME`，装上插件，用 `e2e/step-model.mjs` 模拟模型，启动 dsh；建一个对话；在对话里用 quick 档跑一条流水线；最后检查结果并写出 `report.md`。

模拟模型对每个步骤，通过 dsh 的 bash 工具写出产出文件和合格的结果文件，所以这个检查验证的是"引擎 → 插件 → dsh 子 agent → 文件 → 引擎"整条链路是否接通，不代表模型的能力。

`e2e/host.mjs` 检查流水线没用到的部分，不到一分钟：用 `laoshi install --platform dsh --steward` 装好两个插件，启动 dsh，再检查定时消息、打断、越权请求、看板的登录校验；加 `--playwright <装有 playwright-core 的目录>` 时还在浏览器里点一遍需求看板、对话顶部按钮和总管页。

最近一次结果（2026-12-28，Linux，Node 24.22，dsh `0.3.0-rc.5` 和 `0.2.2-rc.5`）：流水线 11 项、加 `--worktree` 17 项、`host.mjs` 15 项，全部通过。插件代码没有为 0.3 改动。两个版本的 dsh 都把子 agent 的审批策略固定为"不询问"，步骤的越权请求会被直接拒绝，`approvals` 对它不起作用。

更早的结果（2026-11-01，Linux，dsh 0.2.2-alpha.2）：不加参数时 8 项检查全部通过（M4b 时 Node 24.22 和 22.20 各跑一次，M2b 时 Node 24.22）；加 `--worktree` 时 14 项全部通过（M2b，Node 24.22）。7 个步骤（方案设计 → 方案审核 → 代码实现 → 代码评审 → 提测说明 → 功能验证 → 完成报告）都以带标签的子 agent 挂在对话下，流水线状态为 `completed`，进展和结束通知都发回了对话。

实机适配补充（2026-11-24，macOS，Node 24.10.0，`@deepseek-ai/dsh@0.2.2-rc.5`）：插件已针对 `0.2.2-rc.5` 调整的 `subagents.startActivation`（扁平顶层参数）、`subagents.interrupt`、`schedule.create`/`edit`（含 `cron.time_zone`）与 `sessions.events` 做了双版本兼容；重跑 `run-e2e.mjs --worktree` 跑通 16/17 项核心链路（全部 7 个步骤、worktree、`setup`、内置服务启动/健康检查/停服务、按角色选用 `e2e/step-1` 与对话结束通知；仅环境日志检查因测试机 `~/.agents/skills/` 中遗留旧版 `req-setup` 描述含 Paseo 字样而提示），另在隔离宿主实机验证了 `board: true` 托管看板网页渲染、主题交互、`schedule`（含 `expiresAt`）、`scheduleAgent`、`cancelSchedule` 与 `laoshi doctor` 全部正常。

内网实机验证（2026-11-25，Windows，`@deepseek-ai/dsh@0.2.2-rc.5`，laoshi `0.3.1-beta.2`）：内嵌「需求看板」面板、会话顶部栏 **「需求：<标题>」** 快捷跳转、全宽需求详情与 Paseo 一致化视图、各阶段执行记录与原对话跳回，以及真实模型完成全流程需求均实机验证通过。
