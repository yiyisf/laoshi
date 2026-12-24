// The local page for `laoshi survey label` (blind: a model's answers are never sent to it) and
// `laoshi survey confirm`. It listens on this machine only, behind a random token, and ends with
// the command that opened it. Assets: engine/src/review-assets/survey.*.

import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { ENGINE_DIR } from "../locations.js";
import { json, readBody, sameToken, send, sendFile } from "../review.js";
import { locateQuote } from "./cite.js";
import { appendLabel, evidenceHash, type HumanLabel, latestHuman, modelResult, type QueueItem, readLabels, type Verdict, VERDICTS } from "./labels.js";
import { type Answers, CATCH_AT, classify, DEFAULT_CATCH, ERAS, EXPOSURES, isAnswer, QUESTION_IDS, QUESTIONS, unanswerable } from "./questions.js";
import type { Era, RepoHistory } from "./trace.js";
import { chooseFix, readDefectList, readEvidence, readTraces } from "./work.js";

const ASSETS = path.join(ENGINE_DIR, "src", "review-assets");
const SHARED = new Set(["rk-tokens.css", "rk.css", "rk-icons.js", "survey.js", "survey.css"]);

export interface PageOptions {
  dir: string;
  mode: "label" | "confirm";
  /** The defects to go through, in order. */
  items: QueueItem[];
  token: string;
  histories: () => RepoHistory[];
  onClose?: () => void;
  now?: () => Date;
}

function itemOf(o: PageOptions, item: QueueItem) {
  const defect = readDefectList(o.dir).find((d) => d.id === item.id)!;
  const trace = readTraces(o.dir).find((t) => t.id === item.id)!;
  const segments = readEvidence(o.dir, item.id);
  const labels = readLabels(o.dir);
  const model = o.mode === "confirm" ? modelResult(labels, item.id, evidenceHash(segments)) : undefined;
  const blind = o.mode === "confirm" ? latestHuman(labels, item.id, "blind") : undefined;
  return {
    id: item.id,
    why: item.why,
    title: defect.title,
    segments,
    notes: trace.notes,
    fixes: trace.fixes,
    candidates: trace.candidates,
    era: trace.era,
    unanswerable: unanswerable(segments),
    saved: latestHuman(labels, item.id, o.mode === "label" ? "blind" : "confirm") ?? null,
    ...(model
      ? {
          model: {
            answers: model.answers,
            split: model.split,
            replies: model.replies,
            marks: QUESTION_IDS.flatMap((q) =>
              (model.replies[q].cite ?? []).flatMap((c) => {
                const range = locateQuote(segments.find((s) => s.key === c.segment)?.text ?? "", c.quote);
                return range ? [{ q, segment: c.segment, from: range[0], to: range[1] }] : [];
              }),
            ),
          },
        }
      : {}),
    ...(blind ? { blind: blind.answers } : {}),
  };
}

const pick = <T extends string>(list: readonly T[], v: unknown): T | null => (list.includes(v as T) ? (v as T) : null);

export function createSurveyServer(o: PageOptions): http.Server {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error: Error) => json(res, 400, { ok: false, message: error.message }));
  });
  return server;

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const parts = new URL(req.url ?? "/", "http://localhost").pathname.split("/");
    if (parts[1] !== "s" || !parts[2] || !sameToken(parts[2], o.token)) return send(res, 404, "没有这个页面");
    const rest = parts.slice(3).join("/");
    if (req.method === "GET") {
      if (rest === "" && parts.length > 3) return sendFile(res, path.join(ASSETS, "survey.html"));
      if (SHARED.has(rest)) return sendFile(res, path.join(ASSETS, rest));
      if (rest === "api/state") {
        return json(res, 200, { mode: o.mode, questions: QUESTIONS, eras: ERAS, exposures: EXPOSURES, catchAt: CATCH_AT, defaultCatch: DEFAULT_CATCH, verdicts: VERDICTS, items: o.items.map((i) => itemOf(o, i)) });
      }
      return send(res, 404, "没有这个页面");
    }
    if (req.method !== "POST") return send(res, 405, "不支持");
    // A form on another site cannot send this type without asking first.
    if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) return json(res, 415, { ok: false, message: "格式不对" });
    const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
    if (rest === "api/close") {
      json(res, 200, { ok: true });
      o.onClose?.();
      return;
    }
    const item = o.items.find((i) => i.id === body.id);
    if (!item) return json(res, 404, { ok: false, message: "没有这条缺陷" });
    if (rest === "api/fix") {
      const choice = body.hash === null ? null : { repo: String(body.repo), hash: String(body.hash) };
      chooseFix(o.dir, item.id, choice, o.histories());
      return json(res, 200, { ok: true, item: itemOf(o, item) });
    }
    const given = (body.answers ?? {}) as Record<string, unknown>;
    const era = pick<Era>(ERAS, body.era);
    if (!QUESTION_IDS.every((q) => isAnswer(given[q])) || !era) return json(res, 400, { ok: false, message: "六个问题和引入时期都要选" });
    const answers = Object.fromEntries(QUESTION_IDS.map((q) => [q, given[q]])) as Answers;
    const result = classify(answers, era);
    if (rest === "api/preview") return json(res, 200, { ok: true, ...result });
    if (rest === "api/save") {
      const verdicts = Object.fromEntries(Object.entries((body.verdicts ?? {}) as Record<string, unknown>).filter(([q, v]) => QUESTION_IDS.includes(q as never) && pick<Verdict>(VERDICTS, v)));
      const label: HumanLabel = {
        who: "human",
        id: item.id,
        at: (o.now?.() ?? new Date()).toISOString(),
        stage: o.mode === "label" ? "blind" : "confirm",
        answers,
        era,
        exposedBy: pick(EXPOSURES, body.exposedBy),
        catchAt: pick(CATCH_AT, body.catchAt),
        note: typeof body.note === "string" ? body.note.trim().slice(0, 2000) : "",
        ...(Object.keys(verdicts).length > 0 ? { verdicts } : {}),
      };
      appendLabel(o.dir, label);
      return json(res, 200, { ok: true, saved: label, ...result });
    }
    return send(res, 404, "没有这个页面");
  }
}

/** Serves the page until it is closed there or with Ctrl+C. */
export async function servePage(o: Omit<PageOptions, "token" | "onClose">, host: string, opened: (url: string) => void): Promise<void> {
  const token = crypto.randomBytes(18).toString("base64url");
  await new Promise<void>((resolve, reject) => {
    const stop = () => {
      server.close(() => resolve());
      server.closeAllConnections();
    };
    const server = createSurveyServer({ ...o, token, onClose: () => setTimeout(stop, 200) });
    server.on("error", reject);
    server.listen(0, host, () => {
      const { port } = server.address() as { port: number };
      opened(`http://${host.includes(":") ? `[${host}]` : host}:${port}/s/${token}/`);
    });
    process.once("SIGINT", stop);
  });
}
