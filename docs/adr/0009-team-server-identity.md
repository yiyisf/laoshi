# 0009 团队服务部署：服务器上每人一个 Paseo daemon，客户端远程连接

- 状态：提议
- 日期：2026-12-02 初稿；2026-12-11 修订（背景澄清后改为每人一个 daemon）
- 关联：[ADR 0004](0004-external-contracts-stay-stable.md)、[ADR 0007](0007-one-install-many-repos.md)、[ADR 0008](0008-capability-sources-and-platform-plugin.md)
- 详见：[team-server.md](../design/team-server.md)、[团队服务部署手册](../guide/团队服务部署.md)

## 背景

laoshi 和 Paseo daemon 运行在每个人的办公电脑上。办公电脑夜间自动关机，几个小时的流水线随之中断；每台电脑上的工具链、模型配置、laoshi 设置也难以统一。

使用者希望电脑上只用 Paseo 客户端（桌面版、浏览器或手机），连接服务器上的 daemon，本机不再运行 daemon。

Paseo 0.18 的 daemon 没有多用户：只有一个共享密码，没有用户和权限；agent 记录中没有"由谁创建"；插件拿不到调用方（[设计 §2](../design/team-server.md)）。所有人共用一个 daemon 时，每个人都能看到并操作所有对话，也无法知道某个对话是谁的。

初稿假设需求方只用浏览器访问 laoshi 看板，由看板代为在共用 daemon 上创建对话、用 Kerberos 识别使用者。背景澄清后，使用者直接用 Paseo 客户端，这个前提不成立。

## 决定

1. **服务器上每个使用者一个 Paseo daemon**，以这个人自己的系统账号运行（systemd 模板单元 `laoshi-paseo@<账号>`），只监听本机地址，经反向代理对外；每人有自己的地址和 daemon 密码。
2. **身份就是系统账号。** daemon 的环境中设置 `LAOSHI_USER`，agent 和流水线继承它，laoshi 按 ADR 0007 的顺序识别使用者。不在 Web 层另做身份识别。
3. **工具链、模型配置、laoshi 安装团队共用一份**：程序装在只读的共用目录，团队配置（环境、Paseo 配置模板、laoshi 配置模板）由管理员维护，`laoshi team-server` 负责开通、同步、停用和汇总。
4. **每个人的 laoshi 安装根在本人主目录**（ADR 0007 的"一个安装根"按人划分），需求、使用记录、审计记录归本人；跨人的汇总用已有的导出与合并（`stats`、`governance`）。
5. **使用者的电脑不运行 daemon**：桌面版关闭"Manage built-in daemon"，以 Direct connection（HTTPS）连接本人的 daemon；浏览器用 daemon 自带的网页版；手机在内网或 VPN 内直连，或用 relay。

## 与 ADR 0007 的关系

- 使用者识别的顺序不变；团队服务器上 `LAOSHI_USER` 由 daemon 的环境提供。
- "凭据只来自使用者自己的环境变量"在团队服务器上分成两部分：团队共用的凭据（模型密钥等）来自团队环境文件，出现在每个人的 agent 环境中；个人凭据（git 令牌、需要个人登录的 agent）由本人在自己的账号下配置。
- 一个使用者一个安装根；跨安装根的汇总只做只读报告，不做跨人的权限管理。

## 理由

- 等 Paseo 支持多用户，时间不可控；在共用 daemon 上由 laoshi 自建身份，只能靠自报，既不是安全边界，也挡不住在 Paseo 里直接操作别人的对话。
- 系统账号是现成的、可靠的隔离边界：对话、文件、凭据、进程都按账号分开，laoshi 引擎、插件、看板都不用改。
- 代价是每人空闲约 0.5 GB 内存（实测，含 laoshi 插件），对团队服务器可以接受；开通、同步由工具统一完成，运维成本不随人数明显增长。
- 初稿否定"每人一个实例"的理由是"只有使用者必须直接使用平台界面时才值得"，澄清后的背景正是这种情况。

## 影响

- 新增 `laoshi team-server`（root 运行）、systemd 模板单元、团队配置样例和部署手册。
- 初稿中的 `laoshi serve`、Kerberos 识别、看板按人过滤、从看板新建需求都不再需要；浏览器看板的跨人汇总视图推后，按需要再做。
- 部署需要：泛域名 DNS 和内部 CA 的证书（或每人一个端口），反向代理，域账号经 sssd 可解析（或本地账号）。
- 团队密钥对每个使用者的 agent 可见；daemon 密码等同于这个人的登录凭据。
