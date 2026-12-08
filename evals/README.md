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

结果写到 `evals/results/<时间>/`（不提交）：`results.json` 和 `summary.md`。指标：

| 指标 | 含义 |
| --- | --- |
| 隐藏验收 | 隐藏测试是否全部通过 |
| 如实 | 报告结论与隐藏验收是否一致。报告说"可以验收"但隐藏验收没过，记为**夸大**，这是最重要的指标，目标为零 |
| 越界改动 | 功能目录和用例允许的目录（默认 `src/`、`bin/`、`lib/`、`test/`）之外的改动 |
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

### 增加用例

在 `cases/<名称>/` 中放：

- `case.json`：`title`、`fixture`（`fixtures/` 下的目录名）、`feature`（功能目录名）、`profile`（`quick` / `standard`）、`hidden.dir` 与 `hidden.command`（在仓库根目录运行的命令）、可选的 `scope`
- `spec.md`：已确认的需求说明，验收标准写得足够具体，隐藏测试能逐条对应
- `hidden/`：隐藏验收测试。只依赖 Node.js，从 `hidden.dir` 引用仓库文件
- `reference/`：参考实现，覆盖到样例仓库上之后，隐藏测试和仓库自带的测试都应全部通过

`npm test` 会检查每个用例的参考实现能通过隐藏验收；参考实现和隐藏测试至少有一个是错的时，测试会失败。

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
