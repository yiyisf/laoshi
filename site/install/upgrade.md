# 体检、升级与卸载

## 体检

```sh
laoshi doctor --no-project    # 安装、配置、平台、模型
laoshi doctor                 # 在项目目录中：再检查这个项目
```

全部是 ✓ 或只有 ⚠ 即可继续，✗ 的项按提示处理。在对话里输入 `/laoshi-doctor` 效果相同。

平台（Paseo、dsh）或 agent 升级之后，也运行一次 `laoshi doctor`，确认版本在支持范围内、配置中的模型仍然存在。同机装了多个平台时，用 `LAOSHI_PLATFORM=<平台> laoshi doctor` 检查指定平台。

## 冒烟测试

在一个测试项目中完整跑一遍：新开对话，输入

```text
/laoshi 在 README 末尾加一行版权声明
```

应走快速档，收到进展和完成通知，功能目录中各产物齐全，工作分支上有本地提交。

Paseo 另有冒烟测试（在程序目录中运行）：`npm run smoke -- check` 启动两个角色各一个小 agent，确认能写文件、能执行命令、不停下等权限。

## 升级和回退

一条命令同时升级 laoshi 和全部已装平台的 skill、插件：

```sh
laoshi upgrade                        # 升级到最新正式版
laoshi upgrade beta                   # 升级到最新测试版
laoshi upgrade <版本>                 # 指定版本，也用于回退到旧版本
laoshi upgrade --registry <镜像地址>  # 换 npm 源
```

它依次：

1. 检查本机登记的各代码库是否有**正在运行的流水线**。有的话列出项目、需求、当前步骤和进程并中止，以免替换文件影响运行（等待确认、等待回复的需求不受影响）。确需继续时加 `--allow-running`。
2. 从 npm 装好新版本，再运行新版本的 `laoshi install`，刷新安装记录中的所有平台。配置、项目文件和功能目录不变；插件会被完整覆盖，不需要先卸载旧插件。

## 卸载

```sh
laoshi install --uninstall                 # 卸载默认平台
laoshi install --platform dsh --uninstall  # 多平台并存时，只卸载指定平台
```

删除该平台下由 laoshi 装的 skill，dsh 上还会移除插件和 `cordis.patch.yml` 中的挂载，Paseo 上会移除需求插件。

- 还有其他平台时，共用的配置和 `laoshi` 命令保留。
- 所有平台都卸载后，安装根（`~/.laoshi`，含配置与使用记录）仍保留。确认不再使用后，运行 `npm uninstall -g @yiyi_zhang/laoshi` 并手工删除 `~/.laoshi`。
- 各项目中的配置文件和功能目录保留，它们本身就是文档。
