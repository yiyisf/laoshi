# 阶段登记

流程扩展设置了 `record` 时，把一个阶段登记到公司平台，并记下平台返回的编号。为什么这样设计见 [ADR 0011](../docs/adr/0011-stage-records.md)，怎么配置见使用文档的"流程扩展"。

编号只取自平台的回应。没有编号就是"没有登记成功"，不会当作完成。

## 状态文件中的 `records`

`state.json` 的可选字段（0.5.0 起），每个登记标识一项，跨尝试保留：

| 字段 | 含义 |
| --- | --- |
| `id`、`title` | 扩展的 `id` 和标题 |
| `stage` | 位置，例如 `after verify`、`during align` |
| `key` | 登记标识。同一件事重复提交时不变，平台可以用它去重：对齐阶段按需求说明的内容，其他阶段按第几次尝试 |
| `attempt`、`specVersion`、`commit` | 第几次尝试、需求说明的版本、阶段结束时的提交 |
| `status` | `recorded` 或 `pending`（还没有登记成功） |
| `ref`、`url`、`summary` | 平台返回的编号、链接、说明；未登记时为 null |
| `at`、`tries`、`error` | 最近一次的时间、试了几次、没有成功的原因 |
| `receipt` | 可选。编号来自对话写的凭证时，凭证内容的摘要值 |

## `stage-records.md`

功能目录中的汇总表，由流水线生成并提交，不要手工修改。

## 上下文文件

`.pipeline/extensions/<id>.<a尝试次数 或 s摘要>.json`，阶段结束时写一次；补登记时用原来的内容。脚本从环境变量 `LAOSHI_CONTEXT_FILE` 得到它的路径，`mcp` 扩展的参数可以用 `{字段}` 引用：

| 字段 | 含义 |
| --- | --- |
| `schema` | `1` |
| `key`、`at` | 登记标识（脚本也可以用环境变量 `LAOSHI_RECORD_KEY`）、时间 |
| `stage`、`stageName`、`position` | 阶段的代号、中文名、之前/之后/期间 |
| `extension` | `id`、`title` |
| `requirement` | `key`、`name`、`title`、`type`、`profile`、`specVersion`、`attempt`、`featureDir`、`repo`、`project` |
| `user` | 发起人 |
| `code` | `branch`、`baseCommit`、`commit`、`remote` |
| `results` | `designReview`、`designReviewSkipped`（没有单独审核方案的原因）、`codeReview`、`qualityGate`、`verify`、`report`：各步骤的结论，还没有做到时为 null |
| `documents` | 已有文档的绝对路径：`alignment`、`spec`、`design`、`designReview`、`implementation`、`codeReview`、`handoff`、`verification`、`report` |
| `cards` | 外部系统中的卡片：`<集成名称>.id`、`.url` |
| `records` | 前面阶段的登记：`<扩展 id>.id`、`.url` |

## 登记凭证

AI 扩展写到提示中指定的文件；对齐期间由对话来做的，写到 `<功能目录>/records/<扩展 id>.json`，随需求提交：

```json
{ "record": { "id": "平台返回的编号", "url": "可选", "summary": "可选" } }
```

没有登记成功时写 `{ "error": "原因" }`。没有设置 `record` 的对齐扩展写 `{ "done": "做了什么" }`。
