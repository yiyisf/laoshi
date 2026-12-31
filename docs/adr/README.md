# 设计决定（ADR）

每条记录一个关键取舍：背景、决定、理由和影响。改动已有的决定时新增一条，并在旧的一条中注明被哪条取代。从 paseo-req-kit 继承的决定见它自己的 ADR；这里的编号从 laoshi 建库开始。

| 决定 | 状态 |
| --- | --- |
| [0001 新建 laoshi 库：核心与平台适配器分开](0001-new-repo-core-and-adapters.md) | 已采纳 |
| [0002 两种编排模式：外部引擎与会话内编排](0002-two-orchestration-modes.md) | 提议（模式 B 依赖一个待验证的假设） |
| [0003 适配器只在安装时生成一次并锁定](0003-generate-once-then-lock.md) | 提议 |
| [0004 对外契约在迁移中保持稳定](0004-external-contracts-stay-stable.md) | 已采纳（已在 M2d/0.1.0 实现，对外契约保持 `schema: 1`） |
| [0005 入口 skill 命名](0005-skill-names.md) | 已采纳（2026-10-21，由项目负责人确认） |
| [0006 确定性引擎 + 平台能力层：先手写，后生成](0006-deterministic-engine-platform-capabilities.md) | 已采纳（已通过四个手写适配器与一致性测试落地） |
| [0007 一次安装，多库共用；库内只放专属配置](0007-one-install-many-repos.md) | 已采纳（决定 1–7 已完整实现：含 `requiredVersion` 与升级前检查） |
| [0008 能力按来源分层，平台插件作为适配器的一部分](0008-capability-sources-and-platform-plugin.md) | 已采纳（能力分层、`builtin` 能力与 dsh 插件已落地，契约已同步） |
| [0009 自动更新：版本并存，验证后切换，失败换回](0009-auto-update-side-by-side.md) | 已采纳（dsh 在 Windows 上运行时替换插件文件待验证） |
| [0010 总管先随 laoshi 分发，作为独立的包](0010-steward-ships-with-laoshi.md) | 已采纳（以后单独发布） |
| [0011 阶段登记：由引擎把流程各阶段登记到公司平台](0011-stage-records.md) | 已采纳 |
| [0012 精简步骤，并由引擎核对结果](0012-streamline-and-check.md) | 已采纳 |
| [0013 总管和 laoshi 的分工：不重复建设](0013-steward-laoshi-boundary.md) | 已采纳（部分配合还没有做） |
