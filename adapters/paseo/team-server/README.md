# 团队服务部署工具

团队服务器上每个使用者一个 Paseo daemon（以本人的系统账号运行），使用者的电脑上只用 Paseo 客户端远程连接。部署步骤见 [团队服务部署](../../../docs/guide/团队服务部署.md)，设计见 [ADR 0009](../../../docs/adr/0009-team-server-identity.md)。

| 文件 | 用途 |
| --- | --- |
| `laoshi-team.mjs` | `laoshi team-server add / remove / list / status / proxy / sync / report`（root 运行） |
| `laoshi-paseo@.service` | systemd 模板单元，复制到 `/etc/systemd/system/` |
| `examples/` | `/etc/laoshi-team` 中四个团队配置文件的样例：`team.json`、`team.env`、`paseo.json`、`laoshi.json` |
