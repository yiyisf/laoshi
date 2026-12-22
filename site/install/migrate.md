# 从 paseo-req-kit 迁移

laoshi 由 paseo-req-kit 演进而来。两者可以装在同一台机器上，也可以把 paseo-req-kit 的数据迁移过来。

## 共存

- 安装根不同（`~/.laoshi` 和 `~/.req-kit`），命令不同（`laoshi` 和 `req`）。laoshi 也提供 `req` 别名，npm 全局安装时后装的那个生效。
- 只有 `~/.req-kit` 时，laoshi 会读取它；项目里的 `.requirement-pipeline.json` 也继续被读取，新项目用 `.laoshi.json`。
- 同名 skill 不互相覆盖。
- Paseo 插件（id `req-kit` 和 `laoshi`）可以同时存在，迁移后用 `req plugin remove` 移除旧的。

## 迁移

`laoshi migrate` 把本机 `~/.req-kit` 的配置、使用记录、需求索引、本机提示词和通知模块搬到 `~/.laoshi`，并把进行中需求的旧格式状态文件改为新格式（原文件保留为 `state.json.bak-v1`）。

```sh
laoshi migrate                     # 预览：列出会做什么，不改任何东西
laoshi migrate --apply             # 执行；有流水线正在运行时会拒绝
laoshi install --platform paseo    # 迁移后安装 /laoshi* skill
```

回滚：

```sh
laoshi migrate --rollback          # 恢复状态文件、删除迁移写入的文件，接着用 paseo-req-kit
```

::: info 迁移不会动的
- 旧目录 `~/.req-kit` 不改、不删，回滚后 paseo-req-kit 照常可用。
- 项目里的 `.requirement-pipeline.json` 不改名（laoshi 照常读取），要改名请在仓库里改名后提交。
:::

其他变化：

- 配置里的 daemon 地址移到 `platform.paseo`，旧的 profile、服务字段改为新名字。
- 设置过 `REQ_KIT_HOME` 的，迁移后改为设置 `LAOSHI_HOME`。
- 从 paseo-req-kit 迁来的、或索引缺失的需求，在项目目录运行一次 `laoshi index --rebuild` 补登到需求看板。
