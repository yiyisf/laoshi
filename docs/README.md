# 文档

文档按读者分开。使用和安装 laoshi 只需要看文档站点；本目录主要是给维护 laoshi 本身的人看的。

## 使用文档：在文档站点上

读者：提需求的测试、产品、项目经理，以及负责安装和项目接入的开发同事。使用文档只为站点编写，请在[文档站点](https://yiyisf.github.io/laoshi/)阅读（装好 laoshi 后也可以运行 `laoshi docs` 离线打开）。源文件在 `site/` 中：

| 栏目 | 源文件 | 内容 |
| --- | --- | --- |
| 使用指南 | [`site/guide/`](../site/guide/) | laoshi 是什么、快速开始、提出需求、跟进进度、确认方案、验收、代码审查、需求看板 |
| 安装部署 | [`site/install/`](../site/install/) | 安装、配置模型、升级、离线安装、迁移、安全须知；Paseo、DeepSeek Harness、摸高 |
| 项目定制 | [`site/customize/`](../site/customize/) | 项目接入、档位、工作区、质量门、评审、执行方式、通知、外部系统、团队配置、可靠性、安全护栏 |
| 参考 | [`site/reference/`](../site/reference/) | 命令、配置项、功能目录与运行时文件 |

## 文件格式约定：`../contracts/`

[contracts/](../contracts/README.md)：需求说明、状态文件、结果文件、通知事件、`laoshi api` 输出等格式。写通知模块、插件或脚本的人，以及维护者会用到。

## 维护者文档

| 位置 | 内容 |
| --- | --- |
| [maintainer/维护者指南.md](maintainer/维护者指南.md) | 改动规则、验证、分支与 PR、发布、文档与站点 |
| [maintainer/真实环境走查.md](maintainer/真实环境走查.md) | 发布前在真实 Paseo Web 和 dsh 上走查界面 |
| [maintainer/内网验证清单.md](maintainer/内网验证清单.md) | 在内网 Windows 上用 dsh 验证一个版本 |
| [roadmap.md](roadmap.md) | 后续规划 |
| [design/](design/) | 设计文档（每篇开头写明状态：提议、已实现、已冻结） |
| [adr/](adr/README.md) | 设计决定 |
| [discovery/](discovery/) | 各平台的摸底报告 |
| [porting-log.md](porting-log.md) | 从 paseo-req-kit 移植的记录 |
| `../adapters/*/README.md` | 各平台适配器的组成、实现范围和端到端检查 |
| [archive/](archive/) | 已完成、不再维护的文档 |
