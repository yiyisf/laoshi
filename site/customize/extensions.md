# 流程扩展

主流程的步骤不能删除或替换，但可以在它们前后挂上团队自己的步骤：脚本检查、AI 任务、人工确认，或者把各阶段登记到公司平台。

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
| `kind` | `mcp`：由程序直接调用公司平台的 MCP 工具，不经过模型；`script`：运行一条命令（Windows 上用 `cmd.exe`），输出记在 `.pipeline/extensions/<id>.log`；`ai`：起一个 agent 按 `skill` 和/或 `prompt` 做事；`human`：流程停下，等人用"确认"（`req approve`）后继续，和方案确认点一样出现在"等你处理"里 |
| `after` / `before` | 挂在哪个步骤之后或之前，二选一。`after`：`align`（需求对齐完成、开发开始时）、`design`、`design_review`、`implement`、`code_review`、`handoff`、`verify`、`report`；`before`：`design`、`implement`、`code_review`、`handoff`、`verify`、`report` |
| `during` | 只能写 `align`，代替 `after`：由对话在需求对齐时做，只用于 `ai`。对话没做时，流水线开始后会补做 |
| `record` | 把这个阶段登记到公司平台，见下文 |
| `review` | `true` 表示这是一项**检查**：发现问题时交给修复步骤修复，然后再检查一次，最多修复 `maxRounds`（默认 2，1～5）轮。脚本退出码非 0 即视为有问题，输出的最后 40 行交给修复步骤；AI 检查按提示写结果文件（`verdict` 和 `findings`）。只能放在有代码可修的位置：`after` 为 `implement`、`code_review`，或 `before` 为 `code_review`、`handoff` |
| `when` | 执行条件，不满足时跳过并记录原因。`paths`：改动的文件（写代码之前是方案列出的文件）匹配其中任一模式时才执行，支持 `**`、`*`、`?`；`uiChange`：`true` 只在方案说改界面时执行，`false` 反之 |
| `profiles` / `types` | 只在这些档位（`quick`、`standard`）或需求类型（`feature`、`defect`、`refactor`、`assessment`）中执行 |
| `onFailure` | `fail`（默认）：扩展失败或检查修完仍不通过时停止流水线；`warn`：记一条流程偏离（审计）后继续；`later`：先继续，后面的阶段再试，只用于设置了 `record` 的扩展。停止后再继续流程，会重新执行这个扩展。`human` 不适用 |
| `who` / `instructions` | `human` 专用：谁来确认、确认什么，出现在通知和"等你处理"里 |

**预览实际会走的流程**：`laoshi flow show [--type defect] [--profile quick]` 按这台机器和这个项目的配置列出步骤顺序，标出扩展、执行条件和停下等人的地方。需求详情页的"流程扩展"一栏显示每个扩展的结果（通过、未通过、跳过及原因、等待人工确认）。`laoshi doctor` 会检查扩展配置。

## 把各阶段登记到公司平台

有合规要求时，可以让流程在指定阶段到公司平台登记，并记下平台返回的编号。下面的例子在三个阶段各登记一次。

先在**本机或团队配置**中写平台的 MCP 服务。凭据用环境变量，不要直接写在文件里：

```json
{
  "mcpServers": {
    "gxp": { "url": "https://gxp.example.com/mcp", "headers": { "Authorization": "Bearer ${GXP_TOKEN}" } }
  }
}
```

本机命令形式的服务写 `"command"`、`"args"`、`"env"`。`mcpServers` 写在项目的 `.laoshi.json` 中会被忽略。

再写扩展，可以放在团队配置或项目的 `.laoshi.json` 中：

```json
{
  "extensions": [
    { "id": "req-reg", "title": "需求登记", "during": "align", "kind": "ai", "skill": "skills/company-req", "record": true },
    { "id": "dev-reg", "title": "开发登记", "after": "implement", "kind": "script", "command": "gxp-cli dev --context \"$LAOSHI_CONTEXT_FILE\"", "record": { "id": "data.no", "url": "data.link" }, "onFailure": "later" },
    { "id": "test-reg", "title": "测试登记", "after": "verify", "kind": "mcp", "server": "gxp", "tool": "create_test_record",
      "arguments": { "title": "{requirement.title}", "commit": "{code.commit}", "result": "{results.verify.result}", "parent": "{records.dev-reg.id}", "report": "{file:verification.md}", "key": "{key}" },
      "record": { "id": "data.no" }, "onFailure": "later" }
  ]
}
```

三种接入方式怎么选：

| 平台提供 | 用 | 说明 |
| --- | --- | --- |
| MCP 服务 | `mcp` | 首选。参数由程序填，每次都一样，不消耗 token |
| 命令行或 HTTP 接口 | `script` | 需求、提交和各步骤的结论在 `LAOSHI_CONTEXT_FILE` 指向的 JSON 文件里（Windows 上写 `%LAOSHI_CONTEXT_FILE%`） |
| 一份 skill，或要在网页上操作 | `ai` | 由 agent 按 skill 登记，再交回平台返回的编号 |

**`record`** 说明平台的回应里哪个是编号：

- `id`、`url`、`summary`：JSON 中的位置，如 `data.no`；写 `true` 时取 `id`、`url`、`summary`。
- `pattern`：回应是普通文字时，用正则表达式取编号，如 `"单号：(\\S+)"`。
- `ai` 类型写 `true` 即可。

`mcp` 的参数可以用 `{requirement.title}` 这样的字段、`{records.<扩展 id>.id}`（前面阶段的编号）和 `{file:spec.md}`（功能目录中文件的内容）。全部字段见 [contracts/stage-record.md](https://github.com/yiyisf/laoshi/blob/main/contracts/stage-record.md)。

**在哪里看**：功能目录的 `stage-records.md`（随代码提交）、完成报告的附录、需求详情的"流程扩展"一栏。

**平台不可用时**：`later` 会让流程继续，并在写提测说明、验证、写报告之前和流程结束时再试。到最后仍没有成功的，通知和报告里会写明；平台恢复后运行 `laoshi sync <需求>` 补登记。`ai` 类型只在写报告之前再试一次，`laoshi sync` 不能补。

**重复登记**：已经拿到编号的不会再登记。如果平台收到了请求、但回应丢了，laoshi 会再提交一次；把 `{key}` 传给平台，平台就能认出是同一条。需求说明改过以后重新开发，会作为新的一条登记。

配置后运行 `laoshi doctor`：它会连接用到的 MCP 服务，检查工具和必填参数，不会真的登记。
