import type { PrismaClient } from "../generated/prisma/client.js";

const dayMs = 86_400_000;
export const retentionBatchSize = 500;

export function investigationRetentionDays(value = process.env.QOLMESGPT_RETENTION_DAYS): number {
  if (value === undefined) return 30;
  const days = Number(value);
  if (!/^\d+$/.test(value) || days < 1 || !Number.isSafeInteger(days * dayMs) || !Number.isFinite(new Date(Date.now() - days * dayMs).getTime())) {
    throw new Error("QOLMESGPT_RETENTION_DAYS must be a positive whole number of days");
  }
  return days;
}

export async function pruneInvestigationHistory(db: PrismaClient, cutoff: Date) {
  return db.$transaction(async tx => {
    // Removing a task also removes its result, queue messages and dependent repair records.
    // PostgreSQL detaches its grouped events, which can then be reclaimed independently.
    const tasks = await tx.$executeRaw`
      DELETE FROM "InvestigationTask" WHERE id IN (
        SELECT t.id FROM "InvestigationTask" t
        WHERE t."updatedAt" <= ${cutoff}
          AND NOT EXISTS (SELECT 1 FROM "InvestigationTask" child
            WHERE child."mergedIntoTaskId" = t.id AND child."updatedAt" > ${cutoff})
        ORDER BY t."updatedAt", t.id LIMIT ${retentionBatchSize} FOR UPDATE OF t SKIP LOCKED
      )`;
    // A merged task's trigger can also be evidence for a newer task. Both references matter:
    // deleting a live trigger would cascade to the investigation itself.
    const events = await tx.$executeRaw`
      DELETE FROM "ErrorEvent" WHERE id IN (
        SELECT e.id FROM "ErrorEvent" e
        WHERE e."createdAt" <= ${cutoff} AND e."taskId" IS NULL
          AND NOT EXISTS (SELECT 1 FROM "InvestigationTask" t WHERE t."errorEventId" = e.id)
        ORDER BY e."createdAt", e.id LIMIT ${retentionBatchSize} FOR UPDATE OF e SKIP LOCKED
      )`;
    return { tasks, events };
  }, { timeout: 30_000 });
}
