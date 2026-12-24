// The user documentation (guide/, install/, customize/, reference/commands, reference/config …) is
// written for the site and lives here in site/. This script copies the rest of the repository's
// documents into the site under English paths:
//   reference/    contracts, SCOPE.md
//   maintainer/   docs/maintainer, docs/design, docs/adr, docs/roadmap.md, adapters/*/README.md
// and rewrites their relative links: links to a copied document or to a page in site/ become site
// links, links to anything else go to GitHub.
// The copies are generated (see .gitignore); edit the originals.
//
//   node scripts/sync-docs.mjs          write the copies
//   node scripts/sync-docs.mjs --check  also fail on links that point nowhere

import fs from "node:fs";
import path from "node:path";

const SITE = path.resolve(import.meta.dirname, "..");
const REPO = path.resolve(SITE, "..");
const GITHUB = "https://github.com/yiyisf/laoshi";

/** Repository path → site page (without .md). The sidebar is in .vitepress/config.mts. */
export const PAGES = [
  ["contracts/README.md", "reference/contracts/index"],
  ["contracts/spec.md", "reference/contracts/spec"],
  ["contracts/state.md", "reference/contracts/state"],
  ["contracts/result-file.md", "reference/contracts/result-file"],
  ["contracts/feature-files.md", "reference/contracts/feature-files"],
  ["contracts/verify.md", "reference/contracts/verify"],
  ["contracts/notifier-event.md", "reference/contracts/notifier-event"],
  ["contracts/cli-json.md", "reference/contracts/cli-json"],
  ["contracts/agent-runtime.md", "reference/contracts/agent-runtime"],
  ["contracts/usage-record.md", "reference/contracts/usage-record"],
  ["contracts/audit-event.md", "reference/contracts/audit-event"],
  ["contracts/survey.md", "reference/contracts/survey"],
  ["SCOPE.md", "reference/scope"],
  ["docs/maintainer/维护者指南.md", "maintainer/index"],
  ["docs/maintainer/真实环境走查.md", "maintainer/walkthrough"],
  ["docs/maintainer/内网验证清单.md", "maintainer/intranet-verify"],
  ["docs/roadmap.md", "maintainer/roadmap"],
  ["adapters/dsh/README.md", "maintainer/adapters/dsh"],
  ["adapters/mogao/README.md", "maintainer/adapters/mogao"],
  ["adapters/cli/README.md", "maintainer/adapters/cli"],
  ["docs/adr/README.md", "maintainer/adr/index"],
  ["CHANGELOG.md", "changelog"],
];
for (const file of fs.readdirSync(path.join(REPO, "docs", "design")).sort()) {
  if (file.endsWith(".md")) PAGES.push([`docs/design/${file}`, `maintainer/design/${file.replace(/\.md$/, "")}`]);
}
for (const file of fs.readdirSync(path.join(REPO, "docs", "adr")).sort()) {
  if (/^\d{4}-.*\.md$/.test(file)) PAGES.push([`docs/adr/${file}`, `maintainer/adr/${file.replace(/\.md$/, "")}`]);
}

const bySource = new Map(PAGES.map(([src, page]) => [src, page]));
const DIR_INDEX = new Map([
  ["contracts", "reference/contracts/index"],
  ["docs/adr", "maintainer/adr/index"],
  ["docs/maintainer", "maintainer/index"],
]);

const problems = [];

function rewriteLink(sourceFile, target) {
  if (/^([a-z]+:|#|\/)/i.test(target)) return target;
  const [rawPath, hash = ""] = target.split("#");
  const anchor = hash ? `#${hash}` : "";
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(sourceFile), decodeURIComponent(rawPath)));
  const clean = resolved.replace(/\/$/, "");
  // A page written for the site: site/install/offline.md → install/offline.
  const sitePage = /^site\/(?!scripts\/|public\/|node_modules\/|\.)(.+)\.md$/.exec(clean)?.[1];
  const page = bySource.get(clean) ?? DIR_INDEX.get(clean) ?? (sitePage && fs.existsSync(path.join(REPO, clean)) ? sitePage : undefined);
  const from = bySource.get(sourceFile);
  if (page) {
    let rel = path.posix.relative(path.posix.dirname(from), page);
    if (!rel.startsWith(".")) rel = `./${rel}`;
    return `${rel.replace(/\/index$/, "/")}${anchor}`;
  }
  const abs = path.join(REPO, clean);
  if (!fs.existsSync(abs)) problems.push(`${sourceFile}: 链接指向不存在的 ${target}`);
  const kind = fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? "tree" : "blob";
  return `${GITHUB}/${kind}/main/${clean}${anchor}`;
}

function convert(sourceFile) {
  const text = fs.readFileSync(path.join(REPO, sourceFile), "utf8");
  let inFence = false;
  const lines = text.split("\n").map((line) => {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) return line;
    // Links outside inline code: [text](target)
    return line.replace(/(`[^`]*`)|\]\(([^)\s]+)\)/g, (m, code, target) => (code ? code : `](${rewriteLink(sourceFile, target)})`));
  });
  const edit = `${GITHUB}/edit/main/${sourceFile}`;
  return [
    "---",
    `editLink: false`,
    "---",
    "",
    // Vue would read {{ … }} in these texts as template syntax.
    "::: v-pre",
    lines.join("\n").trimEnd(),
    ":::",
    "",
    `<p class="source-note">本页由仓库中的 <a href="${GITHUB}/blob/main/${sourceFile}">${sourceFile}</a> 生成。<a href="${edit}">在 GitHub 上编辑</a></p>`,
    "",
  ].join("\n");
}

const generated = [];
for (const [src, page] of PAGES) {
  const out = path.join(SITE, `${page}.md`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, convert(src));
  generated.push(`/${page}.md`);
}
fs.writeFileSync(path.join(SITE, ".generated.json"), `${JSON.stringify(generated, null, 2)}\n`);

console.log(`已生成 ${PAGES.length} 页`);
if (problems.length > 0) {
  console.error(problems.join("\n"));
  if (process.argv.includes("--check")) process.exit(1);
}
