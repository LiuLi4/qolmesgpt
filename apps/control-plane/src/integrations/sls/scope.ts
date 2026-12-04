import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";

export class SlsRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function uuid(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    throw new SlsRequestError(400, "无效的资源 ID");
  }
  return value.toLowerCase();
}

export async function workspaceScope(db: PrismaClient | Prisma.TransactionClient, userId: string, workspaceId: string, requireReady = false) {
  workspaceId = uuid(workspaceId);
  const workspace = await db.groupWorkspace.findFirst({
    where: { id: workspaceId, group: { connection: { userId, status: "ACTIVE" } } },
    select: { status: true, group: { select: { connectionId: true } } },
  });
  if (!workspace) throw new SlsRequestError(404, "Workspace not found");
  if (requireReady && workspace.status !== "READY") throw new SlsRequestError(409, "请先完成 Workspace 仓库同步");
  return workspace;
}

export async function lockWorkspace(tx: Prisma.TransactionClient, userId: string, workspaceId: string) {
  workspaceId = uuid(workspaceId);
  await tx.$queryRaw`SELECT id FROM "GroupWorkspace" WHERE id = ${workspaceId}::uuid FOR UPDATE`;
  return workspaceScope(tx, userId, workspaceId, true);
}
