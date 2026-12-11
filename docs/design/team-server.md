# 团队服务部署（Paseo）：服务器上每人一个 daemon

- 状态：提议（待评审）
- 日期：2026-12-02 初稿；2026-12-11 按澄清后的背景改为"每人一个 daemon"
- 关联：[ADR 0009](../adr/0009-team-server-identity.md)、[ADR 0007](../adr/0007-one-install-many-repos.md)、[组织治理（0.4）](governance.md)
- 部署手册：[团队服务部署](../guide/团队服务部署.md)

## 1. 背景与目标

现在 laoshi 和 Paseo daemon 都运行在每个人自己的办公电脑上，有两个问题：

1. **办公电脑夜间自动关机**：运行中的流水线（常常要几个小时）随之中断。
2. **本地环境难以统一**：Node、JDK、Maven、agent 命令行、模型地址和密钥、laoshi 配置分散在每个人的电脑上，版本和设置各不相同，排查困难。

目标：

1. 使用者的电脑上**不运行 Paseo daemon**，只用 Paseo 客户端（桌面版、浏览器或手机，Paseo 自己的客户端都可以）连接服务器上的 daemon。
2. 服务器 24 小时运行，电脑关机不影响运行中的需求。
3. 工具链、模型配置、laoshi 由管理员在服务器上**统一维护一份**。
4. 每个人只能看到和操作自己的对话和需求，并且知道每个需求是谁的。

初稿（2026-12-02）假设需求方不使用 Paseo，只用浏览器访问 laoshi 看板，由看板代为在共用 daemon 上创建对话，并用 Kerberos 识别使用者。澄清后的背景是**使用者直接用 Paseo 客户端**，初稿的身份方案不再成立（见 §3）。

## 2. Paseo 提供什么（0.18，2026-12-11 核对文档与源码）

| 能力 | 结论 |
| --- | --- |
| 桌面版不运行本地 daemon | ✅ 设置中的"Manage built-in daemon"开关（`desktop-settings.json` 的 `daemon.manageBuiltInDaemon`）。关闭后只连接远程主机 |
| 客户端连接远程 daemon | ✅ Direct connection（主机、端口、Use SSL、daemon 密码）；SSH 隧道（桌面版和命令行，基于密钥）；relay（端到端加密，主要给手机）；daemon 自带的网页版（`features.webUi.enabled`） |
| 一个 daemon 区分多个用户 | ❌ 只有一个共享密码，没有用户和按凭据的权限；agent 记录中没有"由谁创建"；插件 RPC 的处理函数拿不到调用方（`PluginHandlerContext` 只有 `paseo`）；`agent.create.before` 钩子能改环境和元数据，但同样不知道调用方 |
| 共用 daemon 时的可见性 | 连接进来的人能看到并操作全部对话 |

## 3. 方案选择

| | 每人一个 daemon（采用） | 所有人共用一个 daemon |
| --- | --- | --- |
| 身份 | 系统账号，天然可靠；laoshi 已有的 `userOf()` 直接读到 | 只能在 laoshi 插件里自报，不是安全边界；必须从插件的"新建需求"发起对话才带得上身份 |
| 隔离 | 对话、文件、凭据按系统账号隔离 | 所有人看得到并能操作所有对话 |
| 凭据 | 每人自己的 daemon 密码，可单独重置、停用；git 以本人身份提交 | 一个共享密码，无法单独吊销；只能用机器人 git 账号 |
| 资源 | 每人空闲约 0.5 GB 内存（含 laoshi 插件） | 最省 |
| 运维 | 开通一个人跑一条命令；模板统一下发 | 最简单 |
| laoshi 改动 | 引擎不改，新增部署工具 | 插件身份、新建需求入口、按人过滤，改动大且边界不可靠 |

使用者在 2026-12-11 选择了**每人一个 daemon**。

## 4. 部署拓扑

```text
Paseo 客户端（桌面版 / 浏览器 / 手机），不运行本地 daemon
        │  HTTPS + WebSocket，每人自己的地址和 daemon 密码
        ▼
反向代理（nginx / Caddy，终止 TLS；未知主机名返回 404）
        │  zhangsan.paseo.corp → 127.0.0.1:17000，lisi.paseo.corp → 127.0.0.1:17001 …
        ▼
内网服务器（Linux，systemd）
  ├─ laoshi-paseo@<账号>：以本人账号运行 `paseo daemon run`，只监听 127.0.0.1:<端口>
  │     环境 = /etc/laoshi-team/team.env（团队共用）+ /etc/laoshi-team/users/<账号>.env（LAOSHI_USER 与连接密码）
  │     ~/.paseo/config.json = 团队模板 paseo.json + 本人的端口、主机名、密码散列
  │     ~/.laoshi/config.json = 团队模板 laoshi.json + 连接本人 daemon 的地址
  │     laoshi 需求插件装在本人的 daemon 里
  ├─ /opt/laoshi-team：共用的 Node、Paseo、laoshi、agent 命令行、JDK、Maven（只读）
  └─ /etc/laoshi-team：团队配置、名单 users.json、反向代理配置
```

要点：

- **身份就是系统账号**。`users/<账号>.env` 中的 `LAOSHI_USER` 随 daemon 传给每个 agent 和流水线，`userOf()` 按 ADR 0007 的顺序读到它；运行记录、审计记录、`startedBy` 自动带上使用者。引擎不用改。
- **统一配置**来自 `/etc/laoshi-team` 的四个模板，`laoshi team-server sync` 把修改应用到每个人（`paseo daemon reload` 不打断运行中的 agent）。
- **地址**：默认每人一个主机名（泛域名 DNS + 内部 CA 的泛域名证书）；也可以每人一个端口、共用主机名。Paseo 网页版不能挂在路径前缀下（资源是绝对路径，初稿实测）。
- **管理员的汇总视图**：`laoshi team-server report` 以每个人的身份执行已有的 `laoshi stats --export` 和 `laoshi governance --export`，再用 `--merge --report` 合并。浏览器看板的跨人汇总推后。

## 5. laoshi 的改动

| 改动 | 位置 |
| --- | --- |
| `laoshi team-server add / remove / list / status / proxy / sync / report` | `adapters/paseo/team-server/laoshi-team.mjs` |
| systemd 模板单元 | `adapters/paseo/team-server/laoshi-paseo@.service` |
| 团队配置样例：`team.json`、`team.env`、`paseo.json`、`laoshi.json` | `adapters/paseo/team-server/examples/` |
| 部署手册 | `docs/guide/团队服务部署.md` |
| 测试（假的执行器，覆盖开通、重复开通、重置密码、端口与主机名、代理配置、同步、汇总） | `adapters/paseo/test/team-server.test.ts` |

引擎、插件、看板不改。初稿 §9 的"使用者识别中间件、按人过滤、从看板新建需求"不再需要：每个人的 laoshi 只能看到自己主目录里的需求。

## 6. 实测（2026-12-11，Paseo 0.18.2）

本机没有 root，用两个独立的 `PASEO_HOME`、端口和密码模拟两个人（alice、bob），Caddy 做反向代理：

| # | 验证 | 结论 |
| --- | --- | --- |
| 1 | 经代理，每人只能用自己的密码连接自己的 daemon | ✅ 自己的密码连上；对方的密码 `AUTH_FAILED`；不带密码 `AUTH_REQUIRED` |
| 2 | 对话隔离 | ✅ alice 建的对话只出现在 alice 的 daemon 中 |
| 3 | 每人一个主机名访问网页版 | ✅ 经代理按主机名返回各自 daemon 的网页版（200） |
| 4 | daemon 的环境变量传到 agent | ✅ agent 的 shell 读到 `LAOSHI_USER=alice` 和团队共用的变量 |
| 5 | laoshi 插件装进各自的 daemon | ✅ 只出现在本人的 daemon 中，状态 running |
| 6 | `laoshi team-server add` 端到端（真实 Paseo，systemctl/runuser/getent 用本地等价物代替） | ✅ 生成的 `config.json` 被 Paseo 接受；`users/<账号>.env` 中的密码能登录、对方的被拒绝；`laoshi install` 把插件装进本人的 daemon；`laoshi doctor` 识别使用者为 alice 并连上她的 daemon |
| 7 | 资源 | 空闲 daemon 约 210 MB，加 laoshi 插件约 470 MB；关闭听写后 `~/.paseo` 约 2 MB |

实测中发现并已写进工具和手册的问题：

- **继承的 `PASEO_PASSWORD` 让本人的密码失效**：前台 `daemon run` 让 `PASEO_*` 环境变量覆盖 `config.json`。systemd 以干净的环境启动，环境文件中不写 `PASEO_*`；laoshi 连接 daemon 的密码用 `LAOSHI_DAEMON_PASSWORD`。
- **daemon 环境中缺出网代理时，agent 连不上模型服务**（"Can't reach the API server"）：代理和模型地址放在 `team.env`。
- **语音听写默认开启，每个 daemon 启动时下载约 630 MB 的本地模型**（默认模型只支持英语）：模板默认关闭。
- **`/api/health` 先于 WebSocket 就绪**，启动后十几秒内连接返回 503：开通时以能列出 agent 作为就绪的判断。
- **反向代理没有兜底时，未知主机名得到空白 200**：生成的配置对未知主机名返回 404。
- `paseo daemon set-password` 只能在交互式终端中运行，`daemon config set` 也不允许改密码：工具用 Paseo 自带的 `bcryptjs` 计算散列，直接写入 `daemon.auth.password`（Paseo 启动时校验格式）。
- 系统单元里的 `%h` 是 `/root`，不是 `User=` 的主目录：环境文件放在 `/etc/laoshi-team/users/`，`ExecStart` 经 `sh` 使用 systemd 为 `User=` 设置的 `$HOME`。

## 7. 未验证（放到 S3 走查）

- 真实服务器上的 `useradd`/sssd 账号、`runuser`、systemd 单元、nginx 生成的配置（本机没有 root；单元和 nginx 配置只做了静态检查）。
- 桌面版（Windows、Mac）经 HTTPS 的 Direct connection，以及预先下发 `desktop-settings.json` 关闭本地 daemon（文件路径以实际为准）。
- 手机经公司 Wi-Fi/VPN 的 Direct connection；relay 在内网的可用性（需要服务器能连到 relay 服务，或自建）。
- 多人同时运行流水线时的资源占用和模型额度。

## 8. 实施阶段

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| S0 探针 | Paseo 0.18 能力核对；每人一个 daemon 的隔离、密码、环境、插件 | ✅ 2026-12-11 |
| S1 部署工具 | `laoshi team-server`、systemd 单元、模板、手册、测试 | ✅ 本 PR |
| S2 试点服务器 | 在真实服务器上开通 2～3 人：§7 中的服务端各项 | 待做 |
| S3 客户端走查 | Windows、Mac 桌面版，浏览器，手机；夜间关机后第二天继续；IM 通知 | 待做 |
| S4 汇总视图（可选） | 浏览器看板的跨人汇总（只给管理员） | 视需要 |

## 9. 风险

| 风险 | 应对 |
| --- | --- |
| 人数增加后内存不够 | 每人空闲约 0.5 GB；`archiveStepAgents` 及时关闭完成的步骤 agent；Paseo 一小时释放空闲 agent；按人限制 `maxConcurrentPipelines` |
| 团队密钥出现在每个人的 agent 环境中 | 只放团队共用的密钥；个人凭据由本人在自己的账号下配置 |
| daemon 密码泄露等于这个人的账号被使用 | 当面或经安全渠道交付；`add --reset-password` 立即更换 |
| 升级 Paseo 需要重启所有 daemon，会打断运行中的 agent | `sync` 默认只重新加载；`sync --restart` 安排在没人用的时候 |
| 服务器故障影响所有人 | 主目录和 `/etc/laoshi-team` 纳入备份；daemon 由 systemd 自动重启 |
