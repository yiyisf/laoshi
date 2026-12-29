# 在 DeepSeek Harness（dsh）上使用

在 dsh 上，laoshi 的用法和其他平台一样：在对话里输入 `/laoshi` 把需求谈清楚、确认需求说明，之后由一组步骤 agent 在后台完成方案、实现、评审、验证和报告，进展发回同一个对话。日常用法见[使用指南](/guide/request)，本页只写 dsh 特有的部分。

## 支持范围

| 项 | 要求 |
| --- | --- |
| dsh | `0.2.x`、`0.3.x`（`>=0.2.0 <0.4.0`）。选装的[总管](#总管-选装)需要 `0.2.2-rc.5` 或更新 |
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
| `--steward` | 另外装上[总管](#总管-选装)，以后随 laoshi 一起更新 |
| `--no-steward` | 移除由 laoshi 装的总管 |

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
- **审批**：步骤 agent 沿用对话的权限范围。从 `0.2.2-rc.5` 起，dsh 对子会话超出范围的操作直接拒绝，不弹窗；步骤会在结果里说明。需要更大的范围时，先在对话中调整权限再继续。其他会弹出的请求按 `--approvals` 处理。
- **预约和提醒**：用 dsh 的定时任务实现，例如确认需求后说"今晚 10 点开始"。

## 需求看板

重启 dsh 后，左侧导航栏有 **"需求看板"**（`/laoshi/`），在 dsh 界面内打开，跟随 dsh 的深浅主题、沿用 dsh 的登录：

- 顶部切换 **需求 / 使用统计 / 配置**；"需要你处理"的需求排在最前。
- 需求详情中可以确认方案、回答问题、停止、继续、开始测试验证、改需求、转交，以及验收和一键试用。
- 步骤旁的 **"查看执行记录 ↗"** 和顶部的 **"打开需求对话 ↗"** 跳回对应的子会话或需求对话；在需求对话或步骤子会话的顶部栏，**"需求：<标题>"** 按钮直达看板里的这个需求。

## 总管（选装）

::: warning 测试中
总管随 laoshi 的安装包提供，是一个独立的 dsh 插件，以后会单独发布。
:::

laoshi 把一个业务需求从对齐带到验收。**总管**安排其他工程上的事，如修缺陷、重构、调研、批量修改：你只和一个助手说要做什么，它拆分任务、安排多个 agent 并行执行、检查和评审，你同意后才合并。

```sh
laoshi install --platform dsh --steward
```

改动涉及几个仓库时，在它们的上级目录里新建对话。总管会按各仓库的分支习惯分别开始，按依赖顺序推送，由你在代码平台上合并。

重启 dsh，新建对话时把预设选为 **"总管"**。左侧导航栏的"总管"页汇总全部任务，也显示 laoshi 的需求，等你确认的可以直接处理。

- 不写 `--steward` 不会安装；装过以后随 laoshi 更新。
- 移除：`laoshi install --platform dsh --no-steward`。任务记录保留在 `<dsh 目录>/steward`。
- dsh 升级到 `0.4` 之前，先更新或移除总管：dsh 遇到版本要求不符的插件时不能启动。

用法和配置见[总管的说明](https://github.com/yiyisf/laoshi/blob/main/packages/dsh-steward/README.md)。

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
| 总管的任务卡住，提示 `sandbox mode "workspace-write" is requested but no sandbox backend is usable` 和 `powershell.exe` | 0.5.0-beta.4 及更早的总管用 PowerShell 运行检查命令。更新 laoshi 并重启 dsh，之后改用 `cmd.exe` |
| 总管的任务卡住，提示 dsh 的沙箱不允许检查命令启动它需要的程序 | dsh 的 Windows 沙箱会拦住多数前端测试框架和 Git Bash。在那个对话的权限里改为“完全权限”再点重试；这样检查命令能写的范围不再受限 |
