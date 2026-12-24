import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitepress";
import cjkFriendly from "markdown-it-cjk-friendly";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const version: string = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8")).version;

/** Sidebar items for the documents in a repository directory, titled by their first heading. */
function dirItems(dir: string, pattern: RegExp, base: string) {
  return fs
    .readdirSync(path.join(REPO, dir))
    .filter((f) => pattern.test(f))
    .sort()
    .map((f) => {
      const title = /^#\s+(.+)$/m.exec(fs.readFileSync(path.join(REPO, dir, f), "utf8"))?.[1] ?? f;
      return { text: title, link: `${base}/${f.replace(/\.md$/, "")}` };
    });
}
const adrItems = () => dirItems("docs/adr", /^\d{4}-.*\.md$/, "/maintainer/adr");
const designItems = () => dirItems("docs/design", /\.md$/, "/maintainer/design");

const base = process.env.BASE_URL ?? "/";

/** Old addresses (earlier site layouts) → current pages; written as redirect pages at build time. */
function redirects(): Record<string, string> {
  const map: Record<string, string> = {
    "guide/user": "guide/request",
    "guide/install": "install/",
    "guide/offline": "install/offline",
    "guide/intranet": "install/offline",
    "guide/dsh": "install/dsh",
    "guide/mogao": "install/mogao",
    "guide/cli": "maintainer/adapters/cli",
    "guide/project": "customize/",
    "guide/maintainer": "maintainer/",
    "guide/walkthrough": "maintainer/walkthrough",
    "reference/adr/index": "maintainer/adr/",
  };
  for (const item of [...adrItems(), ...designItems()]) map[item.link.slice(1).replace("maintainer/", "reference/")] = item.link.slice(1);
  return map;
}

/** Numbers for the home page, read from the repository so they stay true. */
function homeNumbers() {
  const versions = [...fs.readFileSync(path.join(REPO, "CHANGELOG.md"), "utf8").matchAll(/^## (\d+\.\d+\.\d+\S*)/gm)].map((m) => m[1]);
  return {
    version,
    beta: version.includes("-"),
    releases: versions.length,
    stable: versions.filter((v) => !v.includes("-")).length,
    adrs: adrItems().length,
  };
}

export default defineConfig({
  lang: "zh-CN",
  title: "laoshi",
  titleTemplate: ":title · laoshi",
  description: "在 agent 平台（Paseo、DeepSeek Harness）中用对话对齐需求，由一组 AI agent 在后台完成设计、实现、评审和验证。给测试、产品、项目经理用的需求开发体系。",
  base,
  cleanUrls: true,
  lastUpdated: true,
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: `${base.replace(/\/$/, "")}/favicon.svg` }],
    ["meta", { name: "theme-color", content: "#a8e01f" }],
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:title", content: "laoshi：从一句需求，到可验收的功能" }],
    ["meta", { property: "og:description", content: "在 agent 平台中用对话对齐需求，由一组 AI agent 在后台完成设计、实现、评审和验证。" }],
  ],
  buildEnd({ outDir }) {
    for (const [from, to] of Object.entries(redirects())) {
      const file = path.join(outDir, `${from}.html`);
      if (fs.existsSync(file)) continue;
      const target = `${base}${to}`;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>页面已移动</title><meta http-equiv="refresh" content="0; url=${target}"><link rel="canonical" href="${target}"><script>location.replace(${JSON.stringify(target)} + location.hash)</script><p>页面已移动到 <a href="${target}">${target}</a>。</p>\n`);
    }
  },
  markdown: {
    lineNumbers: false,
    // CommonMark does not treat **…** next to Chinese punctuation (点**"审查"**按钮) as bold.
    config: (md) => {
      md.use(cjkFriendly);
    },
  },
  themeConfig: {
    rk: homeNumbers(),
    logo: { light: "/logo-light.svg", dark: "/logo.svg", alt: "laoshi" },
    siteTitle: "laoshi",
    nav: [
      { text: "使用指南", link: "/guide/", activeMatch: "^/guide/" },
      { text: "安装部署", link: "/install/", activeMatch: "^/install/" },
      { text: "项目定制", link: "/customize/", activeMatch: "^/customize/" },
      { text: "参考", link: "/reference/commands", activeMatch: "^/reference/" },
      { text: "维护", link: "/maintainer/", activeMatch: "^/maintainer/" },
      {
        text: `v${version}`,
        items: [
          { text: "更新记录", link: "/changelog" },
          { text: "GitHub Releases", link: "https://github.com/yiyisf/laoshi/releases" },
          { text: "范围与取舍", link: "/reference/scope" },
        ],
      },
    ],
    sidebar: {
      "/guide/": [
        {
          text: "入门",
          items: [
            { text: "laoshi 是什么", link: "/guide/" },
            { text: "快速开始", link: "/guide/getting-started" },
            { text: "工作原理", link: "/guide/how-it-works" },
          ],
        },
        {
          text: "日常使用",
          items: [
            { text: "提出需求", link: "/guide/request" },
            { text: "跟进进度", link: "/guide/progress" },
            { text: "确认方案与原型审查", link: "/guide/design-approval" },
            { text: "分阶段执行与提测", link: "/guide/phases" },
            { text: "验收", link: "/guide/acceptance" },
            { text: "代码审查", link: "/guide/code-review" },
            { text: "需求看板", link: "/guide/board" },
          ],
        },
      ],
      "/install/": [
        {
          text: "安装",
          items: [
            { text: "安装", link: "/install/" },
            { text: "配置模型", link: "/install/models" },
            { text: "体检、升级与卸载", link: "/install/upgrade" },
            { text: "离线安装", link: "/install/offline" },
            { text: "从 paseo-req-kit 迁移", link: "/install/migrate" },
            { text: "安全须知", link: "/install/security" },
          ],
        },
        {
          text: "平台",
          items: [
            { text: "Paseo", link: "/install/paseo" },
            { text: "DeepSeek Harness", link: "/install/dsh" },
            { text: "摸高", link: "/install/mogao" },
          ],
        },
      ],
      "/customize/": [
        {
          text: "开始",
          items: [{ text: "项目接入与配置", link: "/customize/" }],
        },
        {
          text: "流程",
          items: [
            { text: "档位与需求类型", link: "/customize/profiles" },
            { text: "工作区与分支", link: "/customize/workspaces" },
            { text: "执行方式", link: "/customize/execution" },
            { text: "关联仓库与联合需求", link: "/customize/multi-repo" },
            { text: "流程扩展", link: "/customize/extensions" },
          ],
        },
        {
          text: "质量",
          items: [
            { text: "质量门与代码检查", link: "/customize/quality" },
            { text: "评审与方案确认", link: "/customize/review" },
            { text: "安全护栏", link: "/customize/guards" },
          ],
        },
        {
          text: "运行",
          items: [
            { text: "环境准备与服务", link: "/customize/services" },
            { text: "可靠性与自动恢复", link: "/customize/reliability" },
            { text: "用量、预算与统计", link: "/customize/usage" },
          ],
        },
        {
          text: "团队与集成",
          items: [
            { text: "团队配置", link: "/customize/team" },
            { text: "通知与需求总览", link: "/customize/notifications" },
            { text: "对接需求管理系统", link: "/customize/integrations" },
            { text: "从卡片开始与接单器", link: "/customize/cards" },
          ],
        },
        {
          text: "已有系统",
          items: [{ text: "系统盘点", link: "/customize/survey" }],
        },
      ],
      "/reference/": [
        {
          text: "参考",
          items: [
            { text: "命令", link: "/reference/commands" },
            { text: "配置项", link: "/reference/config" },
            { text: "功能目录与运行时文件", link: "/reference/files" },
            { text: "范围与取舍", link: "/reference/scope" },
          ],
        },
        {
          text: "文件格式约定",
          collapsed: false,
          items: [
            { text: "总览", link: "/reference/contracts/" },
            { text: "需求说明 spec.md", link: "/reference/contracts/spec" },
            { text: "状态文件 state.json", link: "/reference/contracts/state" },
            { text: "结果文件", link: "/reference/contracts/result-file" },
            { text: "功能目录中的文件", link: "/reference/contracts/feature-files" },
            { text: "验证方法 verify.md", link: "/reference/contracts/verify" },
            { text: "外部通知事件", link: "/reference/contracts/notifier-event" },
            { text: "laoshi api 的 JSON 输出", link: "/reference/contracts/cli-json" },
            { text: "agent 平台运行时", link: "/reference/contracts/agent-runtime" },
            { text: "需求索引与使用记录", link: "/reference/contracts/usage-record" },
            { text: "合规与安全审计事件", link: "/reference/contracts/audit-event" },
            { text: "系统盘点数据", link: "/reference/contracts/survey" },
          ],
        },
      ],
      "/maintainer/": [
        {
          text: "维护",
          items: [
            { text: "维护者指南", link: "/maintainer/" },
            { text: "真实环境走查", link: "/maintainer/walkthrough" },
            { text: "内网验证清单", link: "/maintainer/intranet-verify" },
            { text: "后续规划", link: "/maintainer/roadmap" },
          ],
        },
        {
          text: "平台适配器",
          collapsed: true,
          items: [
            { text: "dsh 适配器", link: "/maintainer/adapters/dsh" },
            { text: "摸高适配器", link: "/maintainer/adapters/mogao" },
            { text: "命令行 agent 适配器（已冻结）", link: "/maintainer/adapters/cli" },
          ],
        },
        { text: "设计", collapsed: true, items: designItems() },
        {
          text: "设计决定（ADR）",
          collapsed: true,
          items: [{ text: "总览", link: "/maintainer/adr/" }, ...adrItems()],
        },
      ],
    },
    socialLinks: [{ icon: "github", link: "https://github.com/yiyisf/laoshi" }],
    editLink: {
      pattern: "https://github.com/yiyisf/laoshi/edit/main/site/:path",
      text: "在 GitHub 上编辑此页",
    },
    footer: {
      message: "以 MIT 许可发布。laoshi 可运行在 Paseo、DeepSeek Harness 等 agent 平台上。",
      copyright: "Copyright © 2026 yiyisf",
    },
    search: {
      provider: "local",
      options: {
        translations: {
          button: { buttonText: "搜索文档", buttonAriaLabel: "搜索文档" },
          modal: {
            noResultsText: "没有找到相关结果",
            resetButtonTitle: "清除",
            footer: { selectText: "选择", navigateText: "切换", closeText: "关闭" },
          },
        },
      },
    },
    outline: { level: [2, 3], label: "本页内容" },
    docFooter: { prev: "上一页", next: "下一页" },
    lastUpdated: { text: "最后更新" },
    returnToTopLabel: "回到顶部",
    sidebarMenuLabel: "目录",
    darkModeSwitchLabel: "外观",
    lightModeSwitchTitle: "切换到浅色",
    darkModeSwitchTitle: "切换到深色",
    externalLinkIcon: true,
    notFound: { title: "页面不存在", quote: "这个页面可能已经移动或删除。", linkText: "回到首页" },
  },
});
