# 项目接入与配置

每个项目第一次使用 laoshi 之前做一次项目接入：告诉流水线这个项目怎么安装依赖、怎么测试、怎么启动服务、有什么约定。之后可以按需要调整档位、评审、质量门、通知等。

<DocCards :items="[
  { title: '档位与需求类型', text: '快速档和标准档；缺陷、重构、评估各自的做法', link: '/customize/profiles' },
  { title: '工作区与分支', text: '每个需求一个 worktree，自动新建工作区', link: '/customize/workspaces' },
  { title: '环境准备与服务', text: 'paseo.json 和 .laoshi/services.json', link: '/customize/services' },
  { title: '质量门与代码检查', text: '流水线自己运行的检查、按切片实现、范围检查', link: '/customize/quality' },
  { title: '评审与方案确认', text: '方案确认点、两个方向的代码评审、评审小组', link: '/customize/review' },
  { title: '执行方式', text: '连续、分阶段、只做研发，测试阶段的选项', link: '/customize/execution' },
  { title: '关联仓库与联合需求', text: '参考其他仓库，或几个仓库一起改', link: '/customize/multi-repo' },
  { title: '流程扩展', text: '在固定步骤前后挂脚本、AI 任务和人工确认', link: '/customize/extensions' },
  { title: '通知与需求总览', text: '进展通知、企业 IM、按人通知、定期总览', link: '/customize/notifications' },
  { title: '对接需求管理系统', text: '自动建卡片、同步状态', link: '/customize/integrations' },
  { title: '从卡片开始与接单器', text: '需求方只在卡片上操作（beta）', link: '/customize/cards' },
  { title: '团队配置', text: '多台机器共用的设置和组织策略', link: '/customize/team' },
  { title: '用量、预算与统计', text: 'token 预算、按步骤选模型、使用统计', link: '/customize/usage' },
  { title: '可靠性与自动恢复', text: '轮数、超时、重试、自愈、调度', link: '/customize/reliability' },
  { title: '安全护栏', text: '危险命令拦截、密钥扫描、大目录搜索打断', link: '/customize/guards' },
]" />

## 项目接入

在项目根目录（最好在主分支上）的对话中运行 `/laoshi-setup`。agent 会读项目、只问读不出来的事、把安装依赖、测试、启动服务的命令实际跑一遍，然后生成下面的文件请你确认，确认后提交。项目的构建、测试方式变了再运行一次。

本机配置（`~/.laoshi/config.json`）对所有项目生效。各项目在仓库里放自己的定制，随代码一起提交，团队共享：

```text
<仓库根目录>/
├── .laoshi.json          覆盖本机配置中的项
└── .requirement-pipeline/
    ├── project-notes.md                追加到每个步骤的提示词；/laoshi 访谈前也会读
    ├── verify.md                       验证方法；追加到实现、修复、服务启动、验证、复验步骤
    └── steps/
        └── <步骤>.md                   只追加到某一步，例如 verify.md
```

**`.laoshi.json`** 可以设置除 `daemonUrl`、`daemonPasswordEnv`、`teamConfig` 以外的所有项（这几项描述的是本机，写了会被忽略，并在日志和 `/laoshi-doctor` 中提示）。例如这个项目默认走快速档、实现用另一个模型：

```json
{
  "defaultProfile": "quick",
  "agents": { "builder": { "provider": "claude/<模型 ID>", "modeId": "bypassPermissions" } },
  "profiles": { "standard": { "rounds": { "codeReview": 2 } } }
}
```

`agents` 按角色整体替换；`profiles`、`stepTimeoutMinutes` 按项合并。

**`project-notes.md`** 写这个项目的约定，例如：

```markdown
- 包管理用 pnpm，不要用 npm。
- 不要改动 legacy/ 目录。
- 数据库变更必须写成 migrations/ 下的迁移脚本。
```

**`verify.md`** 写这个项目怎么安装依赖、启动服务、运行测试、准备测试数据，命令要实际运行过。结构建议见 `contracts/verify.md`。步骤 agent 发现它过时或不准确时，会在 `service-start.md` 或 `verification.md` 的"建议写入 verify.md 的内容"一节给出实际可行的做法；再次运行 `/laoshi-setup` 会参考这些建议更新它。项目的构建文件改过而 `verify.md` 没有更新时，`/laoshi-doctor` 会提醒。

项目配置还常写 `checks`（[质量门](./quality)）和 `relatedRepos`（[关联仓库](./multi-repo)）。`checks`、`relatedRepos`、`requirementTypes` 整体替换，`qualityGate`、`slices` 按项合并。

**`steps/<步骤>.md`** 的文件名用步骤 ID：`design`、`design_review`、`design_revise`、`implement`、`code_review`、`review_fix`、`service_start`、`verify`、`defect_fix`、`reverify`、`report`。例如 `steps/verify.md` 写"端到端测试用 `pnpm e2e` 运行，测试账号见 docs/test-accounts.md"。

这些内容追加在步骤任务之后，并注明"与通用要求冲突时以项目说明为准"，但"如实报告"和安全要求始终有效。

**统一修改某一步的提示词**：在 `~/.laoshi/prompts.local/` 中放入与 `engine/prompts/` 中同名的文件，就会替换随版本发布的那一篇。升级只替换版本目录，`prompts.local/` 不受影响；但新版本对同名提示词的改进也不会生效，升级时请对比。这是最后的手段：能写进项目说明、配置或测试的，优先写在那里。

## 配置的层级

配置按下面的顺序合并，后面的覆盖前面的：本机 `~/.laoshi/config.json` → [团队配置](./team) → 项目 `.laoshi.json` → 需求说明中的档位 → 启动参数。会运行命令、推送或发消息的配置（`notifiers`、`integrations`、`push`、`factory`、`people`）不能写在项目配置中。全部配置项见[配置项参考](/reference/config)。
