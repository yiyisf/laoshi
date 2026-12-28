# laoshi（老师）

**让非专职开发的同事，在 agent 平台上，把一个需求从对齐做到可验收。**

laoshi 是一套与 agent 平台无关的需求开发体系：在平台的对话里输入 `/laoshi` 和一句话，AI 用访谈的方式和你把需求谈清楚，写成需求说明请你确认；之后由一组分工明确的 agent 在后台完成方案设计、实现、评审和验证，每一步都有产出文件和验收门，流程由程序保证，而不是由 AI 或人即兴发挥。只做本地提交，合并和上线仍由人决定。

支持的平台：**Paseo**（`0.11–0.22`，内置 Paseo 需求插件）、**DeepSeek Harness**（`dsh 0.2.x–0.3.x`，内置 dsh 插件和需求看板，可选装[总管](packages/dsh-steward/README.md)）、**摸高**（以专家形式使用）。所有平台都可以用 `laoshi board` 打开本机的需求看板。

文档站点：<https://yiyisf.github.io/laoshi/>（装好后运行 `laoshi docs` 可在本机离线打开）。

## 安装

需要 Node.js 22.19+、git 和能访问的 npm 源：

```bash
npx -y @yiyi_zhang/laoshi@latest install --platform paseo   # Paseo（同时安装需求插件）
npx -y @yiyi_zhang/laoshi@latest install --platform dsh     # DeepSeek Harness（同时安装插件和需求看板）
# 公司内网只有 npm 镜像时：
npx -y --registry=https://npm.example.internal/ @yiyi_zhang/laoshi@latest install --platform dsh
laoshi doctor --no-project
```

laoshi 默认自动更新（关闭：`laoshi update off`）；手动升级：`laoshi upgrade`。卸载：`laoshi install --uninstall`。没有 npm 源的机器用[离线安装包](https://yiyisf.github.io/laoshi/install/offline)；摸高上不需要安装，见[在摸高上使用](https://yiyisf.github.io/laoshi/install/mogao)。

## 文档

| 你是 | 从这里开始 |
| --- | --- |
| 提需求的测试、产品、项目经理 | [使用指南](https://yiyisf.github.io/laoshi/guide/) |
| 负责安装、项目接入的开发同事 | [安装部署](https://yiyisf.github.io/laoshi/install/)、[项目定制](https://yiyisf.github.io/laoshi/customize/) |
| 维护 laoshi 本身的人 | [维护者指南](docs/maintainer/维护者指南.md) |

使用文档的源文件在 [site/](site/)，其余文档的分布见 [docs/README.md](docs/README.md)，范围见 [SCOPE.md](SCOPE.md)，版本变化见 [CHANGELOG.md](CHANGELOG.md)。

## 从 paseo-req-kit 迁移

laoshi 由 [paseo-req-kit](https://github.com/yiyisf/paseo-req-kit) 演进而来。用过 paseo-req-kit 的，运行 `laoshi migrate` 把配置、使用记录和进行中的需求搬过来（可以回滚），见[从 paseo-req-kit 迁移](https://yiyisf.github.io/laoshi/install/migrate)。

## 开发

```bash
npm install
npm run typecheck
npm test                  # 引擎场景测试（模拟平台）与 skill 校验
npm run eval:self-check   # 评估用例的参考实现能否通过隐藏验收
```

分支、验证、发布等规范见[维护者指南](docs/maintainer/维护者指南.md)。

## 许可证

MIT
