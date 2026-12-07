import { createHash } from "node:crypto";

export const REQUEST_WINDOW_MS = 60 * 60_000;
export const AGGREGATION_DELAY_MS = 10_000;

export function logFields(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  let content: Record<string, unknown> = {};
  try {
    const parsed: unknown = typeof record.content === "string" ? JSON.parse(record.content) : record.content;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) content = parsed as Record<string, unknown>;
  } catch { /* Plain text logs have no structured payload. */ }
  return { ...content, ...record };
}

export function identifier(value: unknown): string | null {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.:/-]{1,200}$/.test(value)) return null;
  if (/^[0_.:/-]+$/.test(value) || /^(?:null|undefined|none|n[/-]?a|unknown|nil)$/i.test(value)) return null;
  return value;
}

// Scheduled jobs commonly emit logfmt fields inside a JSON message.
export function businessFields(record: Readonly<Record<string, unknown>>) {
  const fields = logFields(record);
  const message = fields.msg ?? fields.message ?? fields.content;
  const tokens = new Map<string, string>();
  if (typeof message === "string") {
    for (const match of message.slice(0, 8192).matchAll(/(?:^|\s)([a-zA-Z_][\w]*)=(?:"([^"]*)"|([^\s]*))/g)) {
      tokens.set(match[1]!, match[2] ?? match[3] ?? "");
    }
  }
  function field(key: string, alias = key) {
    const value = fields[key] ?? fields[alias] ?? tokens.get(key) ?? tokens.get(alias);
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  }
  return {
    run: identifier(field("run_id", "runId")), event: field("event"), date: field("bill_date", "billDate"),
    merchant: field("merchant_id", "merchantId"), tenant: field("tenant_id", "tenantId"),
    environment: field("source_environment", "sourceEnvironment"), code: field("error_code", "errorCode"),
    phase: field("phase"), check: field("check_status", "checkStatus"), status: field("status"),
    businessId: identifier(field("business_id", "businessId")), service: field("service"),
  };
}
export type BusinessFields = ReturnType<typeof businessFields>;

export function billingSummary(b: BusinessFields) {
  return b.event === "alipay_schedule" && b.status === "failed" && b.code === "AUTOMATIC_DELIVERY_INCOMPLETE";
}

function businessFingerprint(b: BusinessFields) {
  if (!b.event) return null;
  if (b.code && /^\d{4}-\d{2}-\d{2}$/.test(b.date) && (b.merchant || b.tenant)) {
    return [b.event, b.service, b.environment, b.tenant, b.merchant, b.date, b.code];
  }
  if (b.businessId) return [b.event, b.service, b.environment, b.tenant, b.merchant, b.businessId, b.code];
  return null;
}

export function correlationIdentity(fields: Readonly<Record<string, unknown>>) {
  const traceId = identifier(fields.traceId) ?? identifier(fields.trace_id);
  const requestId = identifier(fields.requestId) ?? identifier(fields.request_id);
  const correlationKey = traceId ? `trace:${traceId}` : requestId ? `request:${fields.service ?? ""}:${requestId}` : null;
  return { traceId, requestId, correlationKey };
}

export function normalizeErrorMessage(message: string): string {
  return message.slice(0, 4_096)
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, "<id>")
    .replace(/\b[0-9a-f]{16,}\b/gi, "<id>")
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.+Z-]+/g, "<time>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(/\s+/g, " ").trim();
}

export function aggregationIdentity(record: Readonly<Record<string, unknown>>) {
  const fields = logFields(record);
  const service = String(fields.service ?? "");
  const component = String(fields.component ?? "");
  const error = fields.err ?? fields.error;
  const detail = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const message = String(detail.message ?? fields.msg ?? fields.message ?? (typeof record.content === "string" ? record.content : "unknown error"));
  // Preserve exception type, status and route; only volatile identifiers/numbers in the message are normalized.
  const business = businessFields(fields);
  const dimensions = businessFingerprint(business);
  const fingerprint = dimensions ? "business:" + createHash("sha256").update(JSON.stringify(dimensions)).digest("hex") : createHash("sha256").update(JSON.stringify([
    service, component, detail.type ?? detail.name ?? fields.errorType ?? "", fields.status ?? "",
    fields.method ?? "", fields.route ?? fields.routeTemplate ?? "", normalizeErrorMessage(message),
  ])).digest("hex");
  const identity = correlationIdentity(fields);
  if (!identity.correlationKey && business.run) {
    identity.correlationKey = runCorrelation(business);
  }
  return { ...identity, fingerprint };
}

export function runCorrelation(b: BusinessFields) {
  return b.run ? "run:" + JSON.stringify([b.service, b.environment, b.tenant, b.merchant, b.run]) : null;
}
