// O-P1: laoshi prompts — this machine's prompt overrides (<kit home>/prompts.local).
//
//   laoshi prompts list                 the overrides and whether the shipped prompts changed under them
//   laoshi prompts show <file>          the prompt as the steps get it (overrides applied, words not yet filled in)
//   laoshi prompts override <file>      copy the shipped file to prompts.local to edit it, recording its base
//   laoshi prompts diff <file>          what the shipped file changed since the override's base
//   laoshi prompts rebase <file>        record the current shipped file as the base (after merging its changes)

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { kitVersion, localPromptsDir, PROMPTS_DIR } from "./locations.js";
import { BASE_DIR, baseHeader, overrideFindings, parseOverride, resolvePrompt } from "./prompt-overrides.js";

const USAGE = `用法：
  laoshi prompts list
  laoshi prompts show <文件>        例如 06-code-review.md、types/defect.md
  laoshi prompts override <文件>    复制官方文件到 prompts.local 供修改（记下基于的版本）
  laoshi prompts diff <文件>        官方文件在你的覆盖之后改了什么
  laoshi prompts rebase <文件>      合并完官方的改动后，把当前官方文件记为新的基准
只想改一两段：在 prompts.local 中写 <文件>.replace.md（替换同名的"## "小节）或 <文件>.append.md（追加在末尾）。`;

function shippedPath(file: string): string {
  const full = path.resolve(PROMPTS_DIR, file);
  if (!full.startsWith(path.resolve(PROMPTS_DIR) + path.sep) || !fs.existsSync(full)) throw new Error(`官方提示词中没有 ${file}`);
  return full;
}

export function promptsMain(argv: string[], local = localPromptsDir()): number {
  const [command, file] = argv;
  try {
    switch (command) {
      case "list": {
        const findings = overrideFindings(PROMPTS_DIR, local);
        if (findings.length === 0) console.log(`本机没有提示词覆盖（${local}）`);
        for (const f of findings) console.log(`${f.level === "ok" ? "✓" : "⚠"} ${f.text}${f.fix ? `\n    处理：${f.fix}` : ""}`);
        return 0;
      }
      case "show":
        if (!file) break;
        shippedPath(file);
        console.log(resolvePrompt(PROMPTS_DIR, local, file));
        return 0;
      case "override": {
        if (!file) break;
        const shipped = fs.readFileSync(shippedPath(file), "utf8");
        const target = path.join(local, file);
        if (fs.existsSync(target)) throw new Error(`${target} 已经存在；要改基准用 laoshi prompts rebase ${file}`);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `${baseHeader(kitVersion(), shipped)}\n${shipped}`);
        saveBase(local, file, shipped);
        console.log(`已复制到 ${target}，修改它即可。只改一两段的，建议改用 ${file}.replace.md 或 ${file}.append.md，官方后续的改进会继续生效。`);
        return 0;
      }
      case "rebase": {
        if (!file) break;
        const shipped = fs.readFileSync(shippedPath(file), "utf8");
        const target = path.join(local, file);
        if (!fs.existsSync(target)) throw new Error(`没有 ${target}`);
        const { body } = parseOverride(fs.readFileSync(target, "utf8"));
        fs.writeFileSync(target, `${baseHeader(kitVersion(), shipped)}\n${body}`);
        saveBase(local, file, shipped);
        console.log(`已把 ${kitVersion()} 的官方 ${file} 记为 ${target} 的基准`);
        return 0;
      }
      case "diff": {
        if (!file) break;
        const current = shippedPath(file);
        const base = path.join(local, BASE_DIR, file);
        if (!fs.existsSync(base)) {
          console.log(`没有保存 ${file} 的基准副本（用 laoshi prompts override 创建的覆盖才有）。下面是官方文件与你的覆盖之间的差异：`);
          return gitDiff(current, path.join(local, file));
        }
        return gitDiff(base, current);
      }
      default:
        break;
    }
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
  console.log(USAGE);
  return command && command !== "help" && command !== "--help" ? 1 : 0;
}

function saveBase(local: string, file: string, shipped: string): void {
  const copy = path.join(local, BASE_DIR, file);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.writeFileSync(copy, shipped);
}

function gitDiff(a: string, b: string): number {
  const result = spawnSync("git", ["diff", "--no-index", "--", a, b], { stdio: "inherit" });
  if (result.error) {
    console.log(fs.readFileSync(a, "utf8") === fs.readFileSync(b, "utf8") ? "没有差异" : "两份文件不同（本机没有 git，无法显示逐行差异）");
    return 0;
  }
  return result.status === 1 || result.status === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  process.exit(promptsMain(process.argv.slice(2)));
}
