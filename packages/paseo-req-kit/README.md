# paseo-req-kit 2.0（laoshi 过渡兼容薄分发包）

依据 [compat-migration.md](../../docs/design/compat-migration.md) 与 [ADR 0005](../../docs/adr/0005-skill-names.md)，本包为仍习惯 `paseo-req-kit`、`req` 与 `/req*` skill 名字的团队成员提供平滑过渡：

- **命令转发**：`req`、`req-kit`、`paseo-req-kit`、`start-pipeline` 原样转发到 `@yiyi_zhang/laoshi`。
- **过渡 `/req*` 薄 skill**：执行 `paseo-req-kit install`（或 `req install`）时，在安装 `/laoshi*` 完整 skill 之外，一并安装仅做指令转发的 `/req`、`/req-setup`、`/req-doctor`、`/req-retro`（不复制手册正文；可用 `--no-compat-skills` 跳过；`--uninstall` 时同步清理）。
- **数据迁移与回滚**：从 1.x `~/.req-kit` 迁移到 `~/.laoshi` 请使用 `laoshi migrate`（默认只预览），确认后执行 `laoshi migrate --apply`；如需回到 1.x，运行 `laoshi migrate --rollback`。

> 本包在 `laoshi` 达到 `1.0.0` 对等里程碑后去掉 `"private": true` 随 `@yiyi_zhang/laoshi@^1.0.0` 一起发布。
