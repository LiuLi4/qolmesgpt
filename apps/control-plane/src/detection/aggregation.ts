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
    trigger: field("trigger"), phase: field("phase"), check: field("check_status", "checkStatus"), status: field("status"),
    businessId: identifier(field("business_id", "businessId")), service: field("service"),
  };
}
export type BusinessFields = ReturnType<typeof businessFields>;

export function billingSummary(b: BusinessFields) {
  return b.event === "alipay_schedule" && b.status === "failed" && b.code === "AUTOMATIC_DELIVERY_INCOMPLETE";
}

export function scheduledBill(b: BusinessFields) {
  return b.event === "alipay_automatic_delivery" && b.trigger === "scheduled" && b.check === "FAIL"
    && !!b.code && !!b.merchant && !!b.environment && !!b.service && validBillDate(b.date);
}

function validBillDate(date: string) {
  const day = Date.parse(date + "T00:00:00Z");
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === date;
}

export function adjacentBillFingerprints(b: BusinessFields) {
  return [-1, 0, 1].map(offset => {
    const date = new Date(Date.parse(b.date) + offset * 86_400_000).toISOString().slice(0, 10);
    return dimensionHash(businessFingerprint({ ...b, date })!);
  });
}

function dimensionHash(dimensions: string[]) {
  return "business:" + createHash("sha256").update(JSON.stringify(dimensions)).digest("hex");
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
  const fingerprint = dimensions ? dimensionHash(dimensions) : createHash("sha256").update(JSON.stringify([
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

/** Summarize only the supplied failure records; context rows can repeat triggers. */
export function billingDetails(records: readonly unknown[]) {
  const groups = new Map<string, { merchant: string; tenant: string; date: string; code: string; occurrences: number }>();
  for (const record of records) {
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    const b = businessFields(record as Record<string, unknown>);
    if (!scheduledBill(b)) continue;
    const key = JSON.stringify([b.environment, b.service, b.tenant, b.merchant, b.date, b.code]);
    const row = groups.get(key) ?? { merchant: b.merchant, tenant: b.tenant, date: b.date, code: b.code, occurrences: 0 };
    row.occurrences++;
    groups.set(key, row);
  }
  return [...groups.values()].sort((a, b) => a.date.localeCompare(b.date) || a.merchant.localeCompare(b.merchant) || a.code.localeCompare(b.code));
}
