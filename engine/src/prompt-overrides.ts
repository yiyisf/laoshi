// O-P1: machine-wide prompt overrides in <kit home>/prompts.local, without silently losing the
// improvements of later versions.
//
//   <file>              replaces the shipped file. Its first line records which shipped version it
//                       was made from: <!-- laoshi-base: <version> sha256:<hash> -->. When the shipped
//                       file changes after that, `laoshi doctor` says so, and `laoshi prompts diff`
//                       shows what changed. `laoshi prompts override <file>` writes such a copy.
//   <file>.replace.md   replaces only the "## …" sections it contains (same heading), keeps the rest
//                       of the shipped file, so later improvements elsewhere in it still arrive.
//   <file>.append.md    appended after the (possibly section-replaced) shipped file.
//
// <file> is a path under engine/prompts, e.g. 06-code-review.md or types/defect.md.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const BASE_DIR = ".base";
const HEADER_RE = /^<!--\s*laoshi-base:\s*(\S+)\s+sha256:([0-9a-f]{8,64})\s*-->\s*\r?\n?/;

export function hashOf(text: string): string {
  return crypto.createHash("sha256").update(text.replace(/\r\n/g, "\n").trim()).digest("hex").slice(0, 16);
}

export function baseHeader(version: string, shippedText: string): string {
  return `<!-- laoshi-base: ${version} sha256:${hashOf(shippedText)} -->`;
}

/** The recorded base of a full override, and its text without the header line. */
export function parseOverride(text: string): { base: { version: string; hash: string } | null; body: string } {
  const m = HEADER_RE.exec(text);
  return m ? { base: { version: m[1], hash: m[2] }, body: text.slice(m[0].length) } : { base: null, body: text };
}

/** Sections of a markdown text split at "## " headings: the part before the first, then each section. */
function splitSections(text: string): { intro: string; sections: Array<{ heading: string; text: string }> } {
  const parts = text.split(/^(?=## )/m);
  const intro = parts[0].startsWith("## ") ? "" : parts.shift()!;
  return { intro, sections: parts.map((p) => ({ heading: p.split("\n", 1)[0].trim(), text: p })) };
}

/** `shipped` with every "## …" section of `replacement` put in place of the same-heading one. */
export function replaceSections(shipped: string, replacement: string): { text: string; missing: string[] } {
  const target = splitSections(shipped);
  const missing: string[] = [];
  for (const rep of splitSections(replacement).sections) {
    const at = target.sections.findIndex((s) => s.heading === rep.heading);
    if (at < 0) missing.push(rep.heading);
    else target.sections[at] = { heading: rep.heading, text: `${rep.text.trimEnd()}\n\n` };
  }
  return { text: `${target.intro}${target.sections.map((s) => s.text).join("")}`.trimEnd(), missing };
}

function readIf(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The prompt text for `file`, with this machine's overrides applied. */
export function resolvePrompt(promptsDir: string, localDir: string, file: string): string {
  const full = readIf(path.join(localDir, file));
  if (full !== null) return parseOverride(full).body.trim();
  let text = fs.readFileSync(path.join(promptsDir, file), "utf8").trim();
  const replace = readIf(path.join(localDir, `${file}.replace.md`));
  if (replace !== null) text = replaceSections(text, replace).text;
  const append = readIf(path.join(localDir, `${file}.append.md`));
  if (append !== null && append.trim() !== "") text = `${text}\n\n${append.trim()}`;
  return text;
}

export interface OverrideFinding {
  file: string;
  level: "ok" | "warn";
  text: string;
  fix?: string;
}

function listLocal(localDir: string, rel = ""): string[] {
  const dir = path.join(localDir, rel);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const name = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (e.name !== BASE_DIR) out.push(...listLocal(localDir, name));
    } else if (e.name.endsWith(".md")) out.push(name);
  }
  return out.sort();
}

/** What `laoshi doctor` says about this machine's prompt overrides. */
export function overrideFindings(promptsDir: string, localDir: string): OverrideFinding[] {
  const findings: OverrideFinding[] = [];
  for (const name of listLocal(localDir)) {
    const kind = name.endsWith(".replace.md") ? "replace" : name.endsWith(".append.md") ? "append" : "full";
    const file = kind === "full" ? name : name.replace(/\.(replace|append)\.md$/, "");
    const shipped = readIf(path.join(promptsDir, file));
    if (shipped === null) {
      findings.push({ file: name, level: "warn", text: `prompts.local/${name}：官方提示词中没有 ${file}，这个文件不会被使用`, fix: "核对文件名（例如 06-code-review.md、types/defect.md），或删除它" });
      continue;
    }
    if (kind === "append") {
      findings.push({ file: name, level: "ok", text: `prompts.local/${name}：追加在官方 ${file} 之后` });
      continue;
    }
    if (kind === "replace") {
      const { missing } = replaceSections(shipped, readIf(path.join(localDir, name)) ?? "");
      findings.push(
        missing.length === 0
          ? { file: name, level: "ok", text: `prompts.local/${name}：替换官方 ${file} 中的同名小节` }
          : { file: name, level: "warn", text: `prompts.local/${name}：官方 ${file} 中已没有这些小节，替换不会生效：${missing.join("；")}`, fix: `对照 laoshi prompts show ${file} 改成现在的小节标题` },
      );
      continue;
    }
    const { base } = parseOverride(readIf(path.join(localDir, name)) ?? "");
    if (!base) {
      findings.push({
        file: name,
        level: "warn",
        text: `prompts.local/${name} 整份代替了官方 ${file}，但没有记录基于哪个版本，升级后官方的改进不会生效、也无法提醒`,
        fix: `确认内容后运行 laoshi prompts rebase ${file} 记下基准；只改一两段的，改用 ${file}.replace.md 或 ${file}.append.md`,
      });
    } else if (base.hash !== hashOf(shipped)) {
      findings.push({
        file: name,
        level: "warn",
        text: `prompts.local/${name} 基于 ${base.version} 的官方 ${file}，官方文件之后已更新，这些改进目前没有生效`,
        fix: `laoshi prompts diff ${file} 查看官方改了什么，合并进你的版本后运行 laoshi prompts rebase ${file}`,
      });
    } else {
      findings.push({ file: name, level: "ok", text: `prompts.local/${name}：基于当前的官方 ${file}（${base.version}）` });
    }
  }
  return findings;
}
