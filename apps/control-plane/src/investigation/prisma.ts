import { cachedWorkloadOrigin, workloadIdentity } from "./workload-origin.js";
import { loadTaskEvidence, type EvidenceSummary } from "./evidence.js";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";

export interface InvestigationJob {
  readonly outboxId: string;
  readonly taskId: string;
  readonly projectId: string | null;
  readonly workspaceId?: string | null;
  readonly repositories?: readonly { id: string; projectPath: string; workspacePath: string | null; branch?: string; externalProjectId?: string }[];
  readonly originProjectId?: string | null;
  readonly triggerSourceId?: string;
  readonly errorEventId: string;
  readonly errorEvidence: Prisma.JsonValue;
  readonly relatedLogs: readonly Prisma.JsonValue[];
  readonly evidenceVersion: number;
  readonly repositoryConfigVersion?: number;
  readonly evidenceSummary?: EvidenceSummary;
  readonly projectPath: string;
  readonly workspacePath: string | null;
  readonly attempts: number;
}

export interface InvestigationResult {
  readonly summary: string;
  readonly rootCause: string;
  readonly codeContext: string[];
  readonly proposedFix: string;
  readonly confidence: "low" | "medium" | "high";
  readonly affectedProjectIds?: string[];
}

export class PrismaInvestigationStore {
  constructor(private readonly prisma: PrismaClient, private readonly claimTaskId?: string) {}

  async claim(owner: string, now = new Date(), leaseMs = 300_000): Promise<InvestigationJob | null> {
    return this.prisma.$transaction(async (tx) => {
      const candidate = await tx.outboxMessage.findFirst({
        where: {
          eventType: "InvestigationRequested",
          aggregateId: this.claimTaskId,
          task: { OR: [{ workspaceId: null }, { workspace: { automationEnabled: true } }], mergedIntoTaskId: null, status: { in: ["INVESTIGATION_PENDING", "INVESTIGATING"] }, approvals: { none: {} } },
          availableAt: { lte: now },
          OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - leaseMs) } }],
        },
        orderBy: { createdAt: "asc" },
        select: { id: true, aggregateId: true, attempts: true },
      });
      if (!candidate) return null;
      await tx.$queryRaw`SELECT id FROM "InvestigationTask" WHERE id = ${candidate.aggregateId}::uuid FOR UPDATE`;
      const enabled = await tx.investigationTask.findFirst({ where: { id: candidate.aggregateId, mergedIntoTaskId: null, status: { in: ["INVESTIGATION_PENDING", "INVESTIGATING"] }, approvals: { none: {} }, OR: [{ workspaceId: null }, { workspace: { automationEnabled: true } }] }, select: { id: true } });
      if (!enabled) return null;
      const claimed = await tx.outboxMessage.updateMany({
        where: { id: candidate.id, OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - leaseMs) } }] },
        data: { claimedAt: now, claimOwner: owner, attempts: { increment: 1 } },
      });
      if (claimed.count !== 1) return null;
      const task = await tx.investigationTask.findUnique({
        where: { id: candidate.aggregateId },
        select: {
          id: true,
          projectId: true,
          workspaceId: true,
          workspace: { select: { repositoryConfigVersion: true, relativePath: true, group: { select: { fullPath: true } }, repositories: { where: { active: true }, select: { investigationBranch: true, checkoutPath: true, checkoutStatus: true, project: { select: { id: true, externalProjectId: true, pathWithNamespace: true } } } } } },
          errorEventId: true,
          errorEvent: { select: { logEvidenceJson: true, originProjectId: true, dataSourceConnectionId: true, sourceTimestamp: true, traceId: true, requestId: true } },
          evidenceVersion: true,
          project: { select: { pathWithNamespace: true, workspace: { select: { relativePath: true } } } },
        },
      });
      if (!task) return null;
      const snapshot = await loadTaskEvidence(tx, task.id);

      await tx.investigationTask.updateMany({ where: { id: task.id, status: "INVESTIGATION_PENDING" }, data: { status: "INVESTIGATING" } });
      return {
        outboxId: candidate.id,
        taskId: task.id,
        projectId: task.projectId,
        workspaceId: task.workspaceId,
        repositoryConfigVersion: task.workspace?.repositoryConfigVersion,
        repositories: task.workspace?.repositories.map(({ project, investigationBranch, checkoutStatus, checkoutPath }) => ({ id: project.id, externalProjectId: project.externalProjectId, branch: investigationBranch, projectPath: project.pathWithNamespace, workspacePath: checkoutStatus === "READY" ? checkoutPath : null })),
        errorEventId: task.errorEventId,
        triggerSourceId: task.errorEvent.dataSourceConnectionId,
        originProjectId: task.errorEvent.originProjectId,
        errorEvidence: task.errorEvent.logEvidenceJson,
        relatedLogs: snapshot.logs.some((log) => log && typeof log === "object" && "eventId" in log && log.eventId === task.errorEventId) ? snapshot.logs : [
          { eventId: task.errorEventId, sourceId: task.errorEvent.dataSourceConnectionId, originProjectId: task.errorEvent.originProjectId, timestamp: task.errorEvent.sourceTimestamp.toISOString(), traceId: task.errorEvent.traceId, requestId: task.errorEvent.requestId, log: task.errorEvent.logEvidenceJson },
          ...snapshot.logs.slice(0, 199),
        ],
        evidenceSummary: snapshot.summary,
        evidenceVersion: task.evidenceVersion,
        projectPath: task.workspace?.group.fullPath ?? task.project?.pathWithNamespace ?? "Unknown scope",
        workspacePath: task.workspace?.relativePath ?? task.project?.workspace?.relativePath ?? null,
        attempts: candidate.attempts + 1,
      };
    });
  }

  /** Fence repository identification against configuration changes, pause, and outbox lease loss. */
  async recordOrigin(job: InvestigationJob, owner: string, resolved: string | null, reason?: string): Promise<InvestigationJob | null> {
    const { workspaceId, triggerSourceId } = job;
    if (!workspaceId || !triggerSourceId) throw new Error("Workspace investigation source missing");
    const workloadKey = workloadIdentity(job.errorEvidence);
    return this.prisma.$transaction(async tx => {
      const [workspace] = await tx.$queryRaw<{ repositoryConfigVersion: number; automationEnabled: boolean }[]>`
        SELECT "repositoryConfigVersion", "automationEnabled" FROM "GroupWorkspace" WHERE id = ${workspaceId}::uuid FOR SHARE`;
      const [task] = await tx.$queryRaw<{ evidenceVersion: number }[]>`
        SELECT "evidenceVersion" FROM "InvestigationTask" WHERE id = ${job.taskId}::uuid AND "workspaceId" = ${workspaceId}::uuid AND status = 'INVESTIGATING' FOR UPDATE`;
      if (!workspace?.automationEnabled || !task || !await tx.outboxMessage.findFirst({ where: { id: job.outboxId, aggregateId: job.taskId, claimOwner: owner } })) {
        throw new Error("Investigation outbox lease lost");
      }
      if (workspace.repositoryConfigVersion !== job.repositoryConfigVersion || task.evidenceVersion !== job.evidenceVersion) {
        await tx.investigationTask.update({ where: { id: job.taskId }, data: { status: "INVESTIGATION_PENDING" } });
        await tx.outboxMessage.update({ where: { id: job.outboxId }, data: { claimOwner: null, claimedAt: null, attempts: 0 } });
        return null;
      }
      const confirmed = workloadKey && resolved && await cachedWorkloadOrigin(tx, workspaceId, triggerSourceId, job.errorEvidence) === resolved ? resolved : null;
      await tx.errorEvent.update({
        where: { id: job.errorEventId, dataSourceConnectionId: triggerSourceId },
        data: { originProjectId: confirmed, workloadKey },
      });
      if (!confirmed) {
        await tx.investigationTask.update({ where: { id: job.taskId }, data: {
          status: "PENDING_IDENTIFICATION", analyzedVersion: 0, investigationResultJson: {
            ...(reason ? { identificationCode: reason } : {}),
            identificationReason: reason === "METADATA_CONFLICT" ? "运行时元数据存在冲突或超出长度限制，无法确认报错仓库。" : workloadKey ? "现有工作负载与仓库证据尚未确认唯一的报错仓库。" : "触发日志缺少足以识别工作负载的运行时元数据。",
          },
        } });
        await tx.taskRepository.deleteMany({ where: { taskId: job.taskId } });
        await tx.outboxMessage.delete({ where: { id: job.outboxId } });
        return null;
      }
      // Pre-migration events may have no indexed workload key. Recover it only from their own stored evidence.
      const recoveredIds: string[] = [];
      const relatedLogs = job.relatedLogs.map(entry => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry) || entry.sourceId !== triggerSourceId ||
            typeof entry.eventId !== "string" || workloadIdentity(entry.log) !== workloadKey) return entry;
        recoveredIds.push(entry.eventId);
        return { ...entry, originProjectId: confirmed };
      });
      await tx.errorEvent.updateMany({
        where: { taskId: job.taskId, dataSourceConnectionId: triggerSourceId, OR: [
          { workloadKey }, { workloadKey: null, id: { in: recoveredIds } },
        ] },
        data: { workloadKey, originProjectId: confirmed },
      });
      return { ...job, originProjectId: confirmed, relatedLogs };
    });
  }

  async complete(outboxId: string, owner: string, result: InvestigationResult, evidenceVersion: number, repositoryConfigVersion?: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const message = await tx.outboxMessage.findUnique({ where: { id: outboxId }, select: { aggregateId: true, claimOwner: true, task: { select: { workspaceId: true } } } });
      if (!message || message.claimOwner !== owner) throw new Error("Investigation outbox lease lost");
      let configChanged = false;
      if (message.task?.workspaceId && repositoryConfigVersion !== undefined) {
        const [workspace] = await tx.$queryRaw<{ repositoryConfigVersion: number }[]>`
          SELECT "repositoryConfigVersion" FROM "GroupWorkspace" WHERE id = ${message.task.workspaceId}::uuid FOR SHARE`;
        configChanged = workspace?.repositoryConfigVersion !== repositoryConfigVersion;
      }
      await tx.$queryRaw`SELECT id FROM "InvestigationTask" WHERE id = ${message.aggregateId}::uuid FOR UPDATE`;
      if (!(await tx.outboxMessage.findFirst({ where: { id: outboxId, claimOwner: owner } }))) throw new Error("Investigation outbox lease lost");
      const task = await tx.investigationTask.findUniqueOrThrow({ where: { id: message.aggregateId }, select: { workspaceId: true, projectId: true, evidenceVersion: true } });
      if (task.evidenceVersion !== evidenceVersion || configChanged) {
        await tx.investigationTask.update({ where: { id: message.aggregateId }, data: { status: "INVESTIGATION_PENDING", investigationResultJson: Prisma.DbNull, analyzedVersion: 0 } });
        await tx.outboxMessage.update({ where: { id: outboxId }, data: { claimedAt: null, claimOwner: null, attempts: 0, availableAt: new Date(Date.now() + 10_000) } });
        return;
      }
      const targets = [...new Set(result.affectedProjectIds ?? (task.projectId ? [task.projectId] : []))];
      if (task.workspaceId && targets.length) {
        const count = await tx.workspaceRepository.count({ where: { workspaceId: task.workspaceId, active: true, projectId: { in: targets } } });
        if (count !== targets.length) throw new Error("HOLMES_INVALID_REPOSITORY_TARGET");
      } else if (!task.workspaceId && targets.some((id) => id !== task.projectId)) throw new Error("HOLMES_INVALID_REPOSITORY_TARGET");
      await tx.taskRepository.deleteMany({ where: { taskId: message.aggregateId } });
      if (targets.length) await tx.taskRepository.createMany({ data: targets.map((projectId) => ({ taskId: message.aggregateId, projectId })) });
      await tx.investigationTask.update({ where: { id: message.aggregateId }, data: { status: "AWAITING_APPROVAL", investigationResultJson: result as unknown as Prisma.InputJsonValue, analyzedVersion: evidenceVersion } });
      await tx.outboxMessage.delete({ where: { id: outboxId } });
    });
  }

  async isAutomationEnabled(taskId: string): Promise<boolean> {
    return Boolean(await this.prisma.investigationTask.findFirst({ where: { id: taskId, mergedIntoTaskId: null, approvals: { none: {} }, OR: [{ workspaceId: null }, { workspace: { automationEnabled: true } }] }, select: { id: true } }));
  }

  async defer(outboxId: string, owner: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const message = await tx.outboxMessage.findUnique({ where: { id: outboxId }, select: { aggregateId: true, claimOwner: true } });
      if (!message || message.claimOwner !== owner) return;
      await tx.$queryRaw`SELECT id FROM "InvestigationTask" WHERE id = ${message.aggregateId}::uuid FOR UPDATE`;
      const released = await tx.outboxMessage.updateMany({ where: { id: outboxId, claimOwner: owner }, data: { claimedAt: null, claimOwner: null, attempts: { decrement: 1 } } });
      if (released.count) await tx.investigationTask.updateMany({ where: { id: message.aggregateId, mergedIntoTaskId: null, approvals: { none: {} }, status: "INVESTIGATING" }, data: { status: "INVESTIGATION_PENDING" } });
    });
  }

  async retry(taskId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.investigationTask.updateMany({ where: { id: taskId, mergedIntoTaskId: null, status: { in: ["FAILED", "PENDING_IDENTIFICATION", "INVESTIGATION_PENDING", "AWAITING_APPROVAL"] }, approvals: { none: {} }, repairRuns: { none: {} }, OR: [{ workspaceId: null }, { workspace: { automationEnabled: true } }] }, data: { status: "INVESTIGATION_PENDING", investigationResultJson: Prisma.DbNull, analyzedVersion: 0 } });
      if (claimed.count !== 1) throw new Error("Task cannot be retried while investigating, approved or repairing");
      await tx.outboxMessage.deleteMany({ where: { aggregateId: taskId, eventType: "InvestigationRequested" } });
      await tx.outboxMessage.create({ data: { aggregateType: "InvestigationTask", aggregateId: taskId, eventType: "InvestigationRequested", payload: { taskId } } });
    });
  }

  async fail(outboxId: string, owner: string, error: { code: string; message: string }, retryAt: Date | null): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const message = await tx.outboxMessage.findUnique({ where: { id: outboxId }, select: { aggregateId: true, claimOwner: true } });
      if (!message || message.claimOwner !== owner) throw new Error("Investigation outbox lease lost");
      await tx.$queryRaw`SELECT id FROM "InvestigationTask" WHERE id = ${message.aggregateId}::uuid FOR UPDATE`;
      if (!(await tx.outboxMessage.findFirst({ where: { id: outboxId, claimOwner: owner } }))) throw new Error("Investigation outbox lease lost");
      await tx.investigationTask.update({ where: { id: message.aggregateId }, data: { status: retryAt ? "INVESTIGATING" : "FAILED", investigationResultJson: { errorCode: error.code, errorMessage: error.message } } });
      if (retryAt) await tx.outboxMessage.update({ where: { id: outboxId }, data: { claimedAt: null, claimOwner: null, availableAt: retryAt } });
      else await tx.outboxMessage.delete({ where: { id: outboxId } });
    });
  }
}
