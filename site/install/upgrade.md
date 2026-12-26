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

## 自动更新

默认开启：laoshi 每天检查一次新版本，发布满 24 小时后在后台装好，并同时更新全部已装平台的 skill 和插件。更新后，下一次运行 `laoshi` 命令时会提示一次。

```sh
laoshi update            # 查看版本、设置和上次结果
laoshi update check      # 只检查，不安装
laoshi update now        # 不等了，现在更新
laoshi update rollback   # 换回上一个版本
laoshi update notify     # 有新版本时只提醒
laoshi update off        # 关闭
laoshi update on         # 重新开启
```

- **不影响正在做的需求**：新旧版本并存，运行中的流水线继续用原来的版本。
- **出问题会自动换回**：新版本不能启动，或者原来正常的 Paseo 插件不能运行时，换回原来的版本，并且不再自动安装有问题的版本。
- **不会自动降级**，也不会装上你没有选择的插件（安装时写了 `--no-plugin`）。你换回旧版本后，要等更新的版本发布才会再自动更新。

| 平台 | 更新后 |
| --- | --- |
| Paseo | 插件自动重载，不用操作 |
| DeepSeek Harness | 新插件在**下次重启 dsh** 后生效；`laoshi doctor` 会提醒 |
| 命令行 agent | 运行 `laoshi` 命令时顺带检查 |
| 摸高、离线安装包 | 不自动更新：分别更换专家包、下载新的离线安装包 |

有些新版本不会自动安装，例如不支持本机的平台版本、不符合团队或项目的 `requiredVersion`、需要人工升级。原因见 `laoshi update`。间隔和测试版的设置见[配置参考](/reference/config#自动更新)。

::: warning 0.5.0-beta.1 及更早的版本
这些版本没有自动更新，要先手动运行一次 `laoshi upgrade`。
:::

## 手动升级和回退

```sh
laoshi upgrade                        # 升级到最新正式版
laoshi upgrade beta                   # 升级到最新测试版
laoshi upgrade <版本>                 # 指定版本，也用于换回旧版本
laoshi upgrade --registry <镜像地址>  # 换 npm 源
```

新版本从 npm 装到 `~/.laoshi/versions/<版本>/`，再由它刷新所有平台的 skill 和插件。配置、项目文件和功能目录不变，不需要先卸载旧插件。不再使用的版本两周后自动清理。

## 卸载

```sh
laoshi install --uninstall                 # 卸载默认平台
laoshi install --platform dsh --uninstall  # 多平台并存时，只卸载指定平台
```

删除该平台下由 laoshi 装的 skill，dsh 上还会移除插件和 `cordis.patch.yml` 中的挂载，Paseo 上会移除需求插件。

- 还有其他平台时，共用的配置和 `laoshi` 命令保留。
- 所有平台都卸载后，安装根（`~/.laoshi`，含配置与使用记录）仍保留。确认不再使用后，运行 `npm uninstall -g @yiyi_zhang/laoshi` 并手工删除 `~/.laoshi`。
- 各项目中的配置文件和功能目录保留，它们本身就是文档。
