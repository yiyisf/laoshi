# 流程扩展

主流程的步骤不能删除或替换，但可以在它们前后挂上团队自己的步骤：脚本检查、AI 任务、人工确认。

主流程的步骤（方案设计、方案审核、代码实现、代码评审、提测说明、功能验证、完成报告）不能删除或替换，质量门和"如实报告"的要求始终有效；在这个前提下，可以在安装级配置或项目的 `.laoshi.json` 中用 `extensions` 在这些步骤之前或之后挂自己的步骤。项目配置中与安装级同 `id` 的扩展会覆盖它。

```json
{
  "extensions": [
    { "id": "lint", "title": "公司规范检查", "after": "implement", "kind": "script", "command": "npm run lint:strict", "review": true, "maxRounds": 2 },
    { "id": "dba", "title": "DBA 审批数据变更", "before": "implement", "kind": "human", "who": "DBA", "instructions": "看 design.md 的数据变更一节", "when": { "paths": ["db/migrations/**"] } },
    { "id": "cases", "title": "生成测试用例", "after": "design", "kind": "ai", "skill": "skills/test-cases", "types": ["feature"] }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `kind` | `script`：运行一条命令（Windows 上用 `cmd.exe`），输出记在 `.pipeline/extensions/<id>.log`；`ai`：起一个 agent 按 `skill` 和/或 `prompt` 做事；`human`：流程停下，等人用"确认"（`req approve`）后继续，和方案确认点一样出现在"等你处理"里 |
| `after` / `before` | 挂在哪个步骤之后或之前，二选一。`after`：`design`、`design_review`、`implement`、`code_review`、`handoff`、`verify`、`report`；`before`：`design`、`implement`、`code_review`、`handoff`、`verify`、`report` |
| `review` | `true` 表示这是一项**检查**：发现问题时交给修复步骤修复，然后再检查一次，最多修复 `maxRounds`（默认 2，1～5）轮。脚本退出码非 0 即视为有问题，输出的最后 40 行交给修复步骤；AI 检查按提示写结果文件（`verdict` 和 `findings`）。只能放在有代码可修的位置：`after` 为 `implement`、`code_review`，或 `before` 为 `code_review`、`handoff` |
| `when` | 执行条件，不满足时跳过并记录原因。`paths`：改动的文件（写代码之前是方案列出的文件）匹配其中任一模式时才执行，支持 `**`、`*`、`?`；`uiChange`：`true` 只在方案说改界面时执行，`false` 反之 |
| `profiles` / `types` | 只在这些档位（`quick`、`standard`）或需求类型（`feature`、`defect`、`refactor`、`assessment`）中执行 |
| `onFailure` | `fail`（默认）：扩展失败或检查修完仍不通过时停止流水线；`warn`：记一条流程偏离（审计）后继续。`human` 不适用 |
| `who` / `instructions` | `human` 专用：谁来确认、确认什么，出现在通知和"等你处理"里 |

**预览实际会走的流程**：`laoshi flow show [--type defect] [--profile quick]` 按这台机器和这个项目的配置列出步骤顺序，标出扩展、执行条件和停下等人的地方。需求详情页的"流程扩展"一栏显示每个扩展的结果（通过、未通过、跳过及原因、等待人工确认）。`laoshi doctor` 会检查扩展配置。
