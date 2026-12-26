# 在 DeepSeek Harness（dsh）上使用

在 dsh 上，laoshi 的用法和其他平台一样：在对话里输入 `/laoshi` 把需求谈清楚、确认需求说明，之后由一组步骤 agent 在后台完成方案、实现、评审、验证和报告，进展发回同一个对话。日常用法见[使用指南](/guide/request)，本页只写 dsh 特有的部分。

## 支持范围

| 项 | 要求 |
| --- | --- |
| dsh | `0.2.x`（`>=0.2.0 <0.3.0`） |
| Node.js | 22.19 或更新；内网 Windows 推荐 Node 24 |
| 系统 | Windows、macOS、Linux。Windows 上不需要 PowerShell：laoshi 自己只启动 `node` 和 `cmd.exe`；步骤 agent 执行命令时，PowerShell 被禁止的机器需要团队的 bash 插件 |

在 dsh 上，步骤 agent 和定时消息由 laoshi 的 dsh 插件提供（步骤 agent 是挂在你的对话下的子会话）；为需求新建工作区、启动服务用 laoshi 的内置实现（`git worktree`，以及项目的 `.laoshi/services.json`）。

## 安装和升级

```bash
npx -y @yiyi_zhang/laoshi@latest install --platform dsh
# 公司内网只有 npm 镜像时：
npx -y --registry=https://npm.example.internal/ @yiyi_zhang/laoshi@latest install --platform dsh
```

安装会把 skill 写进 dsh 的 skill 目录（`$DSH_HOME/skills`，默认 `~/.dsh/skills`），把 laoshi 的 dsh 插件装进 profile（默认 `web`）并在 `cordis.patch.yml` 中挂载。装好后**重启 dsh**（`dsh --profile web`）。连 npm 镜像也没有的机器，用[离线安装](/install/offline)。

### 安装选项


| 选项 | 含义 |
| --- | --- |
| `--dsh-home <目录>` | dsh 的数据目录，默认 `DSH_HOME` 或 `~/.dsh` |
| `--profile <名称>` | 插件装进哪个 profile，默认 `web` |
| `--dsh-bin <路径>` | dsh 的 `bin.js`，`dsh` 不在 PATH 中时写 |
| `--approvals ask\|allow` | 步骤 agent 的审批请求：`ask` 交给人（默认），`allow` 直接批准 |
| `--no-board` | 不随 dsh 启动需求看板 |
| `--board-port <端口>` | 固定需求看板监听的本地端口（默认自动分配） |

::: tip 升级
laoshi 会[自动更新](./upgrade#自动更新)，新插件在重启 dsh 后生效。手动升级用 `laoshi upgrade`，插件会被完整覆盖、挂载配置自动更新（保留 `approvals` 等原有设置），不需要先卸载旧插件。其他选项、升级和卸载见[安装](/install/)和[体检、升级与卸载](/install/upgrade)。
:::

## 选择模型

各角色的模型写在 `~/.laoshi/config.json` 的 `agents` 中。`provider` 写成 `<dsh 的提供方>/<模型>`，这个角色的步骤就用它；`thinkingOptionId` 是推理强度。`dsh/chat-model` 表示用对话的模型（安装时的默认值）：

```json
"agents": {
  "builder":  { "provider": "dsh/chat-model" },
  "reviewer": { "provider": "deepseek/deepseek-reasoner", "thinkingOptionId": "high" }
}
```

`laoshi doctor` 会列出 dsh 中可用的模型，并逐个角色检查；写错模型名时显示 ✗ 并列出可用的模型。

## 使用

- **发起需求**：在 dsh 中以项目目录为工作目录新建对话，输入 `/laoshi 我想……`。每个步骤是这个对话下的一个子会话，名字形如"[20261012-sms-login] 6-代码评审 第2轮"。
- **为需求新建工作区**：在主分支上发起时，`/laoshi` 会建议"开发时自动新建工作区"：laoshi 用 `git worktree` 在安装根下为需求建工作区，项目 `.laoshi/services.json` 中的准备命令和服务会在那里运行（`/laoshi-setup` 会生成这个文件）。
- **审批**：`--approvals ask` 时，步骤需要批准的操作会通知到对话，在 dsh 界面中打开对应的子会话批准或拒绝，流水线随后继续。
- **预约和提醒**：用 dsh 的定时任务实现，例如确认需求后说"今晚 10 点开始"。

## 需求看板

重启 dsh 后，左侧导航栏有 **"需求看板"**（`/laoshi/`），在 dsh 界面内打开，跟随 dsh 的深浅主题、沿用 dsh 的登录：

- 顶部切换 **需求 / 使用统计 / 配置**；"需要你处理"的需求排在最前。
- 需求详情中可以确认方案、回答问题、停止、继续、开始测试验证、改需求、转交，以及验收和一键试用。
- 步骤旁的 **"查看执行记录 ↗"** 和顶部的 **"打开需求对话 ↗"** 跳回对应的子会话或需求对话；在需求对话或步骤子会话的顶部栏，**"需求：<标题>"** 按钮直达看板里的这个需求。

## 还不支持的

::: info
- 平台额度提醒、平台的 agent profile（dsh 没有对应能力）。
- 联合需求（几个仓库各建工作区）已实现，但还没有在真实 dsh 上完整验证过。
:::

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 体检：没有找到 laoshi 的 dsh 插件 | dsh 没有启动，或启动时用的不是安装时的 profile；确认 `cordis.patch.yml` 末尾有 `laoshi-dsh-plugin` 一段，然后重启 dsh |
| 体检：连不上 laoshi 的 dsh 插件 | dsh 刚启动还没加载完，等几秒再试；仍不行时看 `<dsh 目录>/laoshi/plugin.log` |
| `/laoshi` 找不到 | 确认 `<dsh 目录>/skills/laoshi/SKILL.md` 存在；dsh 的 `DSH_HOME` 和安装时的 `--dsh-home` 要一致 |
| 左侧栏没有"需求看板" | 安装后没有重启 dsh，或安装时用了 `--no-board`；`laoshi doctor` 会显示看板的运行和挂载状态 |
| 步骤 agent 执行命令失败，提示 PowerShell 不可用 | 团队的 bash 插件没有在这个 profile 中启用 |
