import type { ErrorEvent, Prisma } from "../generated/prisma/client.js";
import { adjacentBillFingerprints, billingSummary, businessFields, scheduledBill } from "./aggregation.js";

export type BillingEvent = Pick<ErrorEvent, "sourceTimestamp" | "dataSourceConnectionId" | "workloadKey" | "originProjectId" | "logEvidenceJson" | "taskId">;
const fields = (row: BillingEvent) => businessFields(row.logEvidenceJson as Record<string, unknown>);
const eventSelect = { sourceTimestamp: true, dataSourceConnectionId: true, workloadKey: true, originProjectId: true, logEvidenceJson: true, taskId: true } as const;
const windowMs = 2000;

// A receipt may precede or follow the merchant checks. Match the actual scheduler
// receipt, then partition by tenant and environment before linking any merchants.
async function nearby(tx: Prisma.TransactionClient, event: BillingEvent, radius: number) {
  return tx.errorEvent.findMany({ where: {
    dataSourceConnectionId: event.dataSourceConnectionId,
    sourceTimestamp: { gte: new Date(+event.sourceTimestamp - radius), lte: new Date(+event.sourceTimestamp + radius) },
    ...(event.workloadKey ? { workloadKey: event.workloadKey } : { originProjectId: event.originProjectId }),
  }, select: eventSelect });
}

function sharesOrigin(a: BillingEvent, b: BillingEvent) {
  if (a.originProjectId && b.originProjectId) return a.originProjectId === b.originProjectId;
  return a.dataSourceConnectionId === b.dataSourceConnectionId && !!a.workloadKey && a.workloadKey === b.workloadKey;
}

export async function failuresForReceipt(tx: Prisma.TransactionClient, receipt: BillingEvent) {
  const summary = fields(receipt);
  return (await nearby(tx, receipt, windowMs)).filter(row => {
    const b = fields(row);
    return row.taskId && scheduledBill(b) && sharesOrigin(receipt, row) && b.date === summary.date && b.service === summary.service
      && !!b.phase && b.phase === summary.phase && (!summary.environment || summary.environment === b.environment)
      && (!summary.tenant || summary.tenant === b.tenant) && (!summary.merchant || summary.merchant === b.merchant);
  });
}

export async function linkedBillingTaskIds(tx: Prisma.TransactionClient, event: BillingEvent) {
  const b = fields(event);
  if (!scheduledBill(b) || !(event.originProjectId || event.workloadKey)) return [];
  const ids = new Set<string>();
  const neighbors = await tx.errorEvent.findMany({ where: {
    OR: [
      ...(event.originProjectId ? [{ originProjectId: event.originProjectId }] : []),
      ...(event.workloadKey ? [{ dataSourceConnectionId: event.dataSourceConnectionId, workloadKey: event.workloadKey }] : []),
    ],
    taskId: { not: null }, fingerprint: { in: adjacentBillFingerprints(b) },
  }, select: eventSelect });
  for (const row of neighbors) {
    if (row.taskId && sharesOrigin(event, row) && scheduledBill(fields(row))) ids.add(row.taskId);
  }
  for (const receipt of await nearby(tx, event, windowMs)) {
    const summary = fields(receipt);
    if (!billingSummary(summary) || !sharesOrigin(event, receipt) || !b.phase || b.phase !== summary.phase || b.date !== summary.date
      || b.service !== summary.service || (summary.environment && summary.environment !== b.environment)
      || (summary.tenant && summary.tenant !== b.tenant) || (summary.merchant && summary.merchant !== b.merchant)) continue;
    for (const row of await failuresForReceipt(tx, receipt)) {
      const other = fields(row);
      if (row.taskId && sharesOrigin(event, row) && b.environment === other.environment && b.tenant === other.tenant) ids.add(row.taskId);
    }
  }
  return [...ids];
}
