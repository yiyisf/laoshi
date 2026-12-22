# 配置模型

流水线有两个主要角色：**builder** 负责方案、实现、修复和报告，**reviewer** 负责审核、评审和验证。建议两者用不同厂商的模型，互相检查。

各角色用的模型写在 `~/.laoshi/config.json` 的 `agents` 中，团队配置和项目的 `.laoshi.json` 可以覆盖。写法因平台而异。

## Paseo

最简单的方式是运行：

```sh
laoshi configure          # 逐项选择
laoshi configure --auto   # 按推荐选好：两个不同厂商的模型分别做 builder 和 reviewer，都用免确认模式
```

### 推荐：引用 Paseo 的 agent profile

在 Paseo 的 设置 → 本机 → Agents → Agent profiles 中建好"实现""评审"等 profile，配置中只写名称。之后换模型只需在 Paseo 中改 profile：

```json
"agents": {
  "builder":  { "platformProfile": "实现" },
  "reviewer": { "platformProfile": "评审" }
}
```

### 直接写设置

| 字段 | 含义 |
| --- | --- |
| `provider` | `<Paseo 中的 provider ID>/<模型 ID>`，只在第一个 `/` 处拆分 |
| `modeId` | agent 的模式。**必须选不会停下来等待批准的模式**；没有模式的 agent 不写 |
| `featureValues` | agent 的功能开关，目前只有 OpenCode 需要 |
| `thinkingOptionId` | 可选，思考强度 |

| agent | `provider` 写法 | 无人值守的设置 |
| --- | --- | --- |
| Claude Code | `claude/<模型 ID>` | `"modeId": "bypassPermissions"` |
| Codex | `codex/<模型 ID>` | `"modeId": "full-access"` |
| OpenCode | `opencode/<上游>/<模型 ID>` | `"modeId": "build"` 加 `"featureValues": { "auto_accept": true }` |
| Pi | `pi/<上游>/<模型 ID>` | 不写 `modeId` |

## DeepSeek Harness

`provider` 写成 `<dsh 的提供方>/<模型>`，这个角色的步骤就用它；`thinkingOptionId` 是推理强度。`dsh/chat-model` 表示用对话的模型（安装时的默认值）：

```json
"agents": {
  "builder":  { "provider": "dsh/chat-model" },
  "reviewer": { "provider": "deepseek/deepseek-reasoner", "thinkingOptionId": "high" }
}
```

`laoshi doctor` 会列出 dsh 中可用的模型，并逐个角色检查；写错模型名时显示 ✗ 并列出可用的模型。

## 摸高

各角色默认都用对话的模型（`mogao/chat-model`），一般不用改。

## 更多

- **备用模型**：主模型报错或额度用完时自动换用，见[可靠性与自动恢复](/customize/reliability#备用模型)。
- **按步骤选模型**：例如报告用便宜的模型、评审用强的模型，见[用量、预算与统计](/customize/usage#按步骤选模型)。
- **评审小组**：几个不同厂商的模型并行评审，见[评审与方案确认](/customize/review#评审小组)。
