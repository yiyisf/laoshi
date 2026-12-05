# 团队服务部署（Paseo）：按使用者标记与查看

- 状态：提议（待评审）
- 日期：2026-12-02
- 关联：[ADR 0009](../adr/0009-team-server-identity.md)、[ADR 0007](../adr/0007-one-install-many-repos.md)、[组织治理（0.4）](governance.md)、[架构](architecture.md)
- 验证：§11 的待验证项已在独立的 Paseo 0.18.2 daemon 上实测（2026-12-02），结论见 §11、§12

## 1. 背景与目标

现在 laoshi 装在每个人自己的电脑上：需求方要装 Node、配 agent 平台和模型，看板只绑定 `127.0.0.1`，"使用者"是本机自报的名字（`identity.ts` 的 `userOf()`）。对测试、产品、项目经理来说门槛太高。

第一版团队服务的目标：

1. 团队在一台内网服务器上部署一份 laoshi + Paseo，需求方**不装任何东西**，用浏览器使用。
2. 每个需求都标记"是谁的"；使用者身份**自动识别**，不需要登录。
3. 看板默认只显示自己的需求；管理员可以看全部、按人筛选、指派。

Paseo 本身没有多用户：daemon 只有一个共享密码，agent 以启动 daemon 的用户身份运行（Paseo 文档 `/docs/security`）。所以**身份和权限由 laoshi 在 Web 层负责，Paseo 用服务账号运行**，不需要平台支持多用户（见 ADR 0009）。

## 2. 范围

第一版做：

- 公司 AD 域的 Kerberos 集成认证识别使用者（Windows、Mac 都支持，见 §4）；
- 需求的创建人、负责人标记，按人过滤，管理员视图；
- 从看板新建需求：由 laoshi 通过 Paseo SDK 创建对齐对话，并把使用者带进对话；
- 部署文档、systemd 配置、`doctor` 检查。

第一版不做（留到后续版本）：

- **Paseo 界面内的隔离**：能进 Paseo Web UI 的人看得到所有对话。需求方的主入口是 laoshi 看板，Paseo Web UI 只用于对齐对话；
- **Paseo 插件的按人过滤**：服务端部署时插件拿不到当前操作者，第一版插件作为开发和管理人员的全量视图；
- **需求之间的执行隔离**（每个需求一个容器）：第一版所有 agent 以服务账号运行，不带任何个人凭据；
- IM 入口、把对齐对话搬出平台。

## 3. 部署拓扑

```text
使用者浏览器（Windows / Mac，已加入 AD 域）
        │  HTTPS + Kerberos（SPNEGO，无感）
        ▼
反向代理（Apache httpd + mod_auth_gssapi，或 Windows Server 上的 IIS）
  ├─ laoshi.corp.example.com → laoshi serve（127.0.0.1:7300）   代理写入 X-Remote-User
  └─ paseo.corp.example.com  → Paseo daemon 与 Web UI（127.0.0.1:6767）
                                只允许域用户访问；代理注入 daemon 密码，使用者不需要知道它
        │
内网服务器（Linux，服务账号 laoshi）
  ├─ Paseo daemon（systemd，只监听 127.0.0.1，开启密码）
  │    └─ 服务账号下登录的 agent（Claude Code / Codex 等）
  ├─ laoshi serve（systemd，只监听 127.0.0.1）
  ├─ 代码仓库 /srv/laoshi/repos/<仓库>（机器人 git 账号，只能推 feature/* 分支）
  └─ 安装根 LAOSHI_HOME=/srv/laoshi/home
```

要点：

- laoshi 和 Paseo 都**只监听本机地址**，所有外部访问都经过代理，代理负责认证，laoshi 只信任代理给的用户名。
- **Paseo 用单独的主机名，不能挂在路径前缀下**：Web UI 的资源路径是绝对路径（`/_expo/...`、`/manifest.json`），放在 `/paseo/` 下会加载失败（实测）。daemon 用 `PASEO_HOSTNAMES=paseo.corp.example.com` 允许这个主机名；不在名单里的 Host 返回 403。
- **daemon 密码由代理注入**：代理在认证通过后加上 `Authorization: Bearer <密码>`，并删掉客户端自带的 `Authorization` 和 `paseo.bearer.*` 子协议。实测不带密码的客户端经代理可以连接、直连被拒绝；浏览器版 Web UI 只在 daemon 拒绝时才提示输入密码，所以使用者看不到密码框。daemon 还会拒绝跨站的 `Origin`（实测 403）。
- 提交、推送、建合并请求用**机器人 git 账号**，提交说明和合并请求里写明需求方；agent 环境里没有任何个人凭据。
- 机器规格参考：并发 3～4 个流水线（`maxConcurrentPipelines`），8 核 32 GB 起步，磁盘按"仓库数 × 每仓库 worktree 数"估算。

## 4. 使用者识别：AD 域 Kerberos

浏览器无法读取客户端的系统用户名；在已加入 AD 域的环境里，等价且可靠的做法是 **Kerberos 集成认证（SPNEGO / Negotiate）**：浏览器用登录 Windows 或 Mac 时拿到的 Kerberos 票据自动认证，不弹框、不输密码，代理拿到域账号（如 `zhangsan@CORP.EXAMPLE.COM`）。

### 4.1 服务端（需要域管理员配合一次）

1. 为服务地址注册服务主体：`HTTP/laoshi.corp.example.com@CORP.EXAMPLE.COM`，导出 keytab 给代理使用。
2. 代理配置（Apache + `mod_auth_gssapi` 示例，RHEL/Ubuntu 均有软件包）：

   ```apache
   <Location />
     AuthType GSSAPI
     AuthName "laoshi"
     GssapiCredStore keytab:/etc/httpd/laoshi.keytab
     GssapiNegotiateOnce On
     Require valid-user
     # 先删掉客户端自带的同名头，防止伪造
     RequestHeader unset X-Remote-User early
     RequestHeader set X-Remote-User "expr=%{REMOTE_USER}"
   </Location>
   ProxyPass        /       http://127.0.0.1:7300/
   ```

   Paseo 用另一个虚拟主机（`paseo.corp.example.com`），认证部分相同，另外注入密码：

   ```apache
   <Location />
     # （与上面相同的 GSSAPI 认证配置）
     RequestHeader unset Authorization early
     RequestHeader set Authorization "Bearer ${PASEO_DAEMON_PASSWORD}"
   </Location>
   ProxyPreserveHost On
   ProxyPass / http://127.0.0.1:6767/ upgrade=websocket
   ```

   daemon 启动时设置 `PASEO_HOSTNAMES=paseo.corp.example.com`。客户端可能在 WebSocket 子协议里带 `paseo.bearer.*`（只有输过密码的浏览器才会带），代理不需要特别处理：注入的请求头已经能通过认证。

   只用 Kerberos，不开 NTLM 和用户名密码回退：Mac 不支持 NTLM 集成认证，回退到密码框会让体验变差。
3. Windows Server 上也可以用 IIS（Windows 身份验证 + ARR 反向代理），效果相同。

### 4.2 客户端

| 客户端 | 浏览器 | 需要的配置（统一由 IT 下发） |
| --- | --- | --- |
| Windows（已加域） | Edge、Chrome | 把 `laoshi.corp.example.com` 加入"本地 Intranet"区域（组策略），或下发 `AuthServerAllowlist` 策略 |
| Windows（已加域） | Firefox | `network.negotiate-auth.trusted-uris` 加入服务地址（企业策略） |
| Mac（已绑定 AD，或使用 Kerberos SSO 扩展 / Platform SSO 拿到票据） | Safari | 通常不需要配置 |
| Mac | Chrome、Edge | 通过 MDM 描述文件下发 `AuthServerAllowlist` |

拿不到票据（没加域、票据过期、地址没加白名单）时代理返回 401。laoshi 提供一个说明页（代理的 `ErrorDocument 401`），告诉使用者联系 IT 或检查哪一项。

### 4.3 用户名规范化与显示

- `zhangsan@CORP.EXAMPLE.COM`、`CORP\zhangsan` 都规范成小写的 `zhangsan`，作为使用者的唯一标识（`identity.stripRealm`，默认开）。
- 显示名沿用已有的 `people` 配置（账号 → 姓名）；第二版再考虑从 AD（LDAP）读取。

### 4.4 laoshi 侧的信任规则

- `identity.mode: "header"`：只接受来自 `identity.trustedProxies`（默认只有 `127.0.0.1`）的请求里的 `X-Remote-User`；其他来源的请求一律拒绝。
- `identity.mode: "ask"`（没有域环境时的备选，默认关闭）：首次访问时填写名字并保存在 cookie 里。这只是方便筛选，不是安全边界，管理员需要额外输入管理密码。
- 本机安装（非服务模式）不受影响，仍按 `userOf()` 原来的顺序识别。

## 5. 需求上的使用者标记

| 字段 | 位置 | 何时写入 |
| --- | --- | --- |
| `createdBy` | `.pipeline/tracked.json`、安装根索引 `index/<key>.json`（`IndexEntry`） | 登记需求时（`--track`），取 `userOf()` |
| `owner` | `.pipeline/owner.json`（已有，X5 转交） | 转交、认领、管理员指派时 |
| `requester` | `source.json`（已有，卡片提出人） | 从卡片开始的需求 |
| `startedBy` | `.pipeline/state.json`（已有） | 启动流水线时；`ListItem.startedBy` 已经对外提供 |
| `user`、`actor` | 使用记录、事件记录、审计记录 `audit/events.jsonl`（0.4 G1，已有） | 每次运行、每个操作；服务模式下取识别出的使用者 |

- **"我的需求"**：`createdBy`、`startedBy`、当前负责人（`owner`，没有转交时就是 `createdBy`）、`requester` 之一是我。实测登记需求后 `ListItem.startedBy` 为 `null`、索引里也没有使用者，所以要在登记时补上 `createdBy`。
- **未认领**：`createdBy` 为空，或者等于服务账号（`server.serviceUser`）。通常是有人绕过看板、直接在 Paseo 里开了对话。
- 看板上的操作（回复、确认方案、验收、改需求、转交）一律记录识别出的使用者。现在验收人默认写成"需求方"（`board.ts` 的 `/api/acceptance`），改成使用者账号。
- 对外契约按 ADR 0004 只加字段，不改已有字段，仍为 `schema: 1`。

## 6. 访问规则（在服务端执行）

| 操作 | 普通使用者 | 管理员 |
| --- | --- | --- |
| 需求列表 `/api/list` | 只返回自己的 | 全部；可按使用者筛选；有"未认领"分组 |
| 详情、文件、历史、审查页、验收 | 只能看自己的，其他返回 403 | 全部 |
| 回复、确认、改需求、试用、提交验收 | 只能对自己的 | 全部（记录为管理员代操作） |
| 认领 | 只能认领"未认领"的 | 可以指派给任何人 |
| 转交 | 自己的需求可以转交给别人 | 全部 |
| 统计 `/api/stats` | 只看自己的 | 全部，可按人汇总 |
| 合规与安全 `/api/governance`（0.4 G3） | 只看自己的需求和事件 | 全部，可按人、代码库筛选 |
| 配置查看 `/api/config` | 不可见 | 可见 |
| `/api/session-requirement`（按对话查需求） | 只返回自己的需求 | 全部 |

- 管理员：`server.admins` 中的账号（规范化之后的域账号）。第二版可以改为 AD 组（代理通过 `mod_authnz_ldap` 写入组信息头）。
- 过滤放在 `board.ts` 的统一入口：先识别使用者，再按 `(repo, featureDir)` 查需求的归属，最后再进入各个接口的处理函数。不能只在前端隐藏。
- 现有的 CSRF 令牌继续保留；cookie 设为 `SameSite=Strict`。

## 7. 从看板新建需求

1. 使用者在看板点"新建需求"，选择仓库（`server.repos` 中登记的），写一句话描述。
2. `laoshi serve` 通过 Paseo SDK 创建对齐对话：

   ```ts
   client.agents.create({
     config: { provider: chatAgent.provider, modeId: chatAgent.modeId },
     cwd: repo.path,
     title: `需求对齐 · ${displayName}`,
     env: { LAOSHI_USER: user },              // 对话里所有 laoshi 命令都会读到
     labels: { "laoshi.user": user, "laoshi.kind": "chat" },
     prompt: `/laoshi ${oneLiner}`,
   });
   ```

3. 看板跳转到 Paseo Web UI 中的这个对话：`https://paseo.corp.example.com/h/<serverId>/agent/<agentId>`（实测这个路由能打开）。`serverId` 从 daemon 的服务器信息消息里读取（`getLastServerInfoMessage().serverId`，与现在读 daemon 版本是同一个通道），也可以在服务启动时读 `<PASEO_HOME>/server-id`。
4. 对话里执行"登记需求"（`--track`）时，`userOf()` 读到 `LAOSHI_USER`，写入 `createdBy`；之后启动流水线，引擎进程也继承这个环境变量，使用记录自动标记为这个使用者。**引擎几乎不用改。**
5. 之后的进度、回答问题、验收都在看板上进行。

绕过看板、直接在 Paseo 中开的对话，`LAOSHI_USER` 为空，`userOf()` 退回到服务账号，需求落入"未认领"，使用者可以在看板上认领。

## 8. 配置

只放在安装级配置中，代码库配置里的 `server` 一节会被忽略：

```json
{
  "server": {
    "host": "127.0.0.1",
    "port": 7300,
    "identity": {
      "mode": "header",
      "header": "x-remote-user",
      "trustedProxies": ["127.0.0.1"],
      "stripRealm": true
    },
    "admins": ["zhangsan", "lisi"],
    "adminPasswordEnv": "LAOSHI_ADMIN_PASSWORD",
    "serviceUser": "laoshi",
    "paseoWebUrl": "https://paseo.corp.example.com/",
    "chatAgent": { "provider": "claude/CHANGE-ME", "modeId": "default" },
    "repos": [{ "name": "shop-web", "path": "/srv/laoshi/repos/shop-web" }]
  }
}
```

`adminPasswordEnv` 只在 `mode: "ask"` 时使用。`doctor` 增加以下检查：

- `host` 不是本机地址时给出警告（应该放在代理后面）；
- `mode: "header"` 时 `trustedProxies` 不能为空；
- `admins` 不能为空；
- `repos` 中的路径存在且是 git 仓库；
- Paseo daemon 能连上，并且设置了密码。

## 9. 代码改动清单

| 文件 | 改动 |
| --- | --- |
| `engine/src/identity.ts` | 新增 `normalizeUser()`；服务模式下的使用者由请求上下文传入，不读进程环境 |
| `engine/src/records.ts` | `IndexEntry.createdBy`；`trackRequirement` 写入 `createdBy` |
| `engine/src/launch.ts` | `--track` 时把 `userOf()` 传给 `trackRequirement` |
| `engine/src/api.ts` | `ListItem.createdBy`；新增 `isMine(item, user)`、`claim`、`assign` |
| `engine/src/board.ts` | 可配置监听地址；使用者识别中间件；按 §6 过滤和返回 403；管理员视图；操作记录写使用者 |
| `engine/src/handover.ts` | 复用来实现认领和指派（历史里记录 `by`） |
| `engine/src/audit.ts`、`governance.ts` | 服务模式下看板触发的操作把识别出的使用者写进 `actor` 和 `user`；`/api/governance` 按 §6 过滤 |
| `engine/src/config.ts` | `server` 配置的类型、默认值和校验 |
| 新增 `engine/src/serve.ts` | `laoshi serve`：常驻进程、新建需求（调用 Paseo SDK）、认领 |
| `ui/web/board.ts` | "我的 / 全部 / 未认领"切换（只有管理员看得到"全部"）、新建需求、认领按钮 |
| `adapters/paseo/doctor.ts` | §8 中的检查 |
| `docs/guide/` | 新增《团队服务部署》：服务端部署、域管理员步骤、客户端策略、排错 |

## 10. 实施阶段（按一个人估算，约 5～6 周）

| 阶段 | 内容 | 用时 |
| --- | --- | --- |
| S0 探针 | §11 中的待验证项 | ✅ 已完成（2026-12-02），只剩 Mac Kerberos 和真实浏览器渲染放到 S5 |
| S1 身份 | `laoshi serve`；`header` 和 `ask` 两种识别方式；`createdBy`；操作记录写使用者 | 1 周 |
| S2 权限 | 服务端过滤和 403；管理员视图；认领和指派；场景测试（模拟代理头） | 1 周 |
| S3 新建需求 | 通过 SDK 创建对话（`env`、`labels`）；跳转到 Paseo Web UI | 1 周 |
| S4 部署 | 代理配置样例（Apache、IIS）、systemd 配置、仓库登记、`doctor` 检查、部署文档 | 1 周 |
| S5 走查 | Windows 和 Mac 各一台客户端；两个人同时提需求并运行（顺带完成 U10）；核对按人统计 | 0.5～1 周 |

## 11. 待验证项与实测结论

2026-12-02 在本机另起一个 Paseo 0.18.2 daemon（独立的 `PASEO_HOME` 和端口，不影响已有的 daemon），配合一个模拟 Apache 的小代理实测：

| # | 待验证 | 结论 |
| --- | --- | --- |
| 1 | `agents.create` 的 `env` 能传到 agent 执行的 shell 中 | ✅ agent 的 shell 读到了 `LAOSHI_USER`；`labels` 也保存了，可以用 `paseo ls --label laoshi.user=<账号>` 筛选 |
| 2 | Paseo Web UI 经过 `/paseo/` 前缀反向代理 | ❌ 资源路径是绝对路径，前缀方式不可行；**改用单独的主机名**，daemon 设置 `PASEO_HOSTNAMES`（实测经代理用外部主机名访问 Web UI 返回 200，WebSocket 连接成功；直连时伪造的 Host 返回 403） |
| 2 | 打开某个特定对话的链接 | ✅ `/h/<serverId>/agent/<agentId>` |
| 3 | 代理注入 daemon 密码，使用者不需要知道 | ✅ 不带密码的客户端经代理可以连接，直连被拒绝；浏览器的 WebSocket 握手（同站 Origin）经代理成功，跨站 Origin 返回 403。真实浏览器里渲染 Web UI 没有测（本机的无头 Chromium 缺少系统库），放到 S5 走查 |
| 4 | 把 `/laoshi` 作为初始提示词能触发 skill | ✅ 用项目级的探针 skill 实测：`/laoshi-probe 给登录页加验证码` 触发了 skill，参数和 `LAOSHI_USER` 都读到了 |
| 5 | SDK 0.18.2 与 0.18 daemon 的完整功能 | ✅ 见 §12 |
| 6 | Mac 上 Safari 和 Chrome 的 Kerberos 实际表现 | ⏳ 需要公司 AD 环境，放到 S5 走查 |

## 12. Paseo SDK 与 daemon 版本

- `@getpaseo/client` 从 `0.11.x` 升级到 `0.18.2`；插件的类型依赖（`client`、`plugin`、`protocol`）同步升级。laoshi 用到的内部 `DaemonClient` 方法在 0.18 中移到了 `daemon-client-core`，仍然重新导出；SDK 内含兼容旧 daemon 的逻辑。
- 实测（Paseo 0.18.2 daemon）：`npm run smoke -- check` 通过（两个角色的 agent 都能写文件、执行命令）；`laoshi doctor` 通过；laoshi 插件安装后为 `running`，`req.version`、`req.list`、`req.models` 三个 RPC 返回正常，登记的需求能在插件里列出。
- 实测中发现：插件清单 `paseo-plugin.json` 原来声明 `<0.18.0`，**0.18 daemon 会拒绝安装 laoshi 插件**。已与 `package.json` 的 `reqKit.paseo` 一起放宽到 `>=0.11.0 <0.19.0`。
- SDK 0.18.2 与 0.15.4 daemon 能完成连接握手；0.11～0.17 daemon 上的完整 smoke 没有重新跑（SDK 声明跨版本协议兼容）。
- 团队服务部署使用 Paseo 0.18。

## 13. 风险

| 风险 | 应对 |
| --- | --- |
| 有人直接访问 `127.0.0.1:7300`（服务器上有其他账号）并伪造请求头 | laoshi 只监听本机；服务器只给运维开放登录；第二版可以加代理与 laoshi 之间的共享密钥 |
| 进入 Paseo Web UI 的人能看到所有对话 | 第一版接受（需求对话不含凭据）；主入口是看板；后续把对齐对话搬到 laoshi 自己的界面 |
| 服务账号下所有需求共享文件系统，一个 agent 能读到其他仓库 | 第一版接受；第二版每个需求一个容器，只挂载自己的 worktree |
| 并发增多时，服务器资源和模型额度不够 | `maxConcurrentPipelines` 排队；已有的预算提醒；按人统计用量 |
| 机器人 git 账号权限过大 | 只给 `feature/*` 分支的推送权限，受保护分支禁止推送，合并必须经过人工审查 |
