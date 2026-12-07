import { billingSummary, businessFields, correlationIdentity, identifier, type BusinessFields } from "../detection/aggregation.js";

export interface LogSearch {
  kind: "trace" | "request" | "run" | "business" | "bill";
  id: string;
}

export function businessSearches(b: BusinessFields): LogSearch[] {
  const plans: LogSearch[] = [];
  if (b.run) plans.push({ kind: "run", id: b.run });
  if (b.businessId) plans.push({ kind: "business", id: b.businessId });
  if (b.event === "alipay_automatic_delivery" && /^\d{4}-\d{2}-\d{2}$/.test(b.date) && identifier(b.merchant || b.tenant))
    plans.push({ kind: "bill", id: b.date });
  return plans;
}

export function matchSearch(plan: LogSearch, original: BusinessFields, fields: Record<string, unknown>, secondsApart: number) {
  const live = correlationIdentity(fields);
  if (plan.kind === "trace") return live.traceId === plan.id;
  if (plan.kind === "request") return live.requestId === plan.id;
  const row = businessFields(fields);
  // Missing dimensions can accompany a different processing step, conflicting dimensions cannot.
  for (const key of ["tenant", "merchant", "environment"] as const) {
    if (original[key] && row[key] && row[key] !== original[key]) return false;
  }
  if (plan.kind === "run") return row.run === plan.id;
  if (plan.kind === "business") return row.businessId === plan.id && row.tenant === original.tenant && row.merchant === original.merchant;
  if (row.date !== original.date) return false;
  if (billingSummary(row)) return !!original.phase && original.phase === row.phase && secondsApart <= 2;
  return original.event === row.event && original.tenant === row.tenant && original.merchant === row.merchant && original.environment === row.environment;
}
