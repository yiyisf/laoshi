# 系统盘点数据（`laoshi survey`）

系统盘点从历史缺陷看问题从哪里来。数据在安装根下，**不在业务仓库里**，也不进入 `laoshi diagnose` 的诊断包和使用统计。设计见 [system-survey.md](../docs/design/system-survey.md)。

## `<安装根>/survey/<仓库目录名>-<路径哈希>/`

| 文件 | 内容 | 写入 |
| --- | --- | --- |
| `fit.md` | 适配检查 | `check` |
| `survey.json` | 仓库、样本范围、一年的分界（`legacyDays`）、忽略的提交、各批盲标的缺陷（`trials`） | `import`、`trace`、`label` |
| `source/defects.json`、`source/requirements.json` | 导入的缺陷与需求原文 | `import` |
| `choices.json` | 人选定的修复提交：`{ "<编号>": { "repo", "hash" } }`，`null` 表示都不是 | 页面 |
| `traces.json` | 每条缺陷的修复提交、候选、可能的引入提交、需求、引入时期初值 | `trace`、页面 |
| `evidence/<编号>.json`、`.md` | 证据包：同一内容，前者给程序，后者给人看 | `trace`、页面 |
| `labels.jsonl` | 每一次回答，只追加 | `label`、`confirm` |
| `defects.tsv`、`report.md`、`summary-share.md` | 结论表、完整汇总、只含数字的汇总 | `report` |

编号中有 Windows 不允许的字符时，证据包的文件名会替换这些字符并加上哈希。

### `labels.jsonl`

每行一次回答。读取时跳过不完整的行。人的回答以最后一次为准；人没有回答过的，才用模型的。

| 字段 | 人（`who: "human"`） | 模型（`who: "model"`） |
| --- | --- | --- |
| `id`、`at` | 缺陷编号、时间 | 同左 |
| 哪一次 | `stage`：`blind`（没看到模型答案）/ `confirm` | `pass`：`1` / `2` |
| 回答 | `answers`：`Q0`～`Q5` 各为 `是` / `否` / `无法判断` | `replies`：每题 `answer`、`cite`、`reason`；`void` 是作废的原因，`unasked` 是没有问的原因 |
| 其他 | `era`、`exposedBy`、`catchAt`、`note`、`verdicts` | `prompt`（问法的哈希）、`evidence`（证据包的哈希）、`model`、`seconds` |

- 不记录回答者和引入者的姓名。
- 来源不保存，每次由程序从六个答案算出（`engine/src/survey/questions.ts` 的 `classify`），调整顺序后重新汇总即可。
- 模型的回答只在 `evidence` 与当前证据包一致时有效，并且要有两遍；两遍不同的题记为 `无法判断`。
- 平台故障不写入任何行，重新运行会补上。

## `defects.tsv`

默认只在上面的目录里。`laoshi survey report --to-repo` 显示全部内容并得到确认后，才写到业务仓库的 `.laoshi/system/defects.tsv`，不自动提交。只有结论，没有原文、引用和人名。

| 列 | 取值 |
| --- | --- |
| `id` | 缺陷编号 |
| `found` | 发现的年月 |
| `module` | 模块，可空 |
| `source` | `需求遗漏` `影响旧功能` `特殊条件` `实现错误` `环境或发布` `历史逻辑缺陷` `无法判断` `非本系统缺陷` |
| `also` | 同时成立的其他原因，用 `；` 分隔 |
| `era` | `近期变更` `历史遗留` `无法判断` |
| `exposed_by` | `新变更触发` `数据或用量变化` `新的使用方式` `一直存在、现在才发现` `不清楚`，可空 |
| `catch_at` | `说清` `看影响` `开发与证明` `上线与观察` `梳理现有规则`，可空 |
| `fix`、`introduced` | 提交号前 10 位；`fix` 可以有多个，用空格分隔；都可空 |
| `trust` | `已确认`（人回答的）/ `推断`（只有模型回答） |
