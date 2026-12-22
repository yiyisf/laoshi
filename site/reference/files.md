# 功能目录与运行时文件

一个需求的所有产物都在仓库的 `docs/features/<日期>-<英文短名>/` 中，随代码一起提交，合并后在主干上也能查。运行时的状态和日志在其中的 `.pipeline/` 里，不提交。

## 功能目录

```text
docs/features/20261012-sms-login/
├── spec.md              需求说明（需求方确认的版本）
├── alignment.md         访谈记录
├── spec-review.md       确认前的独立审阅
├── design.md            方案（缺陷另有 diagnosis.md，评估写 assessment.md）
├── preview.md           确认预览；界面改动另有 prototype/
├── design-review.md     方案审核
├── implementation.md    实现记录
├── code-review.md       代码评审与处理记录（含人工评审）
├── handoff.md           提测说明
├── verification.md      功能验证与复验
├── report.md            完成报告
├── acceptance.md        验收记录
├── decisions.tsv        过程中的决定（需要确认的会列进报告）
├── changes.md           需求变更记录
├── lessons.tsv          可以变成项目规则的问题
├── progress.md          每一步的时间线
└── .pipeline/           运行状态、结果文件、日志（不提交）
```

## 记录文件

- **决策记录** `decisions.tsv`：各步骤把不显而易见的选择（假设、取舍、偏离方案、驳回的评审意见、决定不修的问题）各记一行。会影响结果的标为 `needs_human=yes`，完成报告把它们列入"需要你确认的决定"。
- **变更记录** `changes.md`：每次修改需求（包括方案审核提出问题、验收发现问题）记一节，spec 头部的"版本"随之加 1。
- **验收记录** `acceptance.md`：由 `/laoshi` 的验收手册写，逐条记录验收结果和结论。

各文件的格式见[功能目录中的文件](./contracts/feature-files)。

## 运行时文件

运行时的文件都在功能目录下的 `.pipeline/` 中，不会被提交：

- `state.json`：当前状态、档位、工作分支、每个步骤的 agent ID 和结果、历次尝试的记录
- `results/<步骤>.json`：每个步骤的结果文件
- `pipeline.log`：运行日志，包括使用了哪些配置文件、发出的每一条通知和每次自动重试

### 用时与用量

每个步骤记录 agent 的起止时间和 agent 报告的 token 用量、费用（有的 agent 不报告）。查看进度（`laoshi status`）、需求总览（`laoshi list`）和完成报告都会显示合计。评审小组的成员并行运行，所以"agent 合计用时"可能比实际经过的时间长。

需求总览（`laoshi list`）现场生成，不提交到仓库，避免各分支合并时冲突。
