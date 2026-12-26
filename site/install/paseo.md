# 在 Paseo 上使用

[Paseo](https://paseo.sh) 是 laoshi 能力最完整的平台：步骤 agent、工作区、服务、定时消息都由 Paseo daemon 提供，需求插件内嵌在 Paseo 的界面里。

## 支持范围

| 项 | 要求 |
| --- | --- |
| Paseo | `0.11–0.22`，daemon 在运行；优先使用网页端（`http://localhost:6767/`），桌面版也可以 |
| agent | Claude Code、Codex、OpenCode、Pi 中至少一种，已在 Paseo 中登录 |

## 安装

```sh
npx -y @yiyi_zhang/laoshi@latest install --platform paseo
laoshi doctor --no-project
```

然后[配置模型](./models#paseo)。完整步骤见[安装](./)。

### 安装选项

| 选项 | 含义 |
| --- | --- |
| `--no-plugin` | 不装需求插件，以后升级也不会装 |
| `--with-plugin` | 之前选了 `--no-plugin`，现在要装上 |

## 在对话里使用

| 聊天 agent | 如何开始 |
| --- | --- |
| Claude Code、OpenCode | `/laoshi 我想……` |
| Pi | `/skill:laoshi 我想……` |
| Codex | 直接说"用 laoshi 帮我……" |

聊天 agent 需要能执行命令和访问本机网络（流水线要连接 daemon）。Codex 请使用 `full-access` 模式。

Paseo 上特有的能力：

- **手动新建工作区**：New workspace → Isolation 选 New worktree，每个需求一个工作区。
- **由 Paseo 管理的服务**：项目的 `paseo.json` 定义环境准备和服务，每个工作区独立端口，见[环境准备与服务](/customize/services)。
- **额度提醒**：读取 Paseo 的用量信息，额度快用完时提醒，见[用量、预算与统计](/customize/usage#额度提醒)。
- **定时任务**：预约开始、提醒、自动继续都用 Paseo 的 Schedules，机器或 daemon 重启后仍然有效。

## 需求插件

安装 `paseo` 平台时默认部署并加载 laoshi 需求插件，在 Paseo 侧边栏显示"需求"。使用方法见[需求看板](/guide/board)。

```sh
laoshi plugin install [--yes]   # 单独补装或重载（例如安装时 daemon 没有运行）
laoshi plugin status            # 插件是否在运行
laoshi plugin remove            # 移除插件
```

- 插件文件放在 `<安装根>/paseo-plugin`。安装时 daemon 没有运行、或没有 `paseo` 命令（桌面版 Paseo 管理的 daemon）时，文件照样就绪：启动 Paseo 后运行 `laoshi plugin install`，或在 Paseo 的 设置 → Plugins 中手动填入这个目录。
- 每次 `laoshi install`、`laoshi upgrade` 和[自动更新](./upgrade#自动更新)都会刷新并重载插件。
- 插件只在本机运行 `laoshi api`，不连接外部服务；插件设置里可以打开"只读"，只看不改。
- 插件每 5 分钟检查本机所有需求，发现"运行中但后台进程已不在"的会自动继续（只读时不做）。
- 安装时用了非默认的 `--home` 时，要让 Paseo daemon 的环境中有对应的 `LAOSHI_HOME`，或在 Paseo 的 设置 → 插件 → laoshi 中填写安装根。
