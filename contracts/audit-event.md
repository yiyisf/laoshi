# 流程合规与安全审计事件（`audit/events.jsonl`）

0.4（G1）起，引擎在安装根（`LAOSHI_HOME`，默认 `~/.laoshi`）下只追加写入合规与安全审计事件，记录发生在各仓库上的流程偏离与安全相关行为，不提交进任何仓库；`REQ_KIT_NO_RECORD=1` 时不写入。

设计背景与 0.4–0.5+ 演进路线见 [governance.md](../docs/design/governance.md)。

## 文件与格式（`schema: 1`）

- 路径：`<LAOSHI_HOME>/audit/events.jsonl`（每行一条独立 JSON，仅追加、不回改历史行）
- 脱敏规则：写入前通过 `redactText`（`engine/src/diagnose.ts`）对 `reason` 与 `details` 递归脱敏；`reason` 截断至 500 字符，`details.commandPreview` 截断至 200 字符；严禁写入源码 diff、对话原文或疑似密钥内容。

```json
{
  "schema": 1,
  "id": "aud_20261201T094000Z_8f3a1c2b",
  "at": "2026-12-01T09:40:00.123Z",
  "machine": "dev-win-01",
  "kitVersion": "0.4.0",
  "user": "zhangsan",
  "codebase": { "root": "D:/work/orders", "remote": "git@git.internal:core/orders.git" },
  "requirement": {
    "key": "3f2a9c1e5b7d4e8a",
    "project": "orders",
    "name": "20261201-refund",
    "title": "退款接口幂等改造",
    "type": null,
    "profile": "quick"
  },
  "category": "deviation",
  "code": "quality_gate_not_configured",
  "severity": "warn",
  "actor": "pipeline",
  "reason": "项目未配置 qualityGate 检查命令（checks 为空），跳过自动门禁",
  "details": { "stepKey": "implement", "attempt": 1, "configuredChecks": 0 }
}
```

| 字段 | 说明 |
| --- | --- |
| `schema` | 固定为 `1` |
| `id` | 唯一事件 ID（`aud_<UTC>_<随机串>`），用于跨机汇总幂等去重 |
| `at` / `machine` / `kitVersion` | ISO-8601 UTC 时间、主机名、laoshi 版本 |
| `user` | 触发或当前使用人（`LAOSHI_USER` → 平台身份 → 配置 `user` → 系统用户名） |
| `codebase` / `requirement` | 所属代码库与需求标识；安装级事件时可为 `null` |
| `category` | `"deviation"`（流程偏离）、`"security"`（安全事件）、`"policy"`（策略背离） |
| `code` | 稳定的事件码（见下表） |
| `severity` | `"info"` / `"warn"` / `"high"` |
| `actor` | 引发方：`"pipeline"`、`"requester"`、`"reviewer"`、`"operator"`、`"agent"` 或具体用户名 |
| `reason` | 经脱敏的触发原因或操作人理由，未填写时为 `null` |
| `details` | 按 `code` 约定的结构化负载 |

## 事件码（12 类）

### 流程偏离（`deviation`）

| `code` | 级别 | 触发场景 |
| --- | --- | --- |
| `phase_skipped` | `warn` | 采用 `develop-only` 完成需求（跳过测试验证阶段） |
| `design_approval_bypassed` | `warn` | `designApproval.mode = "off"`（非评估需求）或超时自动继续 |
| `quality_gate_not_configured` | `warn` | 编码后质量门运行发现未配置任何 `checks` |
| `quality_gate_failed_continue` | `high` | 质量门耗尽修复次数仍有新失败但流水线继续推进 |
| `review_skipped_or_bypassed` | `warn` | `specReview = "off"` 或跳过约定的评审步骤 |
| `forced_pass` | `high` | `outcome !== "completed"` 完成需求，或未完成即手工 `--merged` |
| `requirement_changed_no_reapproval` | `warn` | 增量改需求重跑但关闭了方案确认点导致未重新确认 |
| `extension_skipped_or_failed` | `warn` | 受控流程扩展失败但按 `onFailure: "warn"` 继续 |
| `stage_record_missing` | `warn` | 流程结束时仍有阶段没有登记到公司平台（见 [stage-record.md](stage-record.md)） |
| `policy_mismatch` | `warn` | 生效配置或运行行为与组织策略 `policy` 不一致 |

### 安全事件（`security`）

| `code` | 级别 | 触发场景 |
| --- | --- | --- |
| `secret_scan_hit` | `warn` / `high` | 密钥扫描命中（未解决升为 `high`，只记规则名与数量） |
| `danger_command` | `warn` / `high` | 危险命令规则命中（已运行或命中生产列表升为 `high`） |
| `permission_decision` | `info` / `warn` | 终端或策略对步骤审批做出的批准/拒绝决定 |
