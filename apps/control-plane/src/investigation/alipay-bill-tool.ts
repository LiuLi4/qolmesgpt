import type { EnabledSlsSource, PrismaSlsDetectionStore } from "../detection/prisma.js";
import type { AliyunSlsAdapter } from "../integrations/sls/adapter.js";
import { billAudit } from "./billing-audit.js";
import { followBill, type BillScope } from "./billing-followup.js";

/** Run only for scopes derived from stored failures in the task's verified workspace and repository. */
export async function queryAlipayBills(workspaceId: string, scopes: BillScope[],
  sourceFor: (id: string) => Promise<EnabledSlsSource | undefined>, sources: Pick<PrismaSlsDetectionStore, "cachedOrigin">,
  adapter: Pick<AliyunSlsAdapter, "billingHistory">, signal: AbortSignal, takeQuery: () => boolean) {
  const billingFollowups = [], billingAudits = [], unqueriedBillingScopes = [], anchors = [];
  const deadline = Date.now() + 15_000;
  for (const scope of scopes.slice(0, 6)) {
    signal.throwIfAborted();
    if (Date.now() >= deadline) {
      unqueriedBillingScopes.push({ merchant: scope.merchant, date: scope.date, reason: "budget" });
      continue;
    }
    const source = await sourceFor(scope.sourceId);
    if (source) {
      const follow = await followBill(scope, source, adapter, row => sources.cachedOrigin(workspaceId, source.id, row), () => {
        const remaining = deadline - Date.now();
        return !signal.aborted && remaining > 0 && takeQuery() ? remaining : 0;
      });
      billingFollowups.push(follow);
      anchors.push({ evidenceId: follow.last.evidenceId, originProjectId: scope.projectId, sourceId: source.id, timestamp: follow.last.at,
        log: { run_id: follow.last.run, merchant_id: scope.merchant, tenant_id: scope.tenant, source_environment: scope.environment, service: scope.service } });
    } else {
      unqueriedBillingScopes.push({ merchant: scope.merchant, date: scope.date, reason: "source_unavailable" });
    }
    signal.throwIfAborted();
    billingAudits.push(await billAudit(workspaceId, scope));
  }
  return { facts: { billingFollowups, billingAudits, unqueriedBillingScopes, omittedBillingScopes: Math.max(0, scopes.length - 6) }, anchors };
}
