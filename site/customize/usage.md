# 用量、预算与统计

控制 token 花费、选择每一步用的模型，并统计交付周期、返工和用量。

## 额度提醒

开始前，流水线读取 Paseo 的用量信息（需要 Paseo 能读到对应 agent 的订阅用量）。所用 agent 的某个额度窗口用到 `quotaWarnPercent`（默认 85）以上时，在对话里提醒一次，流水线照常进行；用完时遇到限流会自动等待重试。设为 0 关闭提醒。

## token 预算和用时估算

内网模型通常不报金额，所以按 token（输入 + 输出）计：

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `budget.tokens` | `null`（不限） | 一个需求所有步骤、所有尝试合计最多用多少 tokens，例如 `3000000`。每个新步骤开始前检查：用完时，已完成的步骤都保留，流水线在下一步开始前停下（状态"已中断"，停下原因 `budget`），请对话问需求方是否继续；继续（`laoshi resume` 或在对话里说"继续开发"）会再给一份同样多的预算 |
| `budget.warnPercent` | 80 | 用到预算的这个比例时在对话里告知一次（不停），同时发 `milestone` 外部通知 |

写在本机、团队或项目配置中都可以，例如 `"budget": { "tokens": 3000000 }`。还没有数据时，先不设预算跑几个需求，用 `laoshi stats` 的"token 花在哪"看每个需求的中位数，再按它的两三倍设。

agent 不报告 token 用量时（有些模型或接入方式不报告），预算不会起作用：设了预算的需求在第一个步骤结束后会在对话里说明一次，流水线照常继续；`laoshi doctor` 也会检查本机最近的需求有没有用量数据。

用时估算不用配置：本机已完成的同档位需求有 3 个以上时，开始开发的回复里写出"agent 合计用时和 token 的中位数"作为参考；`laoshi status` 和插件的需求页面显示"预计还要约多久"（按中位数减去已用的 agent 时间，不含等人的时间），超过中位数时如实说"已超过通常的用时"。

## 按步骤选模型

`agents` 按角色（builder、reviewer）选 agent。0.4.1 起可以再用 `stepAgents` 给个别步骤单独指定，其余步骤照旧按角色。常见做法是完成报告、提测说明这类写文字的步骤用便宜一些的模型，方案设计和评审用强的模型：

```json
"stepAgents": {
  "report": { "provider": "claude/<便宜的模型 ID>", "modeId": "bypassPermissions" },
  "handoff": { "provider": "claude/<便宜的模型 ID>", "modeId": "bypassPermissions" }
}
```

- 可以指定的步骤：`spec_review`、`design`、`design_review`、`design_revise`、`implement`、`code_review`、`review_fix`、`handoff`、`service_start`、`verify`、`defect_fix`、`reverify`、`report`。评审小组成员和方案提案有各自的设置。
- 和 `agents` 一样，可以写在 `platform.<平台>.stepAgents` 中按平台区分；Paseo 上也可以写 `platformProfile`。
- 优先级：`stepAgents` > `phases.verify.agents`（测试验证阶段按角色）> `agents`。组织策略的模型白名单同样检查 `stepAgents`。

## 使用统计

每次流水线运行结束时，引擎在本机的 `~/.laoshi/usage/runs.jsonl` 追加一条记录：各步骤的用时和用量、质量门、评审和缺陷轮数、结束时的状态（格式见 [使用记录](/reference/contracts/usage-record)）。只记在本机，不记需求内容和代码，也不会自动发往任何地方。

- `laoshi stats`：最近 30 天的统计（`--since 2w`、`--since 2026-10-01`、`--month 2026-10`）：有进展和完成的需求数、交付周期、返工（评审轮数、需要缺陷修复的占比、质量门失败）、各种等待的时长、各步骤用时、用量，以及不同 builder 的比较。有"token 花在哪"一节：按步骤和按模型的 token 及占比、返工（方案修订、评审问题修复、缺陷修复、复验，以及第 2 轮起的审核和评审）的占比、输入中来自提示缓存的比例、每个完成需求的中位数；插件的"使用统计"页用条形图显示同样的内容。`--json`、`--csv` 输出机器可读的格式。
- 合并后发现的问题（0.4.1 起）：除了总的比例，还按需求类型、档位和 builder 分组列出"合并后出问题的需求 / 合并的需求"（合并 2 个以上的分组才列），看流程在哪类需求、哪个模型上漏得最多。JSON 中是 `escaped`。
- `laoshi stats --report --month 2026-10 [--out 目录]`：生成给管理方汇报用的两份文件：`laoshi-usage-2026-10.md`（汇总）和 `.csv`（每个需求一行，可以用表格软件打开）。
- 几台机器一起汇报：每台机器运行 `laoshi stats --month 2026-10 --export`，得到 `laoshi-usage-<主机名>-<日期>.jsonl`；把这些文件放到一起，运行 `laoshi stats --merge <文件…> --month 2026-10 --report`。

本机的需求索引 `~/.laoshi/index/` 记录每个运行过的需求在哪个目录，Paseo 插件据此在一个页面列出本机所有项目的需求。从 paseo-req-kit 迁来的或索引缺失的需求，在项目目录运行一次 `laoshi index --rebuild` 补登；目录删掉后用 `laoshi index --prune` 清理。
