// `laoshi board [--port <端口>] [--repo <目录>] [--read-only] [--no-open]`:
// serves the shared Web requirement board (`ui/web/board.ts`) backed by `engine/src/api.ts`,
// usable standalone or embedded by a platform's web UI plugin.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiFile, apiList, apiRun, apiStatus, type ListItem } from "./api.js";
import { acceptanceText, type Answer, buildChecklist, type Checklist, readEvidenceFile, recordAcceptance, verdictOf } from "./checklist.js";
import { type AuditCategory, auditEventsFile, readAuditEvents } from "./audit.js";
import { DEFAULT_CONFIG, loadConfig, type PipelineConfig } from "./config.js";
import { configView } from "./config-view.js";
import { loadInstallPolicy } from "./governance-cmd.js";
import { summarizeGovernance } from "./governance-report.js";
import { apiHistory, type RequirementHistory } from "./history.js";
import { setWorktreeCacheMs } from "./features.js";
import { defaultConfigPath } from "./locations.js";
import { scanOutcomes } from "./outcomes.js";
import { readEvents, readRuns, runsFile } from "./records.js";
import { ensureReviewServer, keyOf, reviewUrl } from "./review.js";
import { loadRuntimeFactory, wordsFor } from "./runtime-loader.js";
import { parsePeriod, summarizeRuns } from "./stats.js";
import { howToTry, tryRequirement, type TryResult } from "./try.js";
import type { RequirementView } from "../../ui/shared/view-model.js";
import { renderBoardHtml, renderBoardOverview } from "../../ui/web/board.js";

const ALLOWED_ACTIONS = new Set(["approve", "stop", "resume", "verify", "sync", "start", "reply", "change", "handover"]);

export function toRequirementView(item: ListItem): RequirementView {
  return {
    key: item.key,
    repo: item.repo,
    sourceRepo: item.sourceRepo,
    project: item.project,
    featureDir: item.featureDir,
    title: item.title,
    branch: item.branch,
    type: item.type,
    profile: item.profile,
    stage: item.stage,
    status: item.status,
    attention: item.attention,
    running: item.running,
    updatedAt: item.updatedAt,
    startedBy: item.startedBy,
    owner: item.owner ?? null,
    hasPrototype: item.hasPrototype,
    current: item.current,
    nowText: item.nowText ?? null,
    waiting: item.waiting,
  };
}

export interface AcceptanceView {
  checklist: Checklist;
  howTo: string[];
  hasAcceptanceRecord: boolean;
}

export interface AcceptanceSubmitResult {
  ok: boolean;
  verdict?: "通过" | "不通过";
  committed?: boolean;
  missing?: string[];
  message: string;
}

export interface BoardHandlers {
  list: () => RequirementView[];
  detail: (repo: string, feature: string) => unknown;
  file: (repo: string, feature: string, file: string) => unknown;
  run: (input: { action: string; repo: string; featureDir: string; text?: string; to?: string; note?: string; verifyEnv?: string }) => { ok: boolean; message: string };
  history?: (repo: string, feature: string) => RequirementHistory | unknown;
  acceptance?: (repo: string, feature: string) => AcceptanceView;
  /** O-U4: an evidence file (screenshot, log) inside the requirement's feature directory. */
  evidence?: (repo: string, feature: string, file: string) => { contentType: string; data: Buffer } | null;
  submitAcceptance?: (input: { repo: string; featureDir: string; reviewer: string; answers: Answer[] }) => AcceptanceSubmitResult;
  tryRun?: (input: { repo: string; featureDir: string; stop?: boolean }) => Promise<TryResult>;
  stats?: (input: { since?: string | null; month?: string | null }) => unknown;
  governance?: (input: { since?: string | null; month?: string | null; user?: string | null; project?: string | null; category?: AuditCategory | null }) => unknown;
  config?: (repo?: string | null) => unknown;
  reviewUrl?: (input: { repo: string; featureDir: string; page: "prototype" | "code" | "check"; readOnly: boolean }) => Promise<{ url: string }>;
}

export interface BoardServerOptions {
  handlers: BoardHandlers;
  platformName?: string;
  readOnly?: boolean;
  csrfToken?: string;
  /** O-U1: how often the event stream checks the list for changes (default 2 s). */
  liveIntervalMs?: number;
}

/** O-U1: what makes a list entry "changed" for an open page. */
function entrySignature(item: RequirementView): string {
  return JSON.stringify([item.stage, item.status, item.attention ?? null, Boolean(item.running), item.updatedAt, item.waiting ?? null, item.title]);
}

/** Keys whose entry is new, gone, or different between two snapshots. */
export function changedKeys(before: Map<string, string>, after: Map<string, string>): string[] {
  const keys = new Set<string>();
  for (const [k, v] of after) if (before.get(k) !== v) keys.add(k);
  for (const k of before.keys()) if (!after.has(k)) keys.add(k);
  return [...keys];
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(new Error("无效的 JSON 请求体"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

const SAFE_PREFIX = /^\/[a-zA-Z0-9/_-]+$/;
const SAFE_HOST = /^[a-zA-Z0-9_-]{1,32}$/;

function proxyPrefixOf(req: http.IncomingMessage): string {
  const raw = req.headers["x-laoshi-prefix"];
  const val = (Array.isArray(raw) ? raw[0] : raw ?? "").trim().replace(/\/+$/, "");
  return SAFE_PREFIX.test(val) ? val : "";
}

function embedHostOf(req: http.IncomingMessage): string | undefined {
  const raw = req.headers["x-laoshi-host"];
  const val = (Array.isArray(raw) ? raw[0] : raw ?? "").trim().toLowerCase();
  return SAFE_HOST.test(val) ? val : undefined;
}

/** Creates an HTTP server for the shared requirement board and its local JSON API. */
export function createBoardServer(options: BoardServerOptions): { server: http.Server; csrfToken: string } {
  const csrfToken = options.csrfToken ?? crypto.randomBytes(16).toString("hex");
  const readOnly = Boolean(options.readOnly);
  const platformName = options.platformName ?? "laoshi";

  // O-U1: one timer for all open pages, running only while at least one listens.
  const listeners = new Set<http.ServerResponse>();
  let snapshot: Map<string, string> | null = null;
  let liveTimer: NodeJS.Timeout | null = null;
  let pingTimer: NodeJS.Timeout | null = null;
  const takeSnapshot = () => new Map(options.handlers.list().map((i) => [i.key, entrySignature(i)]));
  const broadcast = (event: string, data: unknown) => {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of listeners) res.write(chunk);
  };
  const tick = () => {
    try {
      const next = takeSnapshot();
      const keys = snapshot ? changedKeys(snapshot, next) : [];
      snapshot = next;
      if (keys.length > 0) broadcast("change", { keys });
    } catch {
      // A requirement being written right now: the next tick sees it.
    }
  };
  const stopLive = () => {
    if (liveTimer) clearInterval(liveTimer);
    if (pingTimer) clearInterval(pingTimer);
    liveTimer = pingTimer = null;
    snapshot = null;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    try {
      if (req.method === "GET" && url.pathname === "/api/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
        res.write("retry: 5000\nevent: ready\ndata: {}\n\n");
        listeners.add(res);
        if (!liveTimer) {
          try {
            snapshot = takeSnapshot();
          } catch {
            snapshot = null;
          }
          liveTimer = setInterval(tick, options.liveIntervalMs ?? 2_000);
          liveTimer.unref?.();
          pingTimer = setInterval(() => {
            for (const r of listeners) r.write(": ping\n\n");
          }, 20_000);
          pingTimer.unref?.();
        }
        req.on("close", () => {
          listeners.delete(res);
          if (listeners.size === 0) stopLive();
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/overview") {
        sendJson(res, 200, renderBoardOverview(options.handlers.list(), { platformName, readOnly }));
        return;
      }
      if (req.method === "GET" && url.pathname === "/") {
        const items = options.handlers.list();
        const prefix = proxyPrefixOf(req);
        const themeParam = url.searchParams.get("theme");
        const initialTheme = themeParam === "light" || themeParam === "dark" ? themeParam : undefined;
        const html = renderBoardHtml(items, {
          title: "laoshi · 需求看板",
          platformName,
          readOnly,
          apiBase: prefix ? `${prefix}/api` : "/api",
          csrfToken,
          embedHost: embedHostOf(req),
          initialTheme,
        });
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        res.end(html);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/list") {
        sendJson(res, 200, { items: options.handlers.list() });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/session-requirement") {
        const sessionId = (url.searchParams.get("sessionId") ?? "").trim();
        if (!sessionId) {
          sendJson(res, 400, { error: "缺少 sessionId 参数" });
          return;
        }
        const items = options.handlers.list();
        for (const item of items) {
          try {
            const detail = options.handlers.detail(item.repo, item.featureDir) as {
              run?: { originAgentId?: string | null } | null;
              steps?: Array<{ agentId?: string | null }> | null;
            } | null;
            const matchedOrigin = detail?.run?.originAgentId === sessionId;
            const matchedStep = Boolean(detail?.steps?.some((s) => s.agentId === sessionId));
            if (matchedOrigin || matchedStep) {
              sendJson(res, 200, {
                matched: true,
                key: item.key || `${item.repo}::${item.featureDir}`,
                repo: item.repo,
                featureDir: item.featureDir,
                title: item.title,
                stage: item.stage,
              });
              return;
            }
          } catch {
            // One unreadable or deleted worktree must not block session lookup for others.
          }
        }
        sendJson(res, 200, { matched: false });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/detail") {
        const repo = url.searchParams.get("repo") ?? "";
        const feature = url.searchParams.get("feature") ?? "";
        if (!repo || !feature) {
          sendJson(res, 400, { error: "缺少 repo 或 feature 参数" });
          return;
        }
        sendJson(res, 200, options.handlers.detail(repo, feature));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/file") {
        const repo = url.searchParams.get("repo") ?? "";
        const feature = url.searchParams.get("feature") ?? "";
        const file = url.searchParams.get("file") ?? "";
        if (!repo || !feature || !file) {
          sendJson(res, 400, { error: "缺少 repo、feature 或 file 参数" });
          return;
        }
        sendJson(res, 200, options.handlers.file(repo, feature, file));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/acceptance") {
        const repo = url.searchParams.get("repo") ?? "";
        const feature = url.searchParams.get("feature") ?? "";
        if (!repo || !feature) {
          sendJson(res, 400, { error: "缺少 repo 或 feature 参数" });
          return;
        }
        if (!options.handlers.acceptance) {
          sendJson(res, 404, { error: "当前看板未启用验收工作台" });
          return;
        }
        sendJson(res, 200, options.handlers.acceptance(repo, feature));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/evidence") {
        // O-U4: a screenshot or log of the acceptance evidence. Only for a requirement in the list,
        // and only files inside its feature directory.
        const repo = url.searchParams.get("repo") ?? "";
        const feature = url.searchParams.get("feature") ?? "";
        const file = url.searchParams.get("path") ?? "";
        const known = options.handlers.list().some((i) => (i.repo === repo || i.sourceRepo === repo) && i.featureDir === feature);
        const found = known && options.handlers.evidence ? options.handlers.evidence(repo, feature, file) : null;
        if (!found) {
          sendJson(res, 404, { error: "没有这个证据文件" });
          return;
        }
        res.writeHead(200, { "Content-Type": found.contentType, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" });
        res.end(found.data);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/history") {
        const repo = url.searchParams.get("repo") ?? "";
        const feature = url.searchParams.get("feature") ?? "";
        if (!repo || !feature) {
          sendJson(res, 400, { error: "缺少 repo 或 feature 参数" });
          return;
        }
        if (!options.handlers.history) {
          sendJson(res, 404, { error: "当前看板未启用变更历史" });
          return;
        }
        sendJson(res, 200, options.handlers.history(repo, feature));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/stats") {
        if (!options.handlers.stats) {
          sendJson(res, 404, { error: "当前看板未启用使用统计" });
          return;
        }
        const since = url.searchParams.get("since");
        const month = url.searchParams.get("month");
        sendJson(res, 200, options.handlers.stats({ since, month }));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/governance") {
        if (!options.handlers.governance) {
          sendJson(res, 404, { error: "当前看板未启用合规与安全统计" });
          return;
        }
        const since = url.searchParams.get("since");
        const month = url.searchParams.get("month");
        const user = url.searchParams.get("user") || null;
        const project = url.searchParams.get("project") || null;
        const category = url.searchParams.get("category") || null;
        if (category && !["deviation", "security", "policy"].includes(category)) {
          sendJson(res, 400, { error: "无效的 category 参数" });
          return;
        }
        sendJson(res, 200, options.handlers.governance({ since, month, user, project, category: category as AuditCategory | null }));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/config") {
        if (!options.handlers.config) {
          sendJson(res, 404, { error: "当前看板未启用配置查看" });
          return;
        }
        const repo = url.searchParams.get("repo");
        sendJson(res, 200, options.handlers.config(repo || null));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/review-url") {
        const repo = url.searchParams.get("repo") ?? "";
        const feature = url.searchParams.get("feature") ?? "";
        const page = url.searchParams.get("page") ?? "prototype";
        if (!repo || !feature || !["prototype", "code", "check"].includes(page)) {
          sendJson(res, 400, { error: "缺少或无效的 repo、feature 或 page 参数" });
          return;
        }
        if (!options.handlers.reviewUrl) {
          sendJson(res, 404, { error: "当前看板未启用审查页面跳转" });
          return;
        }
        const result = await options.handlers.reviewUrl({
          repo,
          featureDir: feature,
          page: page as "prototype" | "code" | "check",
          readOnly,
        });
        sendJson(res, 200, result);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/try") {
        if (readOnly) {
          sendJson(res, 403, { ok: false, error: "看板当前为只读模式" });
          return;
        }
        if (req.headers["x-laoshi-token"] !== csrfToken) {
          sendJson(res, 403, { ok: false, error: "缺少或无效的令牌" });
          return;
        }
        if (!options.handlers.tryRun) {
          sendJson(res, 404, { ok: false, error: "当前看板未启用一键试用" });
          return;
        }
        const body = await readJsonBody(req);
        const repo = typeof body.repo === "string" ? body.repo : "";
        const featureDir = typeof body.featureDir === "string" ? body.featureDir : "";
        if (!repo || !featureDir) {
          sendJson(res, 400, { ok: false, error: "缺少目标需求" });
          return;
        }
        const result = await options.handlers.tryRun({ repo, featureDir, stop: Boolean(body.stop) });
        sendJson(res, 200, result);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/acceptance") {
        if (readOnly) {
          sendJson(res, 403, { ok: false, error: "看板当前为只读模式" });
          return;
        }
        if (req.headers["x-laoshi-token"] !== csrfToken) {
          sendJson(res, 403, { ok: false, error: "缺少或无效的令牌" });
          return;
        }
        if (!options.handlers.submitAcceptance) {
          sendJson(res, 404, { ok: false, error: "当前看板未启用验收提交" });
          return;
        }
        const body = await readJsonBody(req);
        const repo = typeof body.repo === "string" ? body.repo : "";
        const featureDir = typeof body.featureDir === "string" ? body.featureDir : "";
        const reviewer = typeof body.reviewer === "string" && body.reviewer.trim() ? body.reviewer.trim() : "需求方";
        const answers = Array.isArray(body.answers)
          ? (body.answers as Array<Record<string, unknown>>)
              .filter((a) => typeof a?.id === "string" && ["pass", "fail", "skip"].includes(String(a?.mark)))
              .map((a) => ({ id: String(a.id), mark: String(a.mark) as Answer["mark"], note: typeof a.note === "string" ? a.note : undefined }))
          : [];
        if (!repo || !featureDir) {
          sendJson(res, 400, { ok: false, error: "缺少目标需求" });
          return;
        }
        const result = options.handlers.submitAcceptance({ repo, featureDir, reviewer, answers });
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/action") {
        if (readOnly) {
          sendJson(res, 403, { ok: false, error: "看板当前为只读模式" });
          return;
        }
        if (req.headers["x-laoshi-token"] !== csrfToken) {
          sendJson(res, 403, { ok: false, error: "缺少或无效的令牌" });
          return;
        }
        const body = await readJsonBody(req);
        const action = typeof body.action === "string" ? body.action : "";
        const repo = typeof body.repo === "string" ? body.repo : "";
        const featureDir = typeof body.featureDir === "string" ? body.featureDir : "";
        const text = typeof body.text === "string" ? body.text : undefined;
        const to = typeof body.to === "string" ? body.to : undefined;
        const note = typeof body.note === "string" ? body.note : undefined;
        const verifyEnv = typeof body.verifyEnv === "string" ? body.verifyEnv : undefined;
        if (!ALLOWED_ACTIONS.has(action) || !repo || !featureDir) {
          sendJson(res, 400, { ok: false, error: "无效的操作或缺少目标需求" });
          return;
        }
        if (action === "change" && !text?.trim()) {
          sendJson(res, 400, { ok: false, error: "改动内容是空的", message: "改动内容是空的" });
          return;
        }
        if (action === "handover" && !to?.trim()) {
          sendJson(res, 400, { ok: false, error: "接手人不能为空", message: "接手人不能为空" });
          return;
        }
        const result = options.handlers.run({
          action,
          repo,
          featureDir,
          text,
          to,
          note,
          verifyEnv,
        });
        sendJson(res, 200, result);
        return;
      }
      sendJson(res, 404, { error: "未找到路径" });
    } catch (error) {
      sendJson(res, 500, { ok: false, error: (error as Error).message });
    }
  });

  server.on("close", () => {
    for (const r of listeners) r.end();
    listeners.clear();
    stopLive();
  });
  return { server, csrfToken };
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.unref();
  } catch {
    // Best effort only.
  }
}

function parseArgs(argv: string[]): { port: number; repo: string | null; readOnly: boolean; noOpen: boolean; help: boolean } {
  let port = 0;
  let repo: string | null = null;
  let readOnly = false;
  let noOpen = false;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") help = true;
    else if (a === "--read-only") readOnly = true;
    else if (a === "--no-open") noOpen = true;
    else if (a === "--port" && argv[i + 1]) port = Number(argv[++i]) || 0;
    else if (a.startsWith("--port=")) port = Number(a.slice(7)) || 0;
    else if (a === "--repo" && argv[i + 1]) repo = path.resolve(argv[++i]);
    else if (a.startsWith("--repo=")) repo = path.resolve(a.slice(7));
  }
  return { port, repo, readOnly, noOpen, help };
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if (args.help) {
    console.log("用法：laoshi board [--port <端口>] [--repo <目录>] [--read-only] [--no-open]");
    console.log("在本机打开需求看板网页（展示所有待处理、进行中、待测试与已完成需求，支持查看产物与执行操作）。");
    return 0;
  }
  let platformName = "laoshi";
  try {
    const loaded = loadConfig(defaultConfigPath(), args.repo ?? process.cwd());
    platformName = wordsFor(loaded.config).name;
  } catch {
    platformName = wordsFor(DEFAULT_CONFIG).name;
  }

  const handlers: BoardHandlers = {
    list: () => apiList({ repo: args.repo ?? process.cwd(), all: !args.repo }).map(toRequirementView),
    detail: (repo, feature) => apiStatus(repo, feature),
    file: (repo, feature, file) => apiFile(repo, feature, file),
    history: (repo, feature) => apiHistory(repo, feature),
    run: ({ action, repo, featureDir, text, to, note, verifyEnv }) => {
      if (action === "change") {
        const msg = text?.trim() ?? "";
        if (!msg) return { ok: false, message: "改动内容是空的" };
        return apiRun("reply", repo, featureDir, ["--change", msg]);
      }
      if (action === "handover") {
        const target = to?.trim() ?? "";
        if (!target) return { ok: false, message: "接手人不能为空" };
        return apiRun("handover", repo, featureDir, [target, ...(note?.trim() ? ["--note", note.trim()] : [])]);
      }
      const extra: string[] = [];
      if (verifyEnv) extra.push("--verify-env", verifyEnv);
      if (text) extra.push(text);
      return apiRun(action, repo, featureDir, extra);
    },
    evidence: (repo, feature, file) => readEvidenceFile(path.join(repo, feature), file),
    acceptance: (repo, feature) => {
      const featureAbs = path.join(repo, feature);
      return {
        checklist: buildChecklist(featureAbs),
        howTo: howToTry(featureAbs),
        hasAcceptanceRecord: fs.existsSync(path.join(featureAbs, "acceptance.md")),
      };
    },
    submitAcceptance: ({ repo, featureDir, reviewer, answers }) => {
      const featureAbs = path.join(repo, featureDir);
      const list = buildChecklist(featureAbs);
      const v = verdictOf(list, answers);
      if (v.verdict === "通过" && v.missing.length > 0) {
        return {
          ok: false,
          missing: v.missing.map((i) => i.id),
          message: `还有 ${v.missing.length} 条必验项未勾选（${v.missing.map((i) => i.id).join("、")}），全部核对后才能提交通过。`,
        };
      }
      const prevPath = path.join(featureAbs, "acceptance.md");
      const previous = fs.existsSync(prevPath) ? fs.readFileSync(prevPath, "utf8") : undefined;
      const date = new Date().toISOString().slice(0, 10);
      const text = acceptanceText(list, answers, { verdict: v.verdict, reviewer, date, previous });
      const { committed } = recordAcceptance(repo, featureDir, text);
      return {
        ok: true,
        verdict: v.verdict,
        committed,
        message: `验收结论「${v.verdict}」已写入 acceptance.md${committed ? "并提交" : ""}。`,
      };
    },
    tryRun: async ({ repo, featureDir, stop }) => {
      let config: PipelineConfig = DEFAULT_CONFIG;
      try {
        config = loadConfig(defaultConfigPath(), repo).config;
      } catch {
        // Fallback to default config.
      }
      const runtime = await (await loadRuntimeFactory())({ config, log: () => undefined });
      try {
        return await tryRequirement({ repo, featureDir, stop, runtime, config });
      } finally {
        await runtime.close().catch(() => undefined);
      }
    },
    stats: (input) => {
      scanOutcomes(process.env);
      const file = runsFile(process.env);
      return summarizeRuns(readRuns(file), parsePeriod(input), readEvents(file));
    },
    governance: (input) => {
      scanOutcomes(process.env);
      const file = runsFile(process.env);
      return summarizeGovernance({
        runs: readRuns(file),
        events: readEvents(file),
        auditEvents: readAuditEvents(auditEventsFile(process.env)),
        period: parsePeriod({ since: input.since, month: input.month }),
        policy: loadInstallPolicy(defaultConfigPath()),
        filters: { user: input.user, project: input.project, category: input.category },
      });
    },
    config: (repo) => configView(defaultConfigPath(), repo ?? args.repo ?? null),
    reviewUrl: async ({ repo, featureDir, page, readOnly }) => {
      const key = keyOf(repo, featureDir);
      if (!key) {
        throw new Error(`${featureDir} 不在本机的需求列表中，先运行一次 laoshi index --rebuild`);
      }
      const base = reviewUrl(await ensureReviewServer(), key, readOnly);
      return { url: `${base}${page === "code" ? "code/" : page === "check" ? "check/" : ""}` };
    },
  };

  // O-S1: the board answers the same list many times a minute; keep `git worktree list` briefly.
  setWorktreeCacheMs(3_000);
  const { server } = createBoardServer({ handlers, platformName, readOnly: args.readOnly });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(args.port, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : args.port;
  const url = `http://127.0.0.1:${actualPort}/`;
  console.log(`需求看板已启动：${url}${args.readOnly ? "（只读模式）" : ""}`);
  console.log("按 Ctrl+C 停止。");
  if (!args.noOpen) openBrowser(url);

  await new Promise<void>((resolve) => {
    const stop = () => {
      server.close(() => resolve());
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: Error) => {
      console.error(`启动需求看板失败：${error.message}`);
      process.exit(1);
    },
  );
}
