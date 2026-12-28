// Process compliance and security audit ledger (0.4 G1, docs/design/governance.md §2).
//
//   <LAOSHI_HOME>/audit/events.jsonl   append-only ledger of flow deviations, security events,
//                                      and policy mismatches (never committed; disabled under
//                                      REQ_KIT_NO_RECORD=1).
//
// Recording is strictly best effort: a write failure never stops or alters a pipeline run.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactText } from "./diagnose.js";
import { type Codebase, codebaseOf, userOf } from "./identity.js";
import { kitHome, kitVersion } from "./locations.js";
import { requirementKey } from "./records.js";

export const AUDIT_SCHEMA = 1;

export type AuditCategory = "deviation" | "security" | "policy";
export type AuditSeverity = "info" | "warn" | "high";

export type AuditEventCode =
  | "phase_skipped"
  | "design_approval_bypassed"
  | "quality_gate_not_configured"
  | "quality_gate_failed_continue"
  | "review_skipped_or_bypassed"
  | "forced_pass"
  | "requirement_changed_no_reapproval"
  | "extension_skipped_or_failed"
  | "stage_record_missing"
  | "policy_mismatch"
  | "secret_scan_hit"
  | "danger_command"
  | "permission_decision";

export const AUDIT_CODE_LABELS: Record<AuditEventCode, string> = {
  phase_skipped: "跳过阶段（仅研发模式）",
  design_approval_bypassed: "跳过或自动放行方案确认",
  quality_gate_not_configured: "未配置质量门检查",
  quality_gate_failed_continue: "质量门仍有失败时继续推进",
  review_skipped_or_bypassed: "跳过评审环节",
  forced_pass: "存在未决问题或非正常完成时放行/标记合并",
  requirement_changed_no_reapproval: "需求变更后未重新确认方案",
  extension_skipped_or_failed: "受控流程扩展跳过或失败后继续",
  stage_record_missing: "阶段登记到流程结束仍没有成功",
  policy_mismatch: "配置或运行结果不符合组织策略",
  secret_scan_hit: "密钥扫描命中疑似敏感信息",
  danger_command: "检测到危险命令",
  permission_decision: "步骤审批操作决定",
};

export interface AuditRequirementRef {
  key: string;
  project: string;
  name: string;
  title: string;
  type: string | null;
  profile: string | null;
}

export interface AuditEvent {
  schema: 1;
  id: string;
  at: string;
  machine: string;
  kitVersion: string;
  user: string;
  codebase: Codebase | null;
  requirement: AuditRequirementRef | null;
  category: AuditCategory;
  code: AuditEventCode;
  severity: AuditSeverity;
  actor: string;
  reason: string | null;
  details: Record<string, unknown>;
}

export interface AuditRequirementInput {
  repo: string;
  featureDir: string;
  sourceRepo?: string | null;
  title?: string | null;
  type?: string | null;
  profile?: string | null;
}

export interface AppendAuditEventInput {
  at?: string;
  machine?: string;
  kitVersion?: string;
  user?: string;
  codebase?: Codebase | null;
  requirement?: AuditRequirementRef | null;
  category: AuditCategory;
  code: AuditEventCode;
  severity: AuditSeverity;
  actor: string;
  reason?: string | null;
  details?: Record<string, unknown>;
}

function real(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function recordingOff(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.REQ_KIT_NO_RECORD === "1" || env.REQ_KIT_NO_RECORD === "true";
}

export function auditDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(kitHome(env), "audit");
}

export function auditEventsFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(auditDir(env), "events.jsonl");
}

/** Builds normalized codebase & requirement metadata for audit events from a requirement location. */
export function auditRequirementOf(input: AuditRequirementInput): { codebase: Codebase; requirement: AuditRequirementRef } {
  const fd = input.featureDir.split(path.sep).join("/");
  const source = input.sourceRepo ?? input.repo;
  let title = input.title?.trim() || "";
  if (!title) {
    title = path.basename(fd);
    try {
      const m = /^#\s+(.+)$/m.exec(fs.readFileSync(path.join(input.repo, fd, "spec.md"), "utf8"));
      if (m) title = m[1].trim();
    } catch {
      // Missing spec.md falls back to directory name.
    }
  }
  return {
    codebase: codebaseOf(source),
    requirement: {
      key: requirementKey(source, fd),
      project: path.basename(real(source)),
      name: path.basename(fd),
      title,
      type: input.type ?? null,
      profile: input.profile ?? null,
    },
  };
}

function redactAuditText(text: string): string {
  return redactText(text).replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:)\S+?(@)/gi, "$1***$2");
}

/** Recursively redacts secrets, tokens, and credentials embedded in audit payloads. */
export function redactAuditValue(value: unknown): unknown {
  if (typeof value === "string") return redactAuditText(value);
  if (Array.isArray(value)) return value.map((item) => redactAuditValue(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactAuditValue(v);
    }
    return out;
  }
  return value;
}

function makeAuditId(at: string): string {
  const compact = at.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const suffix = crypto.randomBytes(4).toString("hex");
  return `aud_${compact}_${suffix}`;
}

function normalizeDetails(raw: Record<string, unknown> | undefined): Record<string, unknown> {
  const redacted = redactAuditValue(raw ?? {});
  if (!redacted || typeof redacted !== "object" || Array.isArray(redacted)) return {};
  const details = redacted as Record<string, unknown>;
  if (typeof details.commandPreview === "string") {
    details.commandPreview = details.commandPreview.slice(0, 200);
  }
  return details;
}

/** Appends one audit event to `<LAOSHI_HOME>/audit/events.jsonl`. Never throws. */
export function appendAuditEvent(input: AppendAuditEventInput, env: NodeJS.ProcessEnv = process.env): AuditEvent | null {
  if (recordingOff(env)) return null;
  const at = input.at ?? new Date().toISOString();
  const rawReason = typeof input.reason === "string" ? input.reason.trim() : "";
  const reason = rawReason ? redactAuditText(rawReason).slice(0, 500) : null;
  const event: AuditEvent = {
    schema: AUDIT_SCHEMA,
    id: makeAuditId(at),
    at,
    machine: input.machine ?? os.hostname(),
    kitVersion: input.kitVersion ?? kitVersion(),
    user: input.user ?? userOf(env),
    codebase: input.codebase ?? null,
    requirement: input.requirement ?? null,
    category: input.category,
    code: input.code,
    severity: input.severity,
    actor: input.actor,
    reason,
    details: normalizeDetails(input.details),
  };
  try {
    fs.mkdirSync(auditDir(env), { recursive: true });
    fs.appendFileSync(auditEventsFile(env), `${JSON.stringify(event)}\n`, "utf8");
    return event;
  } catch {
    // Audit ledger is best effort; pipeline execution must never fail on ledger I/O.
    return null;
  }
}

/** Reads audit events from a JSONL ledger file. Blank, torn, or unknown-schema lines are skipped. */
export function readAuditEvents(file: string = auditEventsFile()): AuditEvent[] {
  if (!fs.existsSync(file)) return [];
  const out: AuditEvent[] = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as AuditEvent;
      if (
        e &&
        e.schema === AUDIT_SCHEMA &&
        typeof e.id === "string" &&
        typeof e.at === "string" &&
        typeof e.category === "string" &&
        typeof e.code === "string"
      ) {
        out.push(e);
      }
    } catch {
      // Torn line from interrupted write.
    }
  }
  return out;
}

/** Deduplicates audit events by stable ID and sorts chronologically. */
export function dedupeAuditEvents(events: AuditEvent[]): AuditEvent[] {
  const byId = new Map<string, AuditEvent>();
  for (const e of events) {
    if (!byId.has(e.id)) byId.set(e.id, e);
  }
  return [...byId.values()].sort((a, b) => a.at.localeCompare(b.at));
}
