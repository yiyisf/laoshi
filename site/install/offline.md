# 离线安装

适用于**连 npm 镜像也没有**的 Windows 机器。机器能访问 npm 源或公司的 npm 镜像时，不需要本页，按[安装](/install/)一条命令安装即可。

- **安装包**：`laoshi-<版本>-<提交>-win32-x64.zip`，附在每个版本的 GitHub Release 上，已带好 Windows 上运行需要的依赖，不需要 npm 源和外网。
- **环境**：Windows，推荐 Node 24（最低 22.19）。所有命令都在 **cmd** 中执行（Git Bash 也可以），整个过程不会启动 PowerShell，也不需要管理员权限。
- **安全**：口令、令牌只放在本机的环境变量里，不要写进任何配置文件，也不要贴进对话。

下文以 DeepSeek Harness（dsh）为例；装到 Paseo 时把 `--platform dsh` 换成 `--platform paseo`，并去掉 dsh 专用的选项。

## 1. 准备

| 项 | 要求 | 检查方法（cmd） |
| --- | --- | --- |
| Node.js | 推荐 Node 24（最低 22.19） | `node -v` |
| Git for Windows | 已安装，`git` 在 PATH 中 | `git --version` |
| dsh | 已安装，能用模型正常对话；知道自己用的是哪个 profile（下文以 `web` 为例） | 打开 dsh 的网页界面，随便问一句 |
| 执行命令的插件 | dsh 默认用 PowerShell 执行命令；PowerShell 被禁止时，团队的 bash 插件要在同一个 profile 中启用 | 在 dsh 对话里让它执行 `git --version` |

目录约定（可以换成别的位置，**路径中最好不要有空格和中文**）：

| 目录 | 示例 | 用途 |
| --- | --- | --- |
| laoshi 程序 | `D:\laoshi\kit` | 解压的安装包 |
| 安装根（`LAOSHI_HOME`） | 默认 `%USERPROFILE%\.laoshi` | 安装级配置、使用记录、为需求新建的工作区 |
| dsh 目录（`DSH_HOME`） | 默认 `%USERPROFILE%\.dsh` | dsh 的 profile、插件、skill |

安装根建议用默认位置。要换时用 `setx LAOSHI_HOME "<目录>"` 设置，之后新开的 cmd 窗口和 dsh 都要能读到它（设置后重启 dsh）。

## 2. 解压

```bat
mkdir D:\laoshi
cd /d D:\laoshi
tar -xf laoshi-<版本>-<提交>-win32-x64.zip
ren laoshi-<版本>-<提交>-win32-x64 kit
type kit\BUILD.txt
```

`BUILD.txt` 中写着版本和提交号，反馈问题时请一并提供。

## 3. 安装

先**关闭 dsh**，然后：

```bat
cd /d D:\laoshi\kit
node bin\req.mjs install --platform dsh --profile web
```

选项和联网安装相同（见[安装与升级](/install/#安装选项)），常用的有：

- `--home <目录>`：安装根；`--dsh-home <目录>`：dsh 目录；`--profile <名称>`：dsh 的 profile，默认 `web`。
- `--approvals ask|allow`：步骤 agent 的审批请求交给人（`ask`，默认，建议先用它）还是直接批准。
- `--dsh-bin <dsh 的 bin.js>`：`dsh` 命令不在 PATH 中时写。
- `--dry-run`：只显示要做的事，不写文件。

安装会写好安装级配置、安装并挂载 laoshi 的 dsh 插件、把 `/laoshi`、`/laoshi-setup`、`/laoshi-doctor`、`/laoshi-retro` 等 skill 写进 dsh 的 skill 目录，并在 `%USERPROFILE%\.laoshi\bin` 中放好 `laoshi.cmd`。每一步显示 ✓ / ⚠ / ✗。

## 4. 启动 dsh，体检

用同一个 profile 启动 dsh，新开一个 cmd 窗口：

```bat
%USERPROFILE%\.laoshi\bin\laoshi doctor --no-project
```

（也可以把 `%USERPROFILE%\.laoshi\bin` 加进 PATH，之后直接用 `laoshi`。）全部是 ✓ 或只有 ⚠ 即可。接下来在项目的对话中运行 `/laoshi-setup` 接入项目，再用 `/laoshi` 提第一个需求（见[使用者指南](/guide/request)）。

文档：`laoshi docs` 在本机打开和这个版本一致的文档站点，不需要外网。

## 5. 升级和卸载

- **升级**：下载新版本的安装包，解压到新目录（或替换 `kit`），再运行一次第 3 步的安装命令。配置和使用记录保留。
- **卸载**：关闭 dsh，执行 `node D:\laoshi\kit\bin\req.mjs install --platform dsh --uninstall`：删除 laoshi 装的 skill（只删带 `.laoshi-install.json` 标记的目录）、dsh 中的插件及其挂载。然后删除程序目录；安装根不再需要时也可以删除。

## 6. 常见问题

| 现象 | 处理 |
| --- | --- |
| 体检：没有找到 laoshi 的 dsh 插件（token 不存在） | dsh 没有启动，或启动时用的不是安装时的 profile；确认 `cordis.patch.yml` 末尾有 `laoshi-dsh-plugin` 一段，然后重启 dsh |
| 体检：连不上 laoshi 的 dsh 插件 | dsh 刚启动还没加载完，等几秒再试；仍不行时看 `<dsh 目录>\laoshi\plugin.log` 和 dsh 自己的日志 |
| `cordis.patch.yml` 中原来写着 `[]` | 安装会把它换成列表写法；手工编辑时不要同时保留 `[]` 和 `- insert:` |
| `/laoshi` 找不到 | skill 写到了别的 dsh 目录：确认 `<dsh 目录>\skills\laoshi\SKILL.md` 存在；dsh 的 `DSH_HOME` 和安装时的 `--dsh-home` 要一致 |
| 改了 `LAOSHI_HOME` 后找不到配置 | 用 `setx` 设置，新开 cmd 窗口，并重启 dsh |
| 步骤 agent 执行命令失败，提示 PowerShell 不可用 | 确认团队的 bash 插件已在这个 profile 中启用 |
| 流水线启动后很快中断 | 看对话中的中断原因，以及需求目录下的 `.pipeline\pipeline.log`；修好后说"继续开发" |

仍解决不了时，运行 `laoshi diagnose <需求> --out .\diagnose-output` 打包现场信息（日志和配置会自动脱敏），连同 `BUILD.txt` 和体检输出一起发给维护者。
