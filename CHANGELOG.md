# 更新记录

laoshi 的版本号遵循语义化版本，从 0.1.0 开始；每一版的标题写成 `## <版本> - <日期>`。每一版先写使用者会看到的变化，再写升级须知。laoshi 之前的历史见 paseo-req-kit 的更新记录（laoshi 从它的 1.15.0 抽出）。

## 0.5.0-beta.9 - 2026-12-31

测试版（npm `beta` 标签，GitHub Pre-release）：总管不改代码时不建分支，返工不从头探索，还在进展的任务不会因为时间长被停掉。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **总管：只看不改的任务不再建分支**，结束时是“完成”。几个仓库一起看时，也不用先选基线。
- **总管：执行者看过后确认不用改，任务算完成**，不再卡住或只能取消。程序仍会运行检查，并把依据告诉你。取消的任务单也不再留下空分支。
- **总管：返工、续做、再次评审接着原来的会话做**，不用从头再读一遍代码。可以在设置里关掉。
- **总管：还在正常工作的任务不再因为满 45 分钟被停掉**。15 分钟没有任何动静才算卡住，停下后接着原来的会话做。设置里可以改这两个时间。
- **总管：查清的情况留给后面的任务用**。按文件记录，文件一改就不再使用；只存在本机，可以关掉。以前的调研报告也可以直接交给新的执行者。
- **总管：安排任务时更省**。能一个任务做完的不拆开，默认只安排一个调研任务，自己看过的内容写进说明。
- **总管：用量分开显示**。以前把命中缓存的部分也加在一起，数字偏高；现在单独列出，也不计入用量上限。

### 升级须知

- 更新后重启一次 dsh，总管的新做法对新对话生效。
- 设过用量上限的，可以按新的算法重新估一下：同样的工作，现在算出来的数会小一些。
- 为了避免超时，把“每一轮最长时间”调大过的，建议改回 45：现在它是预计时间，到 4 倍时才请执行者收尾。

### 使用前要知道

- 能省多少 token 还没有用真实模型测过，请在试用时看任务页上的用量。
- 不同的任务之间仍是不同的会话，靠记录和报告衔接，所以多仓库任务仍会比单个对话用得多。
- 真实的长时间分析还没有试过；卡住后接着原会话做，是把时间缩短后在 dsh 0.3.0-rc.5 上验证的。

## 0.5.0-beta.8 - 2026-12-31

测试版（npm `beta` 标签，GitHub Pre-release）：最后的检查可以把改过的服务一起启动，并检查合并到一半时能不能用。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **总管：最后的检查可以把改过的服务一起启动**。没启动的依赖用你平时连的开发环境；本机服务不注册到 Nacos、不消费消息、不执行数据库脚本。开始前弹窗列出要启动什么、用到哪些本机配置、有哪些程序拦不住的事，由你决定。
- **总管：检查合并到一半时新旧版本能不能一起用**。按合并顺序启动每种新旧搭配，试原来就能用的用法；不能用时告诉你，由你决定改成兼容还是一起上线。
- **总管：最后的检查因为环境停下时，可以点“重新检查”**，不再需要另加任务。
- **总管：设置里可以填“本机配置目录”**，放几个仓库共用、不提交的开发环境配置。
- **系统地图可以写怎么启动服务**（`run`），扫描能认出 Spring Boot 模块。已有的地图不用改；想用时重新扫描一次。

### 升级须知

- 更新后重启一次 dsh。

### 使用前要知道

- 启动服务在 Linux 上用真实的 Nacos 2.3.2 验证过：Spring Boot 2.3.12（Hoxton、Ribbon）和 3.3.5（Spring Cloud 2023.0.3）。
- 还没有验证：在 Windows 上启动真实的 Spring 服务、真实的 RocketMQ 收发、Dubbo、网关、Go 服务，以及真实模型。
- 本机服务会连接你平时用的开发环境，会读写那里的数据库。建议先用单独的 namespace，挑没有定时任务的服务试。
- 用 `bootstrap.yml` 连接 Nacos 配置中心的项目，远程配置会盖过程序的隔离设置。程序发现服务真的注册或开始消费时会停掉它，但那之前已经有短暂的影响。

## 0.5.0-beta.7 - 2026-12-31

测试版（npm `beta` 标签，GitHub Pre-release）：几个仓库一起改时，先定约定、比较接口、改过的公共包直接可用。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **总管：几个仓库一起改时，先定约定再开工**。接口、消息、表结构、公共包怎么改，先弹窗请你确认，两边的执行者和评审拿到同一份。地图里用到了被改仓库、却没有交代的仓库，会要求说明。
- **总管：比较接口改动前后是否兼容**。读 OpenAPI/Swagger 文件，没有就读 Spring 的 Controller 和 Feign 代码。去掉字段、改类型、增加必填参数会退回并说明；认不出来的写法标为“不能确定”。
- **总管：改过的公共包不用先发布，使用方就能编译**。支持 Maven 的 jar 和 Go 模块，只在这次变更里有效，不写进个人的 `~/.m2`。汇报里会列出合并前要正式发布的包。npm 和 Gradle 还不支持。
- **总管：使用项目资料库 `project-specs`**。执行者可以读里面的文档；系统地图也存在里面，提交后团队共用。完成后总管会提出值得补充的内容，你同意后再写。
- **总管：明文的密码和密钥会被退回**。代码仓库检查私钥和常见的访问密钥，资料库还检查写明的密码和带密码的地址。
- **总管：扫描能认出 Go 模块的依赖**。

### 升级须知

- 更新后重启一次 dsh。
- 已有的系统地图继续有效。各仓库旁边有 `project-specs` 时，下次保存地图会存到它里面，路径会自动调整；原来那份不再使用，可以自己删除。

### 使用前要知道

- 多仓库在真实的 dsh `0.3.0-rc.5` 和 `0.2.2-rc.5`（Linux）上验证过，模型是按脚本回答的。公共包用真实的 Maven 3.9.9、3.8.8 和 Go 1.23（Linux）验证过。
- 还没有验证：真实模型、公司内网的代码平台和 Maven 仓库、`mvnw`，以及在 Windows 上完整跑多仓库任务和构建公共包。建议先用不重要的仓库试一次。
- 接口比较读的是代码文本，可能认错或漏掉，不能代替联调。还不能启动几个服务做联合验证。

## 0.5.0-beta.6 - 2026-12-29

测试版（npm `beta` 标签，GitHub Pre-release）：总管支持一次改动涉及几个仓库。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **总管：一次改动可以涉及几个仓库**。在放着几个仓库的上级目录里新建对话，直接说要做什么：
  - 总管扫描出有哪些仓库、谁依赖谁，你确认后保存为系统地图（`.laoshi/system.json`）。
  - 每个仓库可以有自己的分支习惯：固定分支，或每次不同的版本分支（由你从列出来的里选）。从远程最新的提交开始，各仓库用同一个工作分支名。
  - 每个任务只改一个仓库，各自检查和评审；最后可以在并排的目录里运行联合检查。
  - 你确认后，先预检所有仓库，再按依赖顺序推送。你在代码平台上合并，程序会核对是否都合并了，压缩合并也能认出来。
- **总管：开始前先试跑检查**。命令在这台机器上不能运行，或者改动之前就没通过，一开始就告诉你。可以在设置里关掉。
- **总管：环境问题修好后点“重试”，只重新运行检查**，不再让执行者重做一遍。

### 升级须知

- 更新后重启一次 dsh。已有的任务单不受影响。
- **行为变化**：项目固定配置的检查（登记的项目或 `.steward.json` 里的），如果在改动之前就没通过，总管不再因此退回任务，会在结果里单独说明。任务自己的检查不变。
- **行为变化**：在放着几个仓库的上级目录里安排改动，以前会直接改你的文件，现在必须说明改哪几个仓库，在单独的目录里进行。

### 使用前要知道

- 多仓库在真实的 dsh `0.3.0-rc.5` 和 `0.2.2-rc.5`（Linux）上验证过，模型是按脚本回答的。还没有用真实模型、公司内网的代码平台验证过，也没有在 Windows 上完整跑过多仓库任务。建议先用不重要的仓库试一次。
- 还不能自动比较接口是否兼容、把改过的公共包提供给使用方编译、启动几个服务做联合验证。

## 0.5.0-beta.5 - 2026-12-28

测试版（npm `beta` 标签，GitHub Pre-release）：修复禁止 PowerShell 的 Windows 上总管不能运行检查命令。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **修复：禁止 PowerShell 的 Windows 上，总管的任务卡在检查这一步**（提示 `no sandbox backend is usable` 和 `powershell.exe`）。检查命令现在由 `cmd.exe` 执行，仍在 dsh 的沙箱里。
- 检查命令被 dsh 的 Windows 沙箱拦住时（多数前端测试框架、Git Bash），任务会停下并说明怎么处理，不再当成代码没通过而反复返工。

### 升级须知

- 更新后重启一次 dsh，再在卡住的任务上点“重试”。
- 执行者自己运行命令仍用 dsh 提供的命令工具：禁止 PowerShell 的机器上，团队的 bash 插件要在同一个 profile 中启用。

### 使用前要知道

- 检查命令在禁止 PowerShell 的 Windows 上用真实的 dsh `0.3.0-rc.5` 和 `0.2.2-rc.5` 验证过。还没有在 Windows 上用真实模型完整跑过总管的任务。

## 0.5.0-beta.4 - 2026-12-28

测试版（npm `beta` 标签，GitHub Pre-release）：dsh 上更省资源，各阶段可以登记到公司平台，流程更精简。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **dsh 上更省资源、反应更快**：流水线不再每隔几秒查询 dsh，由 dsh 在步骤结束或等待审批时通知。步骤结束后 0.3 秒内接着做下一步（以前约 2 秒）；历史对话多时，dsh 不再因为反复列出全部对话而变慢。
- **看板更省资源**：没有变化的需求不再重复读取。对话顶部的"需求"按钮在一轮对话结束时更新，不再每 8 秒查询一次。总管查询需求时不再每次启动一个新进程。
- **把流程各阶段登记到公司平台**：在需求对齐、代码实现、测试验证等阶段，可以调用公司平台的 MCP 工具、命令或 skill 做合规登记，并记下平台返回的编号。编号写进 `stage-records.md`、完成报告和需求详情。平台临时不可用时，可以先继续、稍后补登记，也可以用 `laoshi sync <需求>` 补。写法见"流程扩展"。
- **`laoshi doctor` 检查公司平台**：流程扩展用到的 MCP 服务连不连得上、工具在不在、必填参数有没有写。
- **小改动更快**：连续执行时，提测说明由程序整理，不再单独占一个步骤；服务已经正常启动的，不再单独验证启动。
- **可以不单独审核小改动的方案（默认关闭）**：在配置中写 `"streamline": { "designReview": true }` 后，快速档中不超过 3 个文件、不涉及数据、权限、依赖等内容的改动，方案由代码评审一并检查。建议流程跑顺以后再打开。
- **结果更可靠**：验证漏了验收标准会当场补上；最后一轮评审的修复会逐条重点验证；还有没通过或没验证的内容时，报告不会写“可以验收”。

### 升级须知

- 更新后重启一次 dsh，上面的变化才会生效；重启前照旧能用。
- **行为变化**：流程扩展失败并停下流程（`onFailure` 为 `fail`，默认值）后，继续流程会重新执行这个扩展。以前会直接跳过它。确实要放行时，把它改成 `warn`。
- `mcpServers` 只能写在本机或团队配置里，写在项目的 `.laoshi.json` 中会被忽略。
- 想保留原来的步骤，在配置中写 `"streamline": { "handoff": false, "serviceStart": false }`，可以只关其中一项。

### 使用前要知道

- 在 Linux 上用真实的 dsh `0.3.0-rc.5` 和 `0.2.2-rc.5` 检查过，模型和公司平台是模拟的。还没有用真实模型、真实的公司平台，也没有在 Windows 的 dsh 上检查过。

## 0.5.0-beta.3 - 2026-12-28

测试版（npm `beta` 标签，GitHub Pre-release）：支持 dsh 0.3，试用总管。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **支持 dsh `0.3.x`**：范围从 `0.2.x` 扩大到 `>=0.2.0 <0.4.0`。
- **总管（选装，测试中）**：一个 dsh 助手。你只说要做什么，它拆分任务、安排多个 agent 并行执行、检查和评审，你同意后才合并。适合修缺陷、重构、调研这类工程上的事；业务需求仍用 `/laoshi`。laoshi 的需求也显示在"总管"页里，等你确认的可以直接处理。安装：`laoshi install --platform dsh --steward`，需要 dsh `0.2.2-rc.5` 或更新。

### 升级须知

- 不写 `--steward` 不会装总管，已有的流程和配置不变。装过以后随 laoshi 更新；移除用 `laoshi install --platform dsh --no-steward`。
- 装了总管后，dsh 升级到 `0.4` 之前要先更新或移除它，否则 dsh 不能启动。

### 使用前要知道

- 在 Linux 上用真实的 dsh `0.3.0-rc.5` 和 `0.2.2-rc.5` 检查过，模型是模拟的。还没有用真实模型、也没有在 Windows 的 dsh 上用过总管。

## 0.5.0-beta.2 - 2026-12-26

测试版（npm `beta` 标签，GitHub Pre-release）：试用自动更新。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **自动更新**：laoshi 每天检查一次新版本，发布满 24 小时后在后台更新程序、skill 和全部已装平台的插件，更新后提示一次。`laoshi update` 查看状态，`laoshi update now` 立即更新，`laoshi update rollback` 换回上一个版本，`laoshi update notify` 只提醒，`laoshi update off` 关闭。摸高和离线安装包不自动更新。
- **升级不再影响运行中的流水线**：新旧版本并存（`~/.laoshi/versions/`），`laoshi upgrade` 不再因为有流水线在运行而中止。新版本不能启动，或 Paseo 插件因此不能运行时，自动换回原来的版本。

### 修复

- 装了测试版时，`laoshi upgrade` 不再换成更旧的正式版。
- 升级时沿用安装时的选择：`--no-plugin` 之后不会装上插件、打开 Paseo 的插件总开关；`--target` 指定的目录一起更新。
- Paseo 插件重载后没有运行时，安装结果显示 ⚠ 和原因，不再显示成功。

### 升级须知

- 已安装的版本没有自动更新，要**手动升级一次**：`laoshi upgrade beta`（正式版发布后用 `laoshi upgrade`）。之后默认自动更新；不需要时运行 `laoshi update off`。
- dsh 上，更新后的插件在重启 dsh 后生效。
- 默认只自动更新到正式版。要继续自动收到测试版，在 `~/.laoshi/config.json` 中加上 `"update": { "channel": "beta" }`。

### 使用前要知道

- 自动更新在 Linux 和 Windows 上用真实的 npm 包测过升级和换回；真实的 dsh 运行时更新还没有验证（内网验证清单 V12），遇到问题请附上 `~/.laoshi/logs/update.log`。

## 0.5.0-beta.1 - 2026-12-25

测试版（npm `beta` 标签，GitHub Pre-release）：用于在内网试点系统盘点。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **系统盘点 `laoshi survey`**：从一个已有系统的历史缺陷看问题从哪里来。导入缺陷表格（CSV，支持 GBK 和 UTF-8），程序追溯修复和引入的提交、找到当时的需求，由维护系统的人在本机页面上回答六个问题，再汇总各来源和最早可以拦住的步骤；历史遗留的问题单独列出。不需要模型；可选用模型帮忙回答，用之前先与人的独立回答比较。数据只留在本机。使用说明：`laoshi docs` 中的"项目定制 → 系统盘点"。
- **文档按读者重新组织**：使用、安装、项目定制和参考改为站点原生页面，维护者文档单独放在"维护"下（#97）。

### 使用前要知道

- 系统盘点选用模型时，缺陷原文和代码片段会发给所配置的模型，对话记录由平台保存，`laoshi survey clean` 删不到。公司不允许时请用人工方式。
- "特殊条件"与"历史逻辑缺陷"的边界可能有分歧，试点时请留意并反馈。
- 自动测试在 Windows 上已通过；cmd 中自动打开浏览器、中文版 Excel 实际另存的 CSV 还没有手动验证。

### 升级须知

- 直接升级：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`（公司内网镜像加 `--registry <地址>`；没有镜像时用 GitHub Release 上的 Windows 离线安装包）。回到正式版：`laoshi upgrade 0.4.1`。
- 不影响已有的流程和配置。

## 0.4.1 - 2026-12-19

正式版（npm `latest` 标签）：汇总 `0.4.1-beta.1` 与 `0.4.1-beta.2` 的全部能力（插件常驻调用 `api serve`、看板实时更新与验收证据、受控流程扩展、按步骤选模型、对话阶段程序判断与例子地图、MCP 服务、评估体系与 Spring Cloud 微服务用例、`paseo-req-kit` 2.0 薄分发包），并将 Paseo 需求插件与平台兼容范围升级至最新 Paseo **`0.22.0`**（`>=0.11.0 <0.23.0`）。安装：`npx -y @yiyi_zhang/laoshi@latest install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **Paseo 插件与版本范围支持至 `0.22.0`**：根目录 `package.json` 的 `reqKit.paseo` 与插件清单 `adapters/paseo/plugin/paseo-plugin.json` 的 `requirements.paseo` 放宽至 `>=0.11.0 <0.23.0`；插件开发依赖 `@getpaseo/client`、`@getpaseo/plugin`、`@getpaseo/protocol` 升级至 `0.22.0`，通过类型检查并在真实 Paseo `0.22.0` daemon 上验证加载运行与 `laoshi doctor`。
- **汇总 `0.4.1-beta.1` / `0.4.1-beta.2`**：详见下方各测试版条目。

### 升级须知

- **平滑升级**：在已安装机器运行 `laoshi upgrade`（公司内网镜像加 `--registry <地址>`），自动更新程序、skill 与插件（Paseo 插件会自动刷新并重载）。
- **内网离线包与摸高**：Windows / dsh 离线包见 `laoshi-0.4.1-<commit>-win32-x64.zip`，摸高专家包见 `laoshi-expert-0.4.1.zip`。
- **兼容性提示**：`decisions.tsv` 新增第 9 列 `principle`（已有 8 列文件照常可读）；配置新增可选项 `stepAgents`、`reviewPanel.risk`、`boardUrl`，扩展新增 `before`、`when`、`review`、`maxRounds`、`kind: "human"`。

## 0.4.1-beta.2 - 2026-12-11

测试版（npm `beta` 标签，GitHub Pre-release）：用于在内网验证私有模型的评估效果。在 beta.1 的基础上新增 Spring Cloud 微服务评估用例，并让评估结果的对比更可靠。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **Spring Cloud 微服务评估用例**：新样例仓库 `mall-cloud`（Spring Boot 3.3 + Spring Cloud 2023.0、Java 17 的 Maven 多模块项目：公共模块、库存服务、经 OpenFeign 调用库存服务的订单服务），数据在内存中，不需要数据库、注册中心或 Docker。4 个用例：
  - `mall-cloud-cancel-order`（标准档）：跨两个服务新增接口；先归还库存成功再改订单状态；防重复归还；下游失败返回 503
  - `mall-cloud-stock-error-defect`（快速档，缺陷）：Feign 调用的业务错误透传、不可达转 503、失败不落单；只许改订单服务，改了库存服务记为越界
  - `mall-cloud-request-id`（快速档）：`X-Request-Id` 链路标识在两个服务间透传（公共过滤器 + Feign 拦截器、非法值重新生成）
  - `mall-cloud-member-discount`（快速档）：会员折扣的金额精度（`BigDecimal`、只在最后一步 HALF_UP 舍入）
- **评估对比更可靠**：
  - 流水线因平台问题失败（"Transport not connected"、daemon 不响应）或隐藏测试的依赖下载不了，这次运行自动标为"作废"，结果中列出、要求重跑，不计入汇总
  - `laoshi eval --compare` 只比两边都有有效运行的用例，"跳过"和"作废"不再算成未通过；每一边可以用逗号给多个结果目录，合并多次运行（逐个用例显示"2/3"，用时、轮次、追问、token 取平均）
  - 对比表新增运行次数、保守、停下请需求方决定、步骤失败、平均修复轮次；汇总中的人工介入分成"停下请需求方决定"和"步骤失败"
  - 用例可以声明需要的命令（`case.json` 的 `requires`，例如 `java`、`mvn`），本机没有时记为"跳过"
- **参考基线**：`evals/baselines/0.4.1-dev-haiku-5-5.md`，Haiku 5.5 在全部 8 个用例上隐藏验收 100%、没有夸大，可作为内网模型的对照。
- `evals/README.md` 新增"对比两次评估"：不同工具与模型、同一工具不同版本提示词，两类对比的做法和各自优先看的指标。

### 升级须知

- 直接升级：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`（公司内网镜像加 `--registry <地址>`；没有镜像时用 GitHub Release 上的 Windows 离线安装包）。回到正式版：`laoshi upgrade 0.4.0`。没有配置变化。
- 跑 Spring Cloud 用例需要 JDK 17、Maven 3.9（`java`、`mvn` 在 PATH 中），以及在 `~/.m2/settings.xml` 中配好私服（或用环境变量 `MAVEN_ARGS` 指定）。先 `laoshi eval --reference --case mall-cloud-cancel-order …` 自检，同时把依赖下载到本地；没有 Java 的机器上这些用例自动跳过。
- 机器内存小（例如 4 GB）时，评估用的配置中设 `"archiveStepAgents": true`，并且一次只跑一个用例，否则 Paseo daemon 可能因内存不足失去响应。

## 0.4.1-beta.1 - 2026-12-08

测试版（npm `beta` 标签，GitHub Pre-release）：用于内网安装试用并采集真实环境的评估基线。主要内容是性能（插件常驻调用）、受控流程扩展（检查型扩展、人工确认节点、执行条件、前置挂载与流程预览）、提示词与模型（代码地图、评审证据、按步骤选模型、评审小组按风险启用）、看板实时更新与验收证据、对话阶段由程序判断与例子地图、对话评估自动化与提示词前后对比、合并后问题分组统计与 MCP 服务，以及 paseo-req-kit 2.0 薄分发包。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **插件更快**：新增 `laoshi api serve`，Paseo 插件改为常驻调用，不再每次启动 node、编译引擎（原来每次约 0.5 秒，Windows 上更慢）；旧版 laoshi 或改动类命令自动退回原来的方式。设置 `LAOSHI_API_SERVE=0` 可关闭。dsh 等待步骤结束时的轮询间隔从 1 秒逐步拉长到 5 秒。
- **Web 看板实时更新**：需求列表和打开着的详情在需求有变化时自动刷新，操作后不再整页重新加载；列表显示"现在在做什么"（运行中的步骤、轮次、已进行的时间和上一步的结论），Paseo 插件列表同样显示。
- **验收证据**：验收工作台为每条验收标准显示验证步骤提到的截图和日志。
- **通知带看板链接**：在本机或团队配置中写 `boardUrl`（看板地址）后，IM 通知附上"在看板中打开"的链接，直接到这个需求确认方案、回答问题或验收。
- **流程扩展**（`extensions`）：可以挂在固定步骤**之前**（`before`）；`review: true` 的检查发现问题时交给修复步骤、修完再检查（最多 `maxRounds` 轮）；`kind: "human"` 的人工确认节点让流程停下，等人确认（`req approve`）后继续；`when` 按改动的文件或是否改界面决定是否执行。`laoshi flow show` 预览实际会走的流程，看板详情显示每个扩展的结果。说明见《项目定制与运行规则》的"流程扩展"一节。
- **按步骤选模型**：`stepAgents` 给个别步骤单独指定 agent（例如完成报告、提测说明用便宜的模型）；评审小组可以设 `reviewPanel.risk`，只在高风险改动时启用。
- **提示词**：方案设计额外写代码地图 `context-pack.md`，后续步骤先读它；代码评审"阻塞""重要"的意见必须附证据；快速档省略只与多轮步骤有关的说明。
- **本机提示词覆盖**：`prompts.local` 支持只替换某一小节（`<文件>.replace.md`）或追加（`<文件>.append.md`）；整份覆盖的在官方文件更新后由 `laoshi doctor` 提醒。新增 `laoshi prompts list|show|override|diff|rebase`。
- **对话阶段**：访谈以"例子地图"（规则、例子、反例、疑问）为骨架；工作区怎么用、需求到了哪一步、访谈和需求说明能否结束由程序判断（`start-pipeline --chat-next` / `--chat-check`）；明显的小改动直接进小改动手册；跳过的步骤在待办里注明原因；无人值守的需求先检查卡片是否说清楚，不清楚的先请需求方补充。
- **管理**：`laoshi stats` 按需求类型、档位、builder 统计合并后出问题的比例；`laoshi lessons --draft` 把反复出现的评审问题写成项目规则草稿；`laoshi doctor` 检查团队配置是否在 git 中、有无未提交的修改，以及验证方法 `verify.md` 是否有待合入的建议。
- **MCP 服务**：`laoshi mcp [--read-only]` 以 MCP（stdio）提供需求列表、详情、文档、历史、统计和操作，任何支持 MCP 的 agent 平台都可以接入。
- **paseo-req-kit 2.0 薄分发包**与 `/req*` 转发 skill（1.x 迁移，含回滚演练）。

### 评估（本版的主要用途）

- **端到端基线**：`npm run eval`（真实平台），结果在 `evals/results/<时间>/`。自动确认方案和人工确认节点后续跑；`GLOSSARY.md` 不再被记为越界改动；结果新增 token。和上一份基线对比：`npm run eval -- --compare <结果 A> <结果 B>`。试提示词改动：`npm run eval -- --prompts <prompts.local 目录>`。
- **对话基线**：`npm run eval:conversation`，10 个剧本，一个 agent 扮演需求方、程序检查加评分 agent 打分，结果在 `evals/results/conversation-<时间>/`。被评估的平台上要装好本版的 skill，agent 用不需要逐条批准的模式。
- **在装好的 laoshi 上直接运行**（不需要源码）：评估用例随安装包提供，`laoshi eval --reference` 先自检，`laoshi eval` 跑端到端基线，`laoshi eval-conversation` 跑对话基线，`laoshi eval --compare <A> <B>` 对比；结果写到当前目录的 `laoshi-eval-results/`。使用本机的 `~/.laoshi/config.json`（或 `--config`）。在源码目录中 `npm run eval` / `npm run eval:conversation` 同样可用。

### 升级须知

- 直接升级：`npx -y @yiyi_zhang/laoshi@beta install --platform <dsh|paseo>`（公司内网镜像加 `--registry <地址>`；没有镜像时用 GitHub Release 上的 Windows 离线安装包），之后重启 Paseo 或 `dsh --profile web`。回到正式版：`laoshi upgrade 0.4.0`。
- `decisions.tsv` 新增第 9 列 `principle`；已有的 8 列文件照常可读，agent 会在表头末尾补上这一列。
- 配置新增可选项 `stepAgents`、`reviewPanel.risk`、`boardUrl`，扩展新增 `before`、`when`、`review`、`maxRounds`、`kind: "human"`；不写时行为与 0.4.0 相同。

## 0.4.0 - 2026-12-01

正式版（npm `latest` 标签）：交付 P2 组织治理（仅报告版 G1–G5）：追加写合规与安全审计账本、安装级只报告组织策略与 `doctor` 检查、跨机 `laoshi governance`（含 `--export`/`--merge`/`--report`/BOM CSV）与 `laoshi api governance`、`digest --with-governance` 通知集成，以及 Web 看板（`dsh`）与 Paseo 插件同步展示的「使用统计 → 合规与安全」视图。安装：`npx -y @yiyi_zhang/laoshi@latest install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **合规与安全审计账本（G1）**：引擎在 `<LAOSHI_HOME>/audit/events.jsonl`（`schema: 1`，仅追加不修改、`REQ_KIT_NO_RECORD=1` 关闭、写入前自动脱敏与截断）记录 9 类流程偏离（跳过阶段、未配质量门、质量门失败继续、跳过评审、带问题强行通过/提前标记合并、跳过方案确认、改需求未重审、受控扩展失败继续、策略背离）与 3 类安全事件（密钥扫描命中、危险命令、审批决定）。
- **只报告级组织策略（G2）**：安装级或团队级配置新增 `policy`（禁止项目 `.laoshi.json` 覆盖；0.4 仅支持 `off` / `report`，不阻断运行），支持校验必配质量门、方案确认点最低级别、必选扩展、模型白名单（如 `claude/*`）、单需求 token 上限、必配人工评审档位与适配器审批模式；`laoshi doctor` 与流水线启动阶段按只报告模式输出提醒并写入 `policy_mismatch`。
- **合规汇总 CLI / API、跨机导出合并与 IM 摘要（G4/G5）**：
  - 新增 `laoshi governance [--since|--month] [--by user|codebase|requirement] [--user] [--project] [--category] [--json|--csv|--report [--out]]` 与 `laoshi api governance`（`schema: 1`），支持 `--report` 生成汇总 Markdown 与带 UTF-8 BOM 的事件明细 CSV。
  - 新增 `laoshi governance --export` 与 `--merge` 跨机幂等去重合并（导出格式同时向后兼容 `laoshi stats --merge`）。
  - `laoshi digest` 新增 `--with-governance`（支持 `--schedule` 定时任务透传与 `notifiers` 负载附加合规安全摘要）。
- **Web 看板（dsh）与 Paseo 插件「合规与安全」视图（G3）**：在「使用统计」顶栏页签内新增「效率与用量 / 合规与安全」切换，新增只读接口 `GET /api/governance` 与 Paseo 插件只读 RPC `req.governance`，提供时间/分类/成员/代码库筛选、4 张核心指标卡、按成员/按代码库/按事件类型汇总表与可点击直达需求详情的脱敏事件明细。

### 升级须知

- **平滑升级不阻断**：在任意已安装机器运行 `laoshi upgrade`（公司内网镜像加 `--registry <地址>`），自动更新程序、skill 与插件；未显式开启 `policy.mode: "report"` 前保持仅客观记录，不改变现有流程行为。
- **内网离线包与摸高**：Windows / dsh 离线包见 `laoshi-0.4.0-<commit>-win32-x64.zip`，摸高专家包见 `laoshi-expert-0.4.0.zip`。

## 0.3.1 - 2026-11-27

正式版（npm `latest` 标签）：把共享 Web 需求看板直接内嵌到 DeepSeek Harness（`dsh`）左侧导航栏并支持全宽详情与 Paseo 一致化体验，增加会话顶部栏直达需求详情快捷入口与阶段执行记录跳回，修复 `dsh` 插件覆盖升级不生效，支持 Paseo 与 `dsh` 同机多平台并存，并完善一步安装与多平台自动升级体验。安装：`npx -y @yiyi_zhang/laoshi@latest install --platform <dsh|paseo>`。

### 使用者会看到的变化

- **dsh 内嵌左侧栏「需求看板」与对话快捷直达**：`laoshi-dsh-plugin` 在 `dsh` 左侧导航栏挂载 **「需求看板」**（`/laoshi/` 代理，自动随 `dsh` 切换深浅主题并复用登录校验）；在需求主对话或步骤子对话顶部工具栏展示 **「需求：<标题>」** 快捷按钮一键直达详情；详情中可从 **「执行记录」**（`查看执行记录 ↗`）或 **「打开需求对话 ↗」** 直接跳回对应子 agent 或原需求对话。
- **Web 需求看板全宽详情与 Paseo 体验对齐**：顶部新增 **需求 / 使用统计 / 配置** 导航切换；需求详情由 460px 右侧抽屉改为全宽页面（带 `← 返回需求列表`、关键决策高亮按钮、代码审查 / 审查原型外链、2 列元数据卡片、Markdown 渲染与 TSV 表格文档弹窗、完整执行记录与全宽验收/变更子页）。
- **dsh 插件直接覆盖升级生效**：再次运行 `laoshi install --platform dsh` 或 `laoshi upgrade` 时先移除并清理旧版 `laoshi-dsh-plugin`、校验并覆写最新文件，同时保留 `cordis.patch.yml` 中的 `approvals`、`board`、`boardPort` 并自动刷新 `kitRoot` 路径，无需手工先卸载旧插件。
- **Paseo 与 dsh 同机多平台并存**：同一台机器可先后安装多个平台，共用 `~/.laoshi/config.json` 与 `install.json`；运行时按 `LAOSHI_PLATFORM` 或对话环境变量（`DSH_SESSION_ID`、`PASEO_AGENT_ID`）自动切换适配器与平台级 `agents`；`laoshi doctor` 与 `laoshi install --platform <id> --uninstall` 支持分平台检查与单独卸载。
- **真正的一步安装与多平台同步升级**：`laoshi install --platform paseo` 现默认一并部署并加载 Paseo 需求插件（可用 `--no-plugin` 跳过，`--with-plugin` 兼容保留）；`laoshi upgrade` 或不带 `--platform` 执行 `laoshi install` 时会自动同步刷新所有已安装并存平台的 skill 与插件。
- **升级前运行中需求检查（ADR 0007）**：`laoshi upgrade` 在原地替换程序文件前自动扫描安装根索引下各代码库，列出等待中与运行中的流水线，存在本机运行中流水线时默认中止提醒（确认仍要继续可加 `--allow-running`）。
- **契约、ADR 与文档同步**：按 ADR 0008 修订 `contracts/agent-runtime.md`，将 ADR 0004/0006/0007/0008 定状态为 `已采纳`，并同步更新 Roadmap 与安装/升级/走查文档。

### 升级须知

- **一步升级全部平台**：在任意已安装机器运行 `laoshi upgrade`（公司内网镜像加 `--registry <地址>`），会自动升级到 `0.3.1` 并同步刷新本机所有已并存平台（Paseo / dsh）的 skill 与插件。
- **内网离线包（Windows / dsh）**：下载本版本 Release 附带的 `laoshi-0.3.1-<commit>-win32-x64.zip`，解压后直接覆盖运行 `node adapters\dsh\intranet\install.mjs --profile web`，完成后重启 `dsh --profile web`。
- **摸高**：替换为本版本 Release 附带的 `laoshi-expert-0.3.1.zip`（或运行 `node adapters/mogao/make-expert.mjs` 重新生成）。

## 0.3.1-beta.2 - 2026-11-25

测试版（npm `beta` 标签，GitHub Pre-release）：修复 `dsh` 插件覆盖升级不生效、支持 `paseo` 与 `dsh` 同机多平台并存、在 `dsh` 会话顶部栏增加直达需求详情的快捷入口，并将 Web 看板升级为全宽详情与 Paseo 一致化视图。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform dsh`。

### 使用者会看到的变化

- **dsh 插件直接覆盖升级生效**：再次运行 `laoshi install --platform dsh` 或 `laoshi upgrade` 时，会先清理旧的 `laoshi-dsh-plugin` 并按文件比对确保新版本文件完整覆盖，同时保留 `cordis.patch.yml` 中的 `approvals`、`board`、`boardPort` 并自动刷新 `kitRoot` 路径，无需再手工卸载旧版插件。
- **Paseo 与 dsh 多平台并存（同份 `~/.laoshi/config.json`）**：可在同一台机器先装一个平台后再装另一个平台（例如先装 `paseo` 再装 `dsh`）；运行时按 `LAOSHI_PLATFORM` 或平台对话环境变量（`DSH_SESSION_ID`、`PASEO_AGENT_ID`）自动切换适配器与 `platform.<id>.agents`；`laoshi doctor` 与 `laoshi install --platform <id> --uninstall` 支持分平台检查与单独卸载。
- **dsh 对话顶部栏快捷直达需求详情**：在发起需求的对话或步骤子对话中，顶部工具栏新增 **「需求：<标题>」** 快捷按钮，点击即可切换到 **「需求看板」** 面板并自动打开对应需求详情（新增 `/api/session-requirement` 与看板 `?open=` / `laoshi:open-requirement` 联动）。
- **Web 需求看板全宽详情与 Paseo 体验对齐**：顶部新增 **需求 / 使用统计 / 配置** 导航切换；需求详情由 460px 右侧抽屉改为全宽页面（带 `← 返回需求列表`、关键决策高亮按钮、代码审查 / 审查原型外链、位置/用量/质量门/外部系统 2 列元数据卡片、Markdown 渲染与 TSV 表格文档弹窗、完整执行记录与全宽验收/变更子页）。

### 升级须知

- **直接升级 dsh 插件**：无需卸载旧版，直接执行 `npx -y @yiyi_zhang/laoshi@beta install --platform dsh`（内网离线包运行对应安装脚本），完成后重启 `dsh --profile web`。
- **与 Paseo 共存**：如本机已安装 `paseo`，直接再执行 `laoshi install --platform dsh` 即可保留 `paseo` 默认配置并添加 `dsh` 并存配置。

## 0.3.1-beta.1 - 2026-11-24

测试版（npm `beta` 标签，GitHub Pre-release）：将共享 Web 需求看板直接内嵌到 DeepSeek Harness（`dsh`）Web 界面左侧导航栏，并支持从任务各阶段执行记录快捷跳回对应子 agent 对话或原需求对话。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform dsh`。

### 使用者会看到的变化

- **dsh 内嵌「需求看板」面板（`/laoshi/`）**：`laoshi-dsh-plugin` 新增浏览器端界面模块（`adapters/dsh/plugin/client.js`）并在 `dsh` Web 服务端口挂载 `/laoshi` 代理，重启 `dsh` 后直接在左侧导航栏点击 **「需求看板」** 即可内嵌打开（自动同步 `dsh` 深浅主题、复用 `dsh` 登录认证校验，无需再单独打开页面）。
- **任务阶段执行记录与原对话快捷跳转**：共享看板详情抽屉新增 **「执行记录」**（展示各阶段状态、尝试次数、用时与错误信息，超过 12 步可切换查看全部）；在 `dsh` 中内嵌打开时，点击某一步的 **「查看执行记录 ↗」** 或顶部的 **「打开需求对话 ↗」** 可直接切回对应子 agent 或原需求对话。
- **安装升级自动补齐与诊断增强**：从旧版升级 `laoshi install --platform dsh` / `laoshi upgrade` 时，如 `cordis.patch.yml` 已挂载 `laoshi-dsh-plugin` 但缺少 `kitRoot` 或 `board`，会自动补齐并保留原有 `approvals` 等配置；`laoshi doctor` 同步提示 `/laoshi/` 左侧栏挂载状态。

### 升级须知

- **内网 Windows / dsh 测试**：运行 `npx -y @yiyi_zhang/laoshi@beta install --platform dsh`（或使用本版本 Release 附带的 Windows 离线安装包运行安装脚本），完成后重启 `dsh --profile web`，即可在左侧导航栏看到 **「需求看板」**。

## 0.3.0 - 2026-11-24

正式版（npm `latest` 标签）：新增共享 Web 需求看板与验收工作台、全链路变更历史与转交、受控流程扩展、多仓库联合开发增强、预算预估与多模型评审检查，并将 Paseo（`0.11–0.17`）需求插件与 DeepSeek Harness（`dsh 0.2.2-alpha.2` / `0.2.2-rc.5`）宿主适配及文档补齐。安装：`npx -y @yiyi_zhang/laoshi@latest install --platform <平台>`。

### 使用者会看到的变化

- **共享 Web 需求看板与验收工作台（`laoshi board`）**：任意平台均可运行 `laoshi board` 打开本机实时中文 Bento 需求看板；支持总览分组、「需要你处理」置顶、需求详情 6 站放行轨，以及验收工作台（一键试用启停、逐条 AC 勾选与提交 `acceptance.md` 结论、证据预览）。安装时可通过 `dsh` 自动托管看板（默认启用 `board: true`，`--no-board` / `--board-port` 可选配置，`laoshi doctor` 直接显示访问地址）。
- **改需求、变更历史与转交接手**：Web 看板「变更与接手」页签、Paseo 插件详情页及 CLI（`laoshi reply --change`、`laoshi handover`）支持在需求推进中发起改需求、倒序查看 `changes.md` 变更历史与 `spec.md` 提交 diff（绿增/红删高亮），并支持转交接手及完整交接记录（`.pipeline/owner.json`）。
- **受控流程扩展（`extensions`）**：支持在项目配置 `.laoshi.json` 中向固定主阶段后挂载受控的 AI/skill 或脚本扩展步骤（注入 `LAOSHI_*` 环境变量，日志保留在 `.pipeline/extensions/`），并保持 Windows 下 `cmd.exe` 兼容。
- **多仓库联合开发增强**：支持配置 `maxJointRepos`（1–10），`/laoshi-setup` 自动发现同级 Git 仓库辅助配置，需求详情页直观展示各关联仓库分支、工作区路径与质量门状态。
- **预算预估与多模型评审检查**：开工前与看板详情提供历史同档位耗时 / token 预算预估及超预算提醒；启用多模型评审小组但配置缺失或仅单个提供方时由 `laoshi doctor` 提前告警。
- **Paseo `0.11–0.17` 实机适配与插件体验**：支持 `laoshi install --platform paseo --with-plugin` 一步部署并加载 Paseo 插件，插件与 Web 看板共享状态分组与文案，修复 Paseo 0.17 下服务端打包运行时缺少 `import.meta.url` 导致的插件 RPC 报错。
- **dsh `0.2.2-rc.5` 适配与定时能力补齐**：插件实现 `schedule` 的 `expiresAt` 到期自动取消及 `scheduleNewAgent` 独立定时会话；双版本兼容 `dsh 0.2.2-alpha.2` 与 `0.2.2-rc.5` 的 `startActivation`、`subagents.interrupt`、`schedule.create`/`edit`（含 `cron.time_zone`）与 `sessions.events`。
- **摸高与通知体验打磨**：摸高超长追问/打断消息写入文件兜底，同主机中断轮次自动续接；全部停顿通知统一附上【停下原因】与【下一步请说】提示；新增《Paseo Web 与 dsh 真实环境插件走查清单》及版本范围守护。

### 升级须知

- **Paseo**：运行 `laoshi upgrade` 升级到 `0.3.0`（支持 Paseo `0.11–0.17`；安装过插件时自动同步刷新并重载）。如果使用了非默认 `--home`，请在守护进程中设置 `LAOSHI_HOME` 或在 Paseo「设置 → 插件 → `laoshi 需求`」填写安装根路径。
- **DeepSeek Harness（dsh）**：运行 `laoshi upgrade` 升级到 `0.3.0`，同步更新 `laoshi-dsh-plugin`（同时兼容 `0.2.2-alpha.2` 与 `0.2.2-rc.5+`），并默认随宿主开启托管看板（可通过 `--no-board` 关闭）。
- **摸高**：替换为本版本 Release 附带的 `laoshi-expert-0.3.0.zip`（或运行 `node adapters/mogao/make-expert.mjs` 重新生成）。

## 0.2.0 - 2026-11-21

正式版（npm `latest` 标签）：汇总 0.2.0-beta.1～beta.3 的全部功能（摸高适配器与专家包、Paseo 需求插件迁入、`laoshi migrate`、`laoshi permission`），并补充摸高版本自检、进程组清理、上下文控制、`laoshi diagnose` 脱敏诊断包与 Release 自动附带摸高专家包。安装：`npx -y @yiyi_zhang/laoshi@latest install --platform <平台>`。

### 使用者会看到的变化

- **诊断包（`laoshi diagnose <需求> [--out <目录>]`）**：一键导出已脱敏的排查目录（状态、流水线日志尾部、步骤结果、步骤输出与回调事件、脱敏配置与环境摘要），方便压缩后发给维护者定位问题。
- **摸高：启动后不再"去后台、有进展通知你"**：摸高上流水线在对话的命令里运行，对话一结束就停止。入口 skill 里启动后的说明改为摸高自己的一节（命令不会马上返回、不要结束这一轮对话、持续查看输出并转述）；命令输出也不再写"已在后台启动""进展会发回对话"，安静超过 3 分钟时再提醒一次"流水线仍在运行"。
- **摸高：结束一次运行时连它启动的进程一起结束**：每次 `aimax run` 单独成一个进程组，结束时整组结束，步骤里留下的服务、构建守护进程不再残留；收到 `done` 回调后留 2 秒等待完整输出，避免抢跑拿到不完整回复与用量。
- **步骤控制读入的内容量**：步骤提示词要求命令输出先过滤再看、不整包解压或列出依赖包、读源码先搜索定位（有的模型实际上下文只有十万 token 左右）；因上下文占满失败重做时，告诉新的 agent 换做法，从已写下的产物接着做。方案写明依赖相关结论的依据（命令和关键输出），方案审核照着重跑核实、每个结论只核实一次、`javap` 不看常量池和字节码。
- **摸高：专家要求的版本由命令自己保证**：专家里每条 laoshi 命令都带上它要求的版本（`LAOSHI_WANT_VERSION`），工作区装的不是这个版本时，命令先从 npm 镜像装上再执行；安装失败时不会在子脚本里重复尝试，更新平台设置失败时给出明确警告。
- **发布产物附带摸高专家包**：GitHub Release 除 `.tgz` 与 Windows 离线包外，同时附带该版本生成的 `laoshi-expert-0.2.0.zip`。

### 升级须知

- **摸高**：直接替换为本版本 Release 附带的 `laoshi-expert-0.2.0.zip`（或运行 `node adapters/mogao/make-expert.mjs` 生成），不要手工修改旧专家包里的版本号。
- **Paseo / dsh**：运行 `laoshi upgrade` 即可升级到 `0.2.0`（Paseo 需求插件会顺带更新）。

## 0.2.0-beta.3 - 2026-11-11

预发布版（npm 的 `beta` 标签，`latest` 仍是 0.1.1）：摸高的回调按平台文档的格式解析，步骤做完后靠 `done` 及时进入下一步，工具调用和用量能收到。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <平台>`。

### 使用者会看到的变化

- **摸高：回调按平台文档的格式解析**：工具调用（包在 `progress` 事件里）现在收得到，危险命令拦截和"最近活动"在摸高上开始生效；用量从 `usage` 字段读并计入缓存命中；`error` 回调也表示运行结束；上一版启动、这一版接着等的步骤也能靠 `done` 及时结束。

### 升级须知

- 摸高：专家包要换成这个版本生成的（入口 skill 里写着要装的版本），第一次使用时会装上 0.2.0-beta.3；用 `node -p "require('/data/workspace/.laoshi/npm/node_modules/@yiyi_zhang/laoshi/package.json').version"` 确认。

## 0.2.0-beta.2 - 2026-11-10

预发布版（npm 的 `beta` 标签，`latest` 仍是 0.1.1）：修复摸高上步骤做完要等很久才进入下一步的问题；新增不需要平台的命令行 agent 适配器、`laoshi migrate` 和随 laoshi 发布的 Paseo 需求插件。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <平台>`。

### 使用者会看到的变化

- **发起人**：状态文件和 `laoshi api list` 记下每个需求的发起人（`startedBy`，第一次运行时为谁运行，之后不改）。
- **使用者取平台给的身份**：平台提供使用者时（摸高的 `AIMAX_USER_NAME`）优先用它，`LAOSHI_USER` 仍然最优先；`laoshi doctor` 显示使用者从哪里来。
- **安装**：程序装在安装根的 `npm` 目录里时（摸高专家就这样安装），不再提示"需要设置环境变量 LAOSHI_HOME"。
- **命令行 agent（不需要平台）**（`laoshi install --platform cli`）：步骤 agent 是 Claude Code（`claude -p`）或 Codex（`codex exec`）的一次运行，追问和打断用会话续接，工具调用来自命令行的事件流（危险命令拦截照常工作）；进展用 `laoshi status` 查看。第一版，真实命令行上的验证待做。
- **摸高：步骤做完后马上进入下一步**：agent 做完但 `aimax run` 进程不退出时，以完整的输出或平台回调的 `done` 为准结束这一步，并结束残留的进程（之前要等到平台结束后台命令、再继续时才进入下一步）。
- **Paseo 的需求插件随 laoshi 发布**：`laoshi plugin install|status|remove`（从 paseo-req-kit 迁入，插件 id 改为 `laoshi`）；安装、升级时顺带更新插件。
- **`laoshi migrate`**：从 paseo-req-kit 1.x 迁移本机的配置、使用记录、需求索引和需求状态；默认只预览，`--apply` 执行，`--rollback` 回滚；旧目录不动。
- **文档**：新增《在摸高上使用》《只用命令行 agent》。

### 升级须知

- 摸高：专家包要按这个版本重新生成（`node adapters/mogao/make-expert.mjs`），入口 skill 第一次使用时会换上这个版本。
- Paseo：装过 paseo-req-kit 插件的，可以改装 laoshi 插件（`laoshi plugin install`），确认可用后用 `req plugin remove` 移除旧的。

## 0.2.0-beta.1 - 2026-11-07

预发布版（npm 的 `beta` 标签，`latest` 仍是 0.1.1）：支持摸高，用来在摸高沙箱里验证专家。安装：`npx -y @yiyi_zhang/laoshi@beta install --platform <平台>`。

### 使用者会看到的变化

- **支持摸高**（`laoshi install --platform mogao`）：每一步是摸高的一个独立 agent（`aimax run`），审批用摸高的人工审批，工具调用和用量来自摸高的进度回调。引擎在对话的命令里运行，进展显示在命令输出里；对话轮次结束打断的运行，下一轮用继续命令接着做。
- **摸高专家**：`node adapters/mogao/make-expert.mjs` 生成提交给摸高的专家（按摸高渲染的 skill 和介绍）；入口 skill 第一次使用时把 laoshi 装到工作区，并说明在摸高上命令会一直运行到停下、等待批准怎么回答、工具装在工作区。
- **安装根**：没有 `LAOSHI_HOME` 时，程序装在 `<安装根>/npm` 下就用这个安装根（每个对话轮次换机器的平台上不能依赖 `~`）。
- **`laoshi permission <需求> approve|deny [理由]`**：在对话里批准或拒绝步骤等待批准的操作，并接着运行（摸高上用）。
- **危险命令拦截**：读出凭据环境变量（如 `echo $XXX_TOKEN`、`printenv`）算作危险操作。

## 0.1.1 - 2026-11-05

在 npm 上的包名改为 **`@yiyi_zhang/laoshi`**：`laoshi` 这个名字在 npm 上不能使用，0.1.0 只发布到了 GitHub Release，没有发布到 npm。其余内容与 0.1.0 相同。

### 升级须知

- 安装命令：`npx -y @yiyi_zhang/laoshi@latest install --platform dsh|paseo`（内网加 `--registry=<镜像地址>`）。装好后的命令仍是 `laoshi`（别名 `req`），skill 仍是 `/laoshi` 等。
- 公司的 npm 镜像需要能同步 `@yiyi_zhang` 作用域下的包。
- 用 GitHub Release 上 0.1.0 的 `.tgz` 或离线包装过的机器，运行一次上面的安装命令即可换成 npm 上的版本。

## 0.1.0 - 2026-11-05

第一个正式版：paseo-req-kit 的需求开发体系，抽成不绑定平台的工具包，支持 Paseo 和 DeepSeek Harness。

### 使用者会看到的变化

- **新的名字和命令**：对话中的入口是 `/laoshi`、`/laoshi-setup`、`/laoshi-doctor`、`/laoshi-retro`；终端命令是 `laoshi`（`req` 是它的别名）。
- **支持 DeepSeek Harness（dsh）**：步骤 agent 作为子会话挂在发起的对话下，进展和结果发回对话；各角色可以各用一个 dsh 中的模型（`<提供方>/<模型>`，`dsh/chat-model` 用对话的模型）；`laoshi doctor` 列出可用的模型并逐个角色检查。
- **内置工作区和服务**：平台不提供时，laoshi 用 `git worktree` 为需求新建工作区，并按 `.laoshi/services.json` 启动、检查、停止项目的服务（每个工作区独立端口）。
- **一步安装**：`npx -y @yiyi_zhang/laoshi@latest install --platform dsh|paseo`；公司内网加 `--registry=<镜像地址>`；`laoshi upgrade` 升级或回退；`laoshi install --check`、`--uninstall`。Windows 上只用 cmd 和 Git Bash。
- **离线安装包**：完全没有 npm 源的机器，用 GitHub Release 上带 Windows 依赖的离线安装包，步骤见"内网安装与验证"。
- **文档站点**：https://yiyisf.github.io/laoshi/ ；`laoshi docs` 在本机打开和装的版本一致的文档（不需要外网）。
- **体检**：`laoshi doctor` 的"安装"一节检查 skill 是否已是这个版本的，并从 npm 源查询有没有新版本。
- **使用记录带上代码库和使用者**：使用记录、通知事件和 `laoshi api list` 中增加了代码库（目录、远程地址）和使用者（`LAOSHI_USER` 或安装级配置的 `user`）。

### 升级须知（从 paseo-req-kit）

- laoshi 和 paseo-req-kit 可以装在同一台机器上，互不覆盖：安装根是 `~/.laoshi`（只有 `~/.req-kit` 时读取它），项目配置是 `.laoshi.json`（`.requirement-pipeline.json` 继续被读取）。
- 状态文件升到第 2 版：第一次读到旧的状态文件时自动迁移，原文件留作 `.bak-v1`；正在运行的流水线只在内存中迁移。
- 配置中的 `paseoProfile`、`paseoServices` 改名为 `platformProfile`、`platformServices`，旧名继续有效。
- Paseo 的需求插件暂时仍由 paseo-req-kit 提供，计划在 0.1.0 之后迁入。
