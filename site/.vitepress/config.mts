import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitepress";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const version: string = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8")).version;

/** ADR pages for the sidebar, titled by their first heading ("0018 可选：…"). */
function adrItems() {
  const dir = path.join(REPO, "docs", "adr");
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d{4}-.*\.md$/.test(f))
    .sort()
    .map((f) => {
      const title = /^#\s+(.+)$/m.exec(fs.readFileSync(path.join(dir, f), "utf8"))?.[1] ?? f;
      return { text: title, link: `/reference/adr/${f.replace(/\.md$/, "")}` };
    });
}

const base = process.env.BASE_URL ?? "/";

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
  markdown: {
    lineNumbers: false,
  },
  themeConfig: {
    rk: homeNumbers(),
    logo: { light: "/logo-light.svg", dark: "/logo.svg", alt: "laoshi" },
    siteTitle: "laoshi",
    nav: [
      { text: "指南", link: "/guide/", activeMatch: "^/guide/" },
      { text: "参考", link: "/reference/commands", activeMatch: "^/reference/" },
      { text: "更新记录", link: "/changelog" },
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
          text: "开始",
          items: [
            { text: "laoshi 是什么", link: "/guide/" },
            { text: "快速开始", link: "/guide/getting-started" },
            { text: "工作原理", link: "/guide/how-it-works" },
          ],
        },
        {
          text: "使用",
          items: [
            { text: "使用者指南", link: "/guide/user" },
            { text: "分阶段执行与提测", link: "/guide/phases" },
          ],
        },
        {
          text: "安装与维护",
          items: [
            { text: "安装与升级", link: "/guide/install" },
            { text: "在 DeepSeek Harness 上使用", link: "/guide/dsh" },
            { text: "在摸高上使用", link: "/guide/mogao" },
            { text: "只用命令行 agent", link: "/guide/cli" },
            { text: "内网安装与验证", link: "/guide/intranet" },
            { text: "团队服务部署（每人一个 Paseo daemon）", link: "/guide/team-server" },
            { text: "项目定制与运行规则", link: "/guide/project" },
            { text: "维护者指南", link: "/guide/maintainer" },
            { text: "真实环境走查清单", link: "/guide/walkthrough" },
          ],
        },
      ],
      "/reference/": [
        {
          text: "参考",
          items: [
            { text: "命令", link: "/reference/commands" },
            { text: "配置项", link: "/reference/config" },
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
          ],
        },
        {
          text: "设计",
          collapsed: true,
          items: [
            { text: "架构", link: "/reference/design/architecture" },
            { text: "平台用词", link: "/reference/design/platform-vocabulary" },
            { text: "内置能力", link: "/reference/design/builtin-capabilities" },
            { text: "编写平台适配器", link: "/reference/design/adapter-guide" },
            { text: "命令行 agent 适配器", link: "/reference/design/cli-adapter" },
            { text: "组织治理（0.4）", link: "/reference/design/governance" },
            { text: "兼容与迁移（1.x → laoshi）", link: "/reference/design/compat-migration" },
          ],
        },
        {
          text: "设计决定（ADR）",
          collapsed: true,
          items: [{ text: "总览", link: "/reference/adr/" }, ...adrItems()],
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
