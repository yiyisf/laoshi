# 安装

每台机器只装一次，装在运行 agent 平台的那台机器上，之后这台机器上所有项目的对话都能使用 `/laoshi`。通常由开发同事安装，有经验的测试或产品同事也可以按步骤完成。

<DocCards :items="[
  { title: 'Paseo', text: 'Paseo 0.11–0.22。步骤 agent、工作区、服务、定时消息都由 Paseo 提供', link: '/install/paseo' },
  { title: 'DeepSeek Harness', text: 'dsh 0.2.x–0.3.x。由 laoshi 的 dsh 插件提供步骤 agent，内嵌需求看板', link: '/install/dsh' },
  { title: '摸高', text: '以专家的形式使用，第一次使用时自动安装到工作区', link: '/install/mogao' },
]" />

## 前置条件

| 项目 | 要求 | 如何确认 |
| --- | --- | --- |
| Node.js | 22.19 或更新 | `node -v` |
| npm | Node.js 自带；公司网络可以用镜像 | `npm -v` |
| git | 近期版本 | `git --version` |
| 平台 | Paseo 0.11–0.22 的 daemon 在运行（网页端 `http://localhost:6767/` 或桌面端能对话）；或已装好 dsh | 用它开一个对话 |
| 模型 | Paseo：Claude Code、Codex、OpenCode、Pi 至少一种已在 Paseo 中登录；dsh：对话用的模型能正常回答 | 问一句话 |

## 一步安装

只需要一条命令，装好 `laoshi` 程序、配置、skill 以及对应平台的插件：

::: code-group

```sh [Paseo]
npx -y @yiyi_zhang/laoshi@latest install --platform paseo
```

```sh [DeepSeek Harness]
npx -y @yiyi_zhang/laoshi@latest install --platform dsh
```

```sh [公司内网（npm 镜像）]
npx -y --registry=https://npm.example.internal/ @yiyi_zhang/laoshi@latest install --platform dsh
```

:::

安装依次：

1. 检查 Node.js、npm 和 git，确定 npm 源；
2. 从 npm 安装 `laoshi`（全局目录不可写时装到 `~/.laoshi/npm`，不需要 sudo）；
3. 写好安装根 `~/.laoshi` 和安装级配置（平台、各角色用的模型）；
4. 把 `/laoshi` 等 skill 按平台渲染后装进平台的 skill 目录（不覆盖别人放的同名 skill）；
5. 部署平台插件：Paseo 上加载需求插件，dsh 上安装并挂载 dsh 插件和需求看板；
6. 在 `~/.laoshi/bin` 中放好 `laoshi` 命令。

Windows 上在 cmd 或 Git Bash 中运行即可，不需要 PowerShell，也不需要管理员权限。

::: tip 其他情况
- **体验测试版**：把 `@latest` 换成 `@beta`；**指定版本**：`@<版本>`。
- **公司内网只有 npm 镜像**：`--registry` 写的地址会保存为本机的 npm 源（屏幕上会写出原来的值），以后 `laoshi upgrade` 也从镜像取。只想这一次用镜像时加 `--no-save-registry`。镜像上还没有这个版本（同步有延迟）时会直接说明。
- **连 npm 镜像也没有**：用[离线安装](./offline)。
- **已经有程序目录**（git 克隆、解压的安装包）：在程序目录中 `npm ci --omit=dev`，再运行 `node bin/req.mjs install --platform <平台>`。
:::

装好后先做[体检](./upgrade#体检)，然后[配置模型](./models)。

## 安装布局

程序和本机配置分开存放，升级只替换程序，配置不动：

```text
<npm 全局目录>/laoshi/     程序（全局目录不可写时在 ~/.laoshi/npm 下）
~/.laoshi/                 安装根（LAOSHI_HOME 可以换位置）
├── config.json            安装级配置：平台、各角色的模型
├── install.json           安装记录（--check、--uninstall 用）
├── bin/laoshi(.cmd)       laoshi 命令（不在 PATH 时用）
├── prompts.local/         本机提示词覆盖（可选）
└── notifiers/             外部通知模块（可选）
<skill 目录>/laoshi*/      按平台渲染的 skill，带 .laoshi-install.json
```

skill 装到哪里由平台决定：

| 平台 | skill 目录 |
| --- | --- |
| Paseo | `~/.agents/skills`（Codex、Pi、OpenCode 等读取），`~/.claude` 存在时还有 `~/.claude/skills` |
| dsh | `$DSH_HOME/skills`（默认 `~/.dsh/skills`） |

`laoshi` 命令找不到时，使用安装根中的命令：`~/.laoshi/bin/laoshi`（Windows 上是 `%USERPROFILE%\.laoshi\bin\laoshi.cmd`），或把那个目录加进 PATH。

## 安装选项

| 选项 | 含义 |
| --- | --- |
| `--platform <paseo\|dsh\|mogao\|cli>` | 装到哪个平台。第一次安装时要写；已有安装后再装另一个平台会**并存**加入；省略时更新已安装的全部平台 |
| `--home <目录>` | 安装根，默认 `LAOSHI_HOME` 或 `~/.laoshi` |
| `--target <目录>` | 另外把 skill 装到这个目录（可以写多次） |
| `--force` | 覆盖同名的、不是 laoshi 装的 skill（默认跳过并列出） |
| `--check` | 只检查，不改动（也可以用 `laoshi check`） |
| `--dry-run` | 演练：显示要做的事，不写文件 |
| `--uninstall` | 卸载指定平台的 skill 和插件 |
| `--registry <地址>`、`--no-save-registry` | 只用于一步安装和 `laoshi upgrade`：这次用的 npm 源，是否保存 |

各平台专用的选项见 [Paseo](./paseo#安装选项)、[DeepSeek Harness](./dsh#安装选项)。

**同名 skill**：带 `.laoshi-install.json` 标记的是 laoshi 装的，会被更新；paseo-req-kit 装的（带 `.req-kit-install.json`）和别人放的都不覆盖，安装器会列出它们，确认后再用 `--force`。

**同机多平台**：已经装过一个平台（例如 Paseo），再安装 dsh 时，原有的默认平台保留，dsh 以并存方式加入（`platform.dsh`），各平台的 skill 和插件互不覆盖。`laoshi upgrade` 会一起刷新。

::: details 命令行 agent（`--platform cli`）
不依赖平台、直接驱动 `claude -p` / `codex exec` 的方式已冻结，不推荐新安装：没有通知发回对话，进展只能用 `laoshi status` 查看。想用 Claude Code、Codex 时，在 Paseo 中登录它们后用 Paseo 平台。说明见 [命令行 agent 适配器](/maintainer/adapters/cli)。
:::

## 需求看板与平台插件

需求看板（使用方法见[需求看板](/guide/board)）的各平台入口：

| 平台 | 入口 | 安装 |
| --- | --- | --- |
| Paseo | 侧边栏"需求"（Paseo 需求插件） | `install --platform paseo` 默认安装并加载（`--no-plugin` 跳过）。详见 [Paseo](./paseo#需求插件) |
| dsh | 左侧导航栏"需求看板" | `install --platform dsh` 默认开启（`--no-board` 关闭），重启 dsh 后出现 |
| 任何平台 | `laoshi board` 在浏览器中打开 | 不需要另外安装 |

`laoshi install`、`laoshi upgrade` 会同时刷新插件，保持和 laoshi 同一版本。另外，`laoshi mcp` 以 MCP 服务提供需求列表、详情、文档和操作，任何支持 MCP 的 agent 平台都可以接入。
