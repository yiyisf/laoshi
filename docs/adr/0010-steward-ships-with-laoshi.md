# 0010 总管先随 laoshi 分发，作为独立的包

- 状态：已采纳（以后单独发布）
- 日期：2026-12-28
- 关联：[ADR 0009](0009-auto-update-side-by-side.md)、[SCOPE](../../SCOPE.md)

## 背景

总管（`packages/dsh-steward`）是一个 dsh 插件：人只和一个助手沟通，由它拆分任务、安排 agent 并行执行和验收。团队要统一使用 dsh，希望尽快试用。

它是通用的编码编排，按 SCOPE 不属于 laoshi 的核心。但现在就单独发布，要另建 npm 包、发布流程和更新机制，而它的形态还在变。

## 决定

1. **同一个安装包，两个独立的包。** 总管的文件放在 laoshi 的 npm 包里，但保留自己的 `package.json`、包名 `dsh-steward` 和版本号。它和 laoshi 不互相引用代码，只通过 `laoshi api` 的 JSON 契约配合。
2. **要写明才装。** `laoshi install --platform dsh --steward` 才会安装，之后随 laoshi 更新。它会新增助手和页面，已有用户升级时不应该突然多出来。
3. **先核对 dsh 的版本。** dsh 遇到 `engines.dsh` 不符合的 bundle 会拒绝启动，所以查不到版本或版本不符时不装，更新时保留旧的。laoshi 自己的安装不受影响。
4. **只管自己装的。** profile 依赖的是 `<安装根>/dsh-steward` 时才更新和移除；从别处装的总管不改动。

## 考虑过的其他做法

- **立即单独发布**：最干净，但试用期要同时维护两套发布和更新。
- **并进 laoshi 的 dsh 插件**：安装最简单，但以后拆不开，也违反 SCOPE。
- **默认安装**：试用的人更多，但总管还没有用真实模型和 Windows 验证过。

## 以后怎么拆

1. 去掉 `private`，以 `dsh-steward`（或带作用域的名字）发布到 npm。
2. laoshi 的 `--steward` 改为 `dsh plugin add <包名>`，把依赖从本地目录换成 npm 版本。按决定 4，换过以后 laoshi 就不再管它。
3. 从 laoshi 的 `files` 中删掉 `packages/dsh-steward`，删除 `adapters/dsh/steward.mjs`。

条件：用真实模型和 Windows 验证过，并且两边的发布节奏确实不同。
