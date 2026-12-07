import { businessFields, logFields } from "./aggregation.js";
import type { ErrorEvent, Prisma } from "../generated/prisma/client.js";

export async function attachErrorEvent(tx: Prisma.TransactionClient, taskId: string, event: Pick<ErrorEvent, "id" | "fingerprint" | "logEvidenceJson">) {
  const fields = logFields(event.logEvidenceJson as Record<string, unknown>);
  const code = businessFields(fields).code;
  const coded = code.length > 0 && [...code].length <= 200;
  const groupKey = coded ? "code:" + code : "fingerprint:" + event.fingerprint;
  const err = fields.err as { message?: unknown } | null;
  const message = [err?.message, fields.msg, fields.message, fields.content].find(value => typeof value === "string" && value.trim());
  const title = coded ? code : [...String(message ?? "未编码错误")].slice(0, 200).join("");
  const child = await tx.investigationErrorTask.upsert({
    where: { taskId_groupKey: { taskId, groupKey } }, create: { taskId, groupKey, title }, update: {}, select: { id: true },
  });
  await tx.errorEvent.update({ where: { id: event.id }, data: { taskId, errorTaskId: child.id } });
}

// Called inside the parent merge transaction. Keep existing child IDs when the code is new to the winner.
export async function moveTaskEvidence(tx: Prisma.TransactionClient, from: string[], to: string) {
  const children = await tx.investigationErrorTask.findMany({ where: { taskId: { in: from } }, orderBy: { id: "asc" } });
  for (const child of children) {
    const target = await tx.investigationErrorTask.findUnique({ where: { taskId_groupKey: { taskId: to, groupKey: child.groupKey } } });
    if (target) {
      await tx.errorEvent.updateMany({ where: { errorTaskId: child.id }, data: { errorTaskId: target.id } });
      await tx.investigationErrorTask.delete({ where: { id: child.id } });
    } else {
      await tx.investigationErrorTask.update({ where: { id: child.id }, data: { taskId: to } });
    }
  }
  await tx.errorEvent.updateMany({ where: { taskId: { in: from } }, data: { taskId: to } });
}
