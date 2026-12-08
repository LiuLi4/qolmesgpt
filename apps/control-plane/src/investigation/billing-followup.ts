import { businessFields, scheduledBill, type BusinessFields } from "../detection/aggregation.js";
import { evidenceFields, evidenceIdOf } from "./evidence.js";
import type { AliyunSlsAdapter } from "../integrations/sls/adapter.js";
import type { EnabledSlsSource } from "../detection/prisma.js";

export interface Observation { at: string; run: string | null; check: string; phase: string; code: string; evidenceId: string }
export interface BillScope {
  sourceId: string; projectId: string; merchant: string; date: string; tenant: string; environment: string; service: string;
  runs: Set<string>; lastFailure: Observation;
}
function observation(b: BusinessFields, at: string, evidenceId: string): Observation {
  return { at, run: b.run, check: b.check, phase: b.phase.slice(0, 64), code: b.code.slice(0, 200), evidenceId };
}
export function billScopes(logs: readonly unknown[]) {
  const scopes = new Map<string, BillScope>();
  for (const entry of logs) {
    if (!entry || typeof entry !== "object" || !("eventId" in entry) || !("timestamp" in entry) || !("sourceId" in entry) || !("originProjectId" in entry)) continue;
    const b = businessFields(evidenceFields(entry));
    const time = Date.parse(String(entry.timestamp));
    if (!scheduledBill(b) || !/^[A-Za-z0-9_-]{1,100}$/.test(b.merchant) || !Number.isFinite(time) || typeof entry.sourceId !== "string" || typeof entry.originProjectId !== "string") continue;
    const { merchant, date, tenant, environment, service } = b;
    const key = JSON.stringify([entry.sourceId, entry.originProjectId, merchant, date, tenant, environment, service]);
    const failure = observation(b, new Date(time).toISOString(), evidenceIdOf(entry));
    const scope = scopes.get(key) ?? { sourceId: entry.sourceId, projectId: entry.originProjectId, merchant, date, tenant, environment, service, runs: new Set<string>(), lastFailure: failure };
    if (scope.lastFailure.at < failure.at) scope.lastFailure = failure;
    if (b.run) scope.runs.add(b.run);
    scopes.set(key, scope);
  }
  return [...scopes.values()];
}

export async function followBill(scope: BillScope, source: EnabledSlsSource, adapter: Pick<AliyunSlsAdapter, "billingHistory">,
  owner: (record: Record<string, unknown>) => Promise<string | null>, budget: (page: number) => number, now = Date.now()) {
  const start = Math.floor(Date.parse(scope.lastFailure.at) / 1000) * 1000;
  const end = Math.min(Math.floor(now / 1000) * 1000, start + 7 * 86_400_000);
  const range = { from: new Date(start), to: new Date(end) };
  let last = scope.lastFailure;
  let queries = 0, returned = 0, correlated = 0;
  let stop = "window_end";
  pages: for (let page = 0; page < 3 && end > start; page++) {
    const timeout = budget(page);
    if (timeout <= 0) { stop = "budget"; break; }
    queries++;
    const result = await adapter.billingHistory(source, scope.merchant, scope.date, range, page, timeout);
    if (result.status === "failed") { stop = result.errorCode ?? "query_failed"; break; }
    returned += result.records.length;
    for (const row of result.records) {
      const b = businessFields(row);
      const seconds = Number(row.__time__) * 1000;
      const exact = Date.parse(String(row._time_ ?? ""));
      const ms = Math.floor(exact / 1000) * 1000 === seconds ? exact : seconds;
      if (!Number.isFinite(ms) || ms < start || ms >= end || b.event !== "alipay_automatic_delivery" || b.date !== scope.date || b.merchant !== scope.merchant ||
        b.tenant !== scope.tenant || b.environment !== scope.environment || b.service !== scope.service || !b.run || !b.check || await owner(row) !== scope.projectId) continue;
      if (ms <= Date.parse(scope.lastFailure.at) || b.run === scope.lastFailure.run) continue;
      const at = new Date(ms).toISOString();
      const next = observation(b, at, evidenceIdOf({ sourceId: source.id, timestamp: at, log: row }));
      scope.runs.add(b.run);
      correlated++;
      if (at >= last.at) last = next;
      if (b.check === "PASS" || b.check === "FINAL_FAILURE") {
        last = next;
        stop = b.check === "PASS" ? "observed_pass" : "explicit_final_failure";
        break pages;
      }
    }
    if (result.records.length < 100) break;
    if (page === 2) stop = "page_limit";
  }
  return { merchant: scope.merchant, tenant: scope.tenant, environment: scope.environment, date: scope.date, sourceId: scope.sourceId,
    from: range.from.toISOString(), toExclusive: range.to.toISOString(), last, stop, queries, returned, correlated };
}
