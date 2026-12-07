import type { PrismaClient } from "../generated/prisma/client.js";

export class WorkspaceAutomationService {
  constructor(private readonly prisma: PrismaClient) {}

  async set(userId: string, workspaceId: string, enabled: boolean): Promise<{ automationEnabled: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.groupWorkspace.updateMany({ where: { id: workspaceId, group: { connection: { userId, status: "ACTIVE" } } }, data: { automationEnabled: enabled } });
      if (updated.count !== 1) throw new Error("Workspace not found");
      if (!enabled) {
        await tx.sLSConsumerState.updateMany({ where: { connection: { workspaceId } }, data: { status: "STOPPED", workerId: null, leaseExpiresAt: null, shardAssignments: [] } });
      }
      return { automationEnabled: enabled };
    });
  }
}
