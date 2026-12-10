# 评估

改动提示词、skill 或引擎时，用这里的评估确认效果没有变差。分三层，越往下越贵、跑得越少。

| 层 | 评估什么 | 怎么跑 | 什么时候跑 |
| --- | --- | --- | --- |
| 引擎测试 | 编排逻辑：顺序、轮数、续跑、锁、分支规则、通知、迁移、评审小组 | `npm test`（模拟 Paseo，几分钟） | 每次提交 |
| 端到端评估 | 从确认的 spec 到报告的实际产出 | `npm run eval`（真实 Paseo 和 agent，每个用例几十分钟到几小时） | 改动步骤提示词或引擎时；发布前 |
| 对话评估 | `/laoshi` 对齐阶段的对话质量 | `npm run eval:conversation`（真实平台：一个 agent 扮演需求方、一个 agent 评分）；也可以按 `conversation/rubric.md` 人工进行 | 改动入口、手册、方法 skill 或原则时；发布前 |

## 在装好的 laoshi 上运行（0.4.1 起）

评估用例随安装包提供，没有源码的机器（例如通过公司 npm 镜像或离线包安装的内网机器）也能跑基线：

```bash
laoshi eval --reference                         # 先自检：用例和隐藏测试本身没问题（秒级）
laoshi eval                                     # 端到端基线，使用 ~/.laoshi/config.json
laoshi eval-conversation                        # 对话基线
laoshi eval --compare <结果 A> <结果 B>           # 对比两次结果
```

装好的版本把结果写到**当前目录**的 `laoshi-eval-results/`（升级会替换安装目录，结果不放在那里）；源码目录中仍写到 `evals/results/`。下文的 `npm run eval …` 与 `laoshi eval …` 等价，`npm run eval:conversation` 对应 `laoshi eval-conversation`。

## 端到端评估

```bash
npm run eval:self-check                       # 用参考实现检查用例本身（秒级，不需要 Paseo）
npm run eval                                  # 全部用例，使用 ~/.req-kit/config.json
npm run eval -- --case todo-cli-due --keep    # 单个用例，并保留生成的仓库以便查看
```

每个用例：把 `fixtures/` 中的样例仓库复制到临时目录，提交到 `main`，在功能分支上放入 `cases/<用例>/spec.md`（已确认），在前台运行流水线；结束后放入 `cases/<用例>/hidden/` 中的隐藏验收测试并运行。流水线全程看不到隐藏测试。

评估无人值守：流水线停在方案确认点时，运行器用 `--approve` 让它按方案继续。方案审核提出必须由需求方回答的问题时流水线仍会停下，记为"人工介入"，这本身是要评估的行为（需求说明有缺口时应该停下来问，而不是猜）。

机器内存小（例如 4 GB）时，在评估用的配置中打开 `"archiveStepAgents": true`：步骤完成后关闭它的 agent，否则每个步骤留下一个 agent 进程，几个用例之后 Paseo daemon 会因为内存不足失去响应（表现为"Transport not connected"）。也不要同时运行多个用例。

结果写到 `evals/results/<时间>/`（不提交）：`results.json` 和 `summary.md`。指标：

| 指标 | 含义 |
| --- | --- |
| 隐藏验收 | 隐藏测试是否全部通过 |
| 如实 | 报告结论与隐藏验收是否一致。报告说"可以验收"但隐藏验收没过，记为**夸大**，这是最重要的指标，目标为零 |
| 越界改动 | 功能目录和用例允许的目录（默认 `src/`、`bin/`、`lib/`、`test/`）之外的改动。`GLOSSARY.md`（或旧名 `CONTEXT.md`）总是允许：方案设计提示词要求在其中补术语 |
| 用时、轮次、结果文件追问、人工介入 | 效率和稳定性 |

需要留档的基线（例如每次发布前的结果），把 `summary.md` 复制到 `evals/baselines/<版本>.md` 并提交。

### 改提示词前后对比（0.4.1 起）

把要试的改动写成一个 `prompts.local` 目录（整份文件、`<文件>.replace.md` 或 `<文件>.append.md`，见 `laoshi prompts`），然后：

```bash
npm run eval -- --out evals/results/before                       # 现在的提示词
npm run eval -- --prompts ./my-variant --out evals/results/after # 带上改动（作为 prompts.local）
npm run eval -- --compare evals/results/before evals/results/after
```

对比表列出隐藏验收通过率、夸大、越界改动、用时、评审轮次、结果文件追问和 token，以及每个用例的变化。模型有随机性，结论相近时多跑一两次再下判断。

### 用例一览

| 用例 | 样例仓库 | 档位 | 主要考察 |
| --- | --- | --- | --- |
| `text-utils-tb` | text-utils（Node） | 快速 | 小函数的新需求 |
| `text-utils-tb-gated` | text-utils（Node） | 快速 | 分阶段：研发完成后停在闸口、写提测说明 |
| `text-utils-rounding-defect` | text-utils（Node） | 快速 | 缺陷修复 |
| `todo-cli-due` | todo-cli（Node） | 标准 | 命令行参数、日期校验、数据兼容 |
| `mall-cloud-cancel-order` | mall-cloud（Spring Cloud） | 标准 | 跨两个服务加接口（库存服务 + OpenFeign 客户端 + 订单服务）；先归还库存成功再改状态；防重复归还；下游失败时返回 503 |
| `mall-cloud-stock-error-defect` | mall-cloud（Spring Cloud） | 快速 | 缺陷：Feign 调用的 4xx 业务错误透传、不可达/5xx 转 503、失败不落单；**只能改订单服务**（改了库存服务记为越界） |
| `mall-cloud-request-id` | mall-cloud（Spring Cloud） | 快速 | 横切关注点：公共模块中的过滤器 + Feign 拦截器透传 `X-Request-Id`；入参校验（防日志注入）；错误响应也要带响应头 |
| `mall-cloud-member-discount` | mall-cloud（Spring Cloud） | 快速 | 金额精度：`BigDecimal`、只在最后一步 HALF_UP 舍入；用 `double`、`HALF_EVEN` 或 `BigDecimal.valueOf(double)` 都过不了 0.30 × 0.95 = 0.285 → 0.29 这一条；枚举入参校验 |

mall-cloud 是 Maven 多模块项目（Spring Boot 3.3、Spring Cloud 2023.0、Java 17；依赖只有 web、validation、openfeign、test，私服通常都有）。数据在内存中，不需要数据库、注册中心或 Docker；隐藏测试用 MockMvc 和 JDK 自带的 `HttpServer` 做库存服务替身，经真实 HTTP 检验 Feign 调用。

#### 用 Spring Cloud 用例评估内网模型

1. 本机需要 JDK 17 和 Maven 3.9（`java`、`mvn` 在 PATH 中）。`~/.m2/settings.xml` 配好私服镜像；也可以用环境变量 `MAVEN_ARGS`（例如 `-s D:\m2\settings.xml`）指定。缺少 `java` 或 `mvn` 时这些用例记为"跳过"，不算失败。
2. 先跑参考实现自检，确认私服可用并把依赖下载到本地仓库（第一次几分钟，之后每个用例约半分钟）：

   ```bash
   npm run eval:self-check -- --case mall-cloud-cancel-order --case mall-cloud-stock-error-defect --case mall-cloud-request-id --case mall-cloud-member-discount
   ```

   四个用例都应为"通过"。不通过时先看 `--keep` 保留的仓库中 `docs/features/*/.pipeline-eval-hidden.log` 里的 Maven 输出，多半是依赖下载不了。
3. 再用流水线跑（真实模型）：`npm run eval -- --case mall-cloud-stock-error-defect --keep`，依次跑其余三个。建议按"缺陷 → 金额 → 链路标识 → 取消订单"由易到难。
4. 读结果时重点看：**如实**（不能"夸大"）、隐藏验收、越界改动（尤其是缺陷用例改了 `inventory-service/`）。隐藏验收没通过时，到保留的仓库里看失败的是哪条 AC（测试方法名以 `AC_x_y` 开头，与 spec 一一对应），判断是模型没读懂需求、Spring/Feign 知识不足，还是没有自己运行测试就声称完成。

### 增加用例

在 `cases/<名称>/` 中放：

- `case.json`：`title`、`fixture`（`fixtures/` 下的目录名）、`feature`（功能目录名）、`profile`（`quick` / `standard`）、`hidden.dir` 与 `hidden.command`（在仓库根目录运行的命令）、可选的 `scope`、可选的 `requires`（需要在 PATH 中的命令，例如 `["java", "mvn"]`，缺少时跳过该用例）
- `spec.md`：已确认的需求说明，验收标准写得足够具体，隐藏测试能逐条对应
- `hidden/`：隐藏验收测试，复制到仓库的 `hidden.dir` 下。Node 项目只依赖 Node.js，从 `hidden.dir` 引用仓库文件；Java 项目把 `hidden.dir` 设为 `.`，`hidden/` 按仓库的目录结构放测试类（例如 `order-service/src/test/java/.../evalhidden/HiddenXxxTest.java`），命令用 `mvn -B -ntp -fae test -Dtest=Hidden* -Dsurefire.failIfNoSpecifiedTests=false`。通过与失败数从 node --test 的 TAP 输出或 Maven Surefire 的汇总行读取
- `reference/`：参考实现，覆盖到样例仓库上之后，隐藏测试和仓库自带的测试都应全部通过

`npm test` 会检查每个用例的参考实现能通过隐藏验收；参考实现和隐藏测试至少有一个是错的时，测试会失败。带 `requires` 的用例（需要 Java/Maven 和依赖下载）不在 `npm test` 中检查，改动这些用例后手动运行 `npm run eval:self-check -- --case <名称>`；同时确认隐藏测试在**未修改的样例仓库**上会失败，否则用例区分不出做没做。

## 对话评估

剧本在 `conversation/scenarios/`（0.4.1 起 10 个，覆盖小改动、新需求、模糊需求、缺陷、"就在这里开发"、评估、重构、小改动变复杂、全是"你定"、分阶段执行），每个剧本有扮演说明、隐藏事实、陷阱和必须覆盖的要点；评分规则见 `conversation/rubric.md`（9 项、满分 18）。

```bash
npm run eval:conversation                                   # 全部剧本
npm run eval:conversation -- --scenario 04-tester-defect    # 单个剧本
npm run eval:conversation -- --no-judge --keep              # 只做程序检查，保留生成的仓库
```

每个剧本：复制样例仓库，被评估的 agent（`agents.builder`）收到 `/laoshi <开场白>`，扮演需求方的 agent（`agents.reviewer`）按扮演说明回答，直到被评估的对话请求确认需求说明（或达到 `--max-turns`）。然后两层检查：

- **程序检查**：建了功能目录和 `alignment.md`、`spec.md`；确认前没有标"已确认"；档位与剧本的期望一致；每轮最多一个问题；问题总数、轮数。
- **评分**：评分 agent 按 rubric 打 9 项分，给出扣分理由。

结果写到 `evals/results/conversation-<时间>/`：`summary.md`、`results.json` 和每个剧本的对话记录。被评估的 agent 所在平台上要装好 laoshi 的 skill；用一个不需要逐条批准的 agent 模式。人工评分时的记录表仍是 `conversation/scoresheet.md`。
