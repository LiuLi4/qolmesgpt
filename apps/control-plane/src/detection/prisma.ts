import { workloadPrefix } from "@qolmesgpt/contracts";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { decryptSecret, redact, type KeyProvider } from "@qolmesgpt/security";
import { parseEncryptedSecret } from "../integrations/gitlab/types.js";
import { classifySlsError, createSlsClassifier, parseSlsErrorRules, type SlsErrorRules } from "../integrations/sls/classifier.js";
import { failuresForReceipt, linkedBillingTaskIds } from "./billing-incident.js";
import { billingSummary, businessFields, scheduledBill, aggregationIdentity, REQUEST_WINDOW_MS, AGGREGATION_DELAY_MS } from "./aggregation.js";

import { cachedWorkloadOrigin, workloadIdentity } from "../investigation/workload-origin.js";

export interface DetectionLog {
  readonly sourcePositionKey: string;
  readonly record: Readonly<Record<string, string | number>>;
}

export interface EnabledSlsSource {
  readonly id: string;
  readonly revision: number;
  readonly errorRules?: SlsErrorRules;
  readonly enabledAt: Date;
  readonly projectId: string | null;
  readonly workspaceId?: string | null;
  readonly mappedProjectIds?: readonly string[];
  readonly endpoint: string;
  readonly project: string;
  readonly logstore: string;
  readonly consumerGroup: string;
  readonly accessKeyId: string;
  readonly accessKeySecret: string;
  readonly securityToken?: string;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Missing SLS ${field}`);
  return value;
}

function redactText(value: string, secrets: readonly string[]): string {
  let safe = value;
  for (const secret of secrets) if (secret) safe = safe.replaceAll(secret, "[REDACTED]");
  return safe
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+/gi, "$1[REDACTED]")
    .replace(/\b((?:accessKeySecret|access_key_secret|api[_-]?key|token|password)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;"']+)/gi, "$1[REDACTED]");
}

function sanitize(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((item) => sanitize(item, secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitize(item, secrets)]));
  return value;
}

export function evidence(record: Readonly<Record<string, unknown>>, secrets: readonly string[]): Prisma.InputJsonValue {
  const fields = Object.entries(record);
  const identityPriority = (key: string) => {
    if (key.startsWith(workloadPrefix)) return 3;
    if (/^__tag__:_(?:cluster_id|namespace|pod_name|deployment_name|container_name|image_name)_$/.test(key)) return 2;
    return /^(?:kubernetes|k8s\.[a-z]+\.name|container\.image\.name|_?(?:cluster_id|namespace|pod_name|deployment_name|container_name|image_name)_?)$/.test(key) ? 1 : 0;
  };
  fields.sort(([a], [b]) => identityPriority(b) - identityPriority(a));
  const bounded = Object.fromEntries(fields.slice(0, 100).map(([key, value]) => {
    const text = typeof value === "string" ? value.slice(0, 4_096) : value;
    if (key !== "content" || typeof value !== "string") return [key, text];
    if (value.length > 4_096) return [key, "[TRUNCATED]"];
    try {
      return [key, JSON.parse(value) as unknown];
    } catch {
      return [key, text];
    }
  }));
  const safe = object(sanitize(redact(bounded), secrets));
  const limited: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(safe)) {
    const candidate = { ...limited, [key]: value };
    if (JSON.stringify(candidate).length <= 8_192) limited[key] = value;
  }
  return JSON.parse(JSON.stringify(limited)) as Prisma.InputJsonValue;
}

function sourceTimestamp(record: Readonly<Record<string, string | number>>): Date {
  const seconds = Number(record.__time__);
  const date = new Date(seconds * 1_000);
  if (!Number.isFinite(seconds) || Number.isNaN(date.valueOf())) throw new Error("SLS log has no valid source timestamp");
  return date;
}

type Scope = { projectId: string | null; workspaceId?: string | null };
type Group = { id: string; status: string; createdAt: Date };
async function lockScope(tx: Prisma.TransactionClient, scope: Scope): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`investigation:${scope.workspaceId ?? scope.projectId}`}, 0))`;
}
async function findGroup(tx: Prisma.TransactionClient, scope: Scope, identity: { fingerprint: string; correlationKey: string | null; originProjectId: string | null; workloadKey: string | null; dataSourceConnectionId: string }, timestamp: Date, exclude?: string): Promise<Group | null> {
  const base = {
    ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : { projectId: scope.projectId, workspaceId: null }),
    ...(exclude ? { id: { not: exclude } } : {}), mergedIntoTaskId: null,
    status: { in: ["PENDING_IDENTIFICATION", "INVESTIGATION_PENDING", "INVESTIGATING", "AWAITING_APPROVAL"] as ("PENDING_IDENTIFICATION" | "INVESTIGATION_PENDING" | "INVESTIGATING" | "AWAITING_APPROVAL")[] },
    approvals: { none: {} }, repairRuns: { none: {} },
  };
  for (const mode of ["request", "fingerprint"] as const) {
    if (mode === "request" && (!identity.correlationKey || identity.fingerprint.startsWith("business:"))) continue;
    const distributedTrace = mode === "request" && Boolean(identity.correlationKey?.startsWith("trace:"));
    const unknownOrigin = scope.workspaceId && !identity.originProjectId;
    if (unknownOrigin && !identity.workloadKey && !distributedTrace) continue;
    const reportingScope = unknownOrigin
      ? { originProjectId: null, workloadKey: identity.workloadKey, ...(!distributedTrace ? { dataSourceConnectionId: identity.dataSourceConnectionId } : {}) }
      : { originProjectId: distributedTrace && identity.originProjectId ? { not: null } : identity.originProjectId };
    const group = await tx.investigationTask.findFirst({ where: {
      ...base,
      // Cross-repository traces may explain propagation. Fingerprints alone must retain the original reporting repository.
      errorEvent: { ...reportingScope, ...(mode === "request" ? { NOT: { fingerprint: { startsWith: "business:" } } } : {}) },
      ...(mode === "request" ? {
        firstSeenAt: { gte: new Date(timestamp.getTime() - REQUEST_WINDOW_MS) },
        lastSeenAt: { lte: new Date(timestamp.getTime() + REQUEST_WINDOW_MS) },
      } : {}),
      events: { some: mode === "request" ? { correlationKey: identity.correlationKey, ...(identity.correlationKey?.startsWith("trace:") ? {} : { originProjectId: identity.originProjectId }) } : { fingerprint: identity.fingerprint, originProjectId: identity.originProjectId } },
    }, orderBy: { createdAt: "asc" }, select: { id: true, status: true, createdAt: true } });
    if (group) {
      await tx.$queryRaw`SELECT id FROM "InvestigationTask" WHERE id = ${group.id}::uuid FOR UPDATE`;
      const eligible = await tx.investigationTask.findFirst({ where: { ...base, id: group.id }, select: { id: true, status: true, createdAt: true } });
      if (eligible) return eligible;
    }
  }
  return null;
}
async function enqueue(tx: Prisma.TransactionClient, taskId: string, availableAt: Date) {
  await tx.outboxMessage.create({ data: { aggregateType: "InvestigationTask", aggregateId: taskId, eventType: "InvestigationRequested", payload: { taskId }, availableAt } });
}
async function refreshGroup(tx: Prisma.TransactionClient, group: Group): Promise<void> {
  const rows = await tx.$queryRaw<{ count: number; requests: number; first: Date; last: Date }[]>`
    SELECT count(*)::int AS count, count(DISTINCT COALESCE("correlationKey", id::text))::int AS requests,
    min("sourceTimestamp") AS first, max("sourceTimestamp") AS last FROM "ErrorEvent" WHERE "taskId" = ${group.id}::uuid`;
  const stats = rows[0]!;
  const reopen = group.status === "AWAITING_APPROVAL";
  await tx.investigationTask.update({ where: { id: group.id }, data: {
    firstSeenAt: stats.first, lastSeenAt: stats.last, occurrenceCount: stats.count, requestCount: stats.requests,
    evidenceVersion: { increment: 1 }, ...(reopen ? { status: "INVESTIGATION_PENDING", investigationResultJson: Prisma.DbNull, analyzedVersion: 0 } : {}),
  } });
  const availableAt = new Date(Math.min(Date.now() + AGGREGATION_DELAY_MS, group.createdAt.getTime() + 60_000));
  if (reopen) await enqueue(tx, group.id, availableAt);
  else await tx.outboxMessage.updateMany({ where: { aggregateId: group.id, eventType: "InvestigationRequested", claimedAt: null }, data: { availableAt } });
}

async function joinBillingTasks(tx: Prisma.TransactionClient, scope: Scope, ids: string[]) {
  if (!ids.length) return null;
  await tx.$queryRaw(Prisma.sql`SELECT id FROM "InvestigationTask" WHERE id::text IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`);
  const [primary, ...others] = await tx.investigationTask.findMany({ where: {
    workspaceId: scope.workspaceId ?? null, ...(scope.workspaceId ? {} : { projectId: scope.projectId }), id: { in: ids }, mergedIntoTaskId: null,
    status: { in: ["INVESTIGATION_PENDING", "INVESTIGATING", "AWAITING_APPROVAL"] }, approvals: { none: {} }, repairRuns: { none: {} },
  }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, createdAt: true, status: true } });
  if (!primary || !others.length) return primary ?? null;
  const retired = others.map(task => task.id);
  await tx.errorEvent.updateMany({ where: { taskId: { in: retired } }, data: { taskId: primary.id } });
  await tx.outboxMessage.deleteMany({ where: { aggregateId: { in: retired }, eventType: "InvestigationRequested" } });
  await tx.investigationTask.updateMany({ where: { OR: [{ id: { in: retired } }, { mergedIntoTaskId: { in: retired } }] },
    data: { status: "CLOSED", mergedIntoTaskId: primary.id } });
  await refreshGroup(tx, primary);
  return { ...primary, status: primary.status === "AWAITING_APPROVAL" ? "INVESTIGATION_PENDING" : primary.status };
}

const eligibleSource: Prisma.DataSourceConnectionWhereInput = {
  status: "ENABLED",
  workspace: { automationEnabled: true },
  streamKey: { not: null },
};

interface InvestigationSourceScope extends Scope {
  triggerSourceId?: string;
  originProjectId?: string | null;
  excludeSourceIds?: readonly string[];
  localOwnerIds?: readonly string[];
  onUnavailable?: (id: string) => void;
  onEligibleCount?: (count: number) => void;
}

export class PrismaSlsDetectionStore {
  constructor(private readonly prisma: PrismaClient, private readonly keys: KeyProvider) {}

  async claim(connectionId: string, consumerGroup: string, workerId: string): Promise<boolean> {
    await this.prisma.sLSConsumerState.createMany({ data: [{ connectionId, consumerGroup, status: "STOPPED" }], skipDuplicates: true });
    const now = new Date();
    const claimed = await this.prisma.sLSConsumerState.updateMany({
      where: {
        connectionId,
        connection: eligibleSource,
        OR: [{ workerId, leaseExpiresAt: { gt: now } }, { workerId: null }, { leaseExpiresAt: { lt: now } }],
      },
      data: { consumerGroup, workerId, status: "STARTING", leaseExpiresAt: new Date(now.getTime() + 30_000) },
    });
    return claimed.count === 1;
  }

  async renew(connectionId: string, workerId: string): Promise<boolean> {
    const now = new Date();
    const renewed = await this.prisma.sLSConsumerState.updateMany({
      where: { connectionId, workerId, leaseExpiresAt: { gt: now }, connection: eligibleSource },
      data: { leaseExpiresAt: new Date(now.getTime() + 30_000) },
    });
    return renewed.count === 1;
  }

  cachedOrigin(workspaceId: string, sourceId: string, record: unknown) {
    return cachedWorkloadOrigin(this.prisma, workspaceId, sourceId, record);
  }

  async listEnabled(connectionId?: string, scope?: InvestigationSourceScope, preferredProjects: readonly string[] = []): Promise<EnabledSlsSource[]> {
    const where: Prisma.DataSourceConnectionWhereInput = {
      ...(scope ? { status: "ENABLED" as const, streamKey: { not: null } } : eligibleSource), type: "ALIYUN_SLS",
      ...(scope ? { workspaceId: scope.workspaceId ?? null, ...(scope.workspaceId ? {} : { projectId: scope.projectId }) } : {}),
      ...(scope?.localOwnerIds?.length ? { OR: [
        ...(scope.triggerSourceId ? [{ id: scope.triggerSourceId }] : []),
        { workloadMappings: { some: { projectId: { in: [...scope.localOwnerIds] }, repository: { active: true } } } },
      ] } : {}),
      ...(connectionId ? { id: connectionId } : scope?.excludeSourceIds?.length ? { id: { notIn: [...scope.excludeSourceIds] } } : {}),
    };
    const preferences = [...new Set([...preferredProjects, ...(scope?.originProjectId ? [scope.originProjectId] : [])])];
    const select = { id: true, projectId: true, workspaceId: true,
      workloadMappings: { where: { projectId: { in: preferences }, repository: { active: true } }, select: { projectId: true }, distinct: "projectId" as const }, configJson: true, credentialsCiphertext: true, updatedAt: true, enabledAt: true } as const;
    // Investigations fetch a bounded page and exclude visited IDs on the next read.
    if (scope?.onEligibleCount) scope.onEligibleCount(await this.prisma.dataSourceConnection.count({ where }));
    const connections = scope ? [] : await this.prisma.dataSourceConnection.findMany({ where, select });
    if (scope) {
      const append = async (filter: Prisma.DataSourceConnectionWhereInput) => {
        if (connections.length >= 11) return;
        const rows = await this.prisma.dataSourceConnection.findMany({
          where: { AND: [where, filter], id: { notIn: connections.map((c) => c.id) } },
          select, take: 11 - connections.length, orderBy: { id: "asc" },
        });
        connections.push(...rows);
      };
      if (scope.triggerSourceId) await append({ id: scope.triggerSourceId });
      if (preferredProjects.length) await append({ workloadMappings: { some: { projectId: { in: [...preferredProjects] }, repository: { active: true } } } });
      if (scope.originProjectId) await append({ workloadMappings: { some: { projectId: scope.originProjectId, repository: { active: true } } } });
      await append({});
    }
    const enabled: EnabledSlsSource[] = [];
    for (const connection of connections) {
      try {
        const settings = object(connection.configJson);
        const secrets = object(JSON.parse(decryptSecret(parseEncryptedSecret(connection.credentialsCiphertext), this.keys)) as unknown);
        enabled.push({
          id: connection.id,
          revision: connection.updatedAt.getTime(),
          ...(settings.errorRules ? { errorRules: parseSlsErrorRules(settings.errorRules) } : {}),
          enabledAt: connection.enabledAt ?? connection.updatedAt,
          projectId: connection.projectId,
          workspaceId: connection.workspaceId,
          mappedProjectIds: connection.workloadMappings.map((mapping) => mapping.projectId),
          endpoint: requiredString(settings.endpoint, "endpoint"),
          project: requiredString(settings.project, "project"),
          logstore: requiredString(settings.logstore, "logstore"),
          consumerGroup: typeof settings.consumerGroup === "string" && settings.consumerGroup.trim() ? settings.consumerGroup.trim() : `qolmesgpt-${connection.id}`,
          accessKeyId: requiredString(secrets.accessKeyId, "access key ID"),
          accessKeySecret: requiredString(secrets.accessKeySecret, "access key secret"),
          ...(typeof secrets.securityToken === "string" && secrets.securityToken ? { securityToken: secrets.securityToken } : {}),
        });
      } catch {
        scope?.onUnavailable?.(connection.id);
        if (scope) continue; // Historical queries do not change the live consumer state.
        await this.prisma.sLSConsumerState.upsert({
          where: { connectionId: connection.id },
          create: { connectionId: connection.id, consumerGroup: `qolmesgpt-${connection.id}`, status: "FAILED", checkpointSummary: { lagging: true, errorCode: "INVALID_CREDENTIAL_CONFIG" } },
          update: { status: "FAILED", checkpointSummary: { lagging: true, errorCode: "INVALID_CREDENTIAL_CONFIG" }, shardAssignments: [] },
        });
      }
    }
    return enabled;
  }

  async persist(source: Pick<EnabledSlsSource, "id" | "projectId"> & Partial<Pick<EnabledSlsSource, "workspaceId" | "errorRules" | "accessKeyId" | "accessKeySecret" | "securityToken">>, logs: readonly DetectionLog[], workerId?: string): Promise<number> {
    if (workerId && !(await this.renew(source.id, workerId))) throw new Error("SLS worker lost its connection lease");
    const classify = source.errorRules ? createSlsClassifier(source.errorRules) : classifySlsError;
    const matches = [...new Map(logs
      .filter(({ record }) => classify(record).isError || billingSummary(businessFields(record)))
      .map((log) => [requiredString(log.sourcePositionKey, "source position"), log])).values()];
    if (!matches.length) return 0;
    let created = 0;
    for (const log of matches) {
      created += await this.prisma.$transaction(async (tx) => {
        await lockScope(tx, source);
        // Configuration changes lock the workspace before the source. Keep that order
        // so ownership changes cannot commit between validation and the event insert.
        if (source.workspaceId) {
          const [workspace] = await tx.$queryRaw<{ automationEnabled: boolean }[]>`SELECT "automationEnabled" FROM "GroupWorkspace" WHERE id = ${source.workspaceId}::uuid FOR SHARE`;
          if (workerId && !workspace?.automationEnabled) throw new Error("SLS workspace is paused");
        }
        const [actual] = await tx.$queryRaw<{ projectId: string | null; workspaceId: string | null; status: string }[]>`
          SELECT "projectId", "workspaceId", status FROM "DataSourceConnection" WHERE id = ${source.id}::uuid FOR SHARE`;
        if (!actual || actual.status === "PAUSED") throw new Error("SLS source is missing or paused");
        if (workerId) {
          const lease = await tx.$queryRaw<{ valid: boolean }[]>`SELECT ("workerId" = ${workerId} AND "leaseExpiresAt" > clock_timestamp()) AS valid
            FROM "SLSConsumerState" WHERE "connectionId" = ${source.id}::uuid FOR SHARE`;
          if (actual.status !== "ENABLED" || !lease[0]?.valid) throw new Error("SLS worker lost its connection lease");
        }
        if (actual.projectId !== source.projectId || (actual.workspaceId ?? null) !== (source.workspaceId ?? null)) throw new Error("SLS source scope mismatch");
        // A retired duplicate may already hold this physical stream position under its old source ID.
        const existing = await tx.$queryRaw<{ id: string }[]>`
          SELECT e.id FROM "DataSourceConnection" canonical
          JOIN "DataSourceConnection" s ON s.id = canonical.id OR (
            s.type = canonical.type AND s."streamKey" IS NULL AND (
              s."workspaceId" = canonical."workspaceId" OR (s."workspaceId" IS NULL AND s.status = 'PAUSED' AND EXISTS (
                SELECT 1 FROM "WorkspaceRepository" r WHERE r."workspaceId" = canonical."workspaceId" AND r."projectId" = s."projectId"
              )))
            AND s."configJson"->>'project' = canonical."configJson"->>'project'
            AND s."configJson"->>'logstore' = canonical."configJson"->>'logstore')
          JOIN "ErrorEvent" e ON e."dataSourceConnectionId" = s.id
          WHERE canonical.id = ${source.id}::uuid AND e."sourcePositionKey" = ${log.sourcePositionKey} LIMIT 1`;
        if (existing.length) return 0;
        const sourceDate = sourceTimestamp(log.record);
        const identity = aggregationIdentity(log.record);
        const business = businessFields(log.record);
        if (billingSummary(business)) identity.fingerprint = "billing-summary:" + identity.fingerprint;
        const logEvidenceJson = evidence(log.record, [source.accessKeyId ?? "", source.accessKeySecret ?? "", source.securityToken ?? ""]);
        const workloadKey = actual.workspaceId ? workloadIdentity(logEvidenceJson) : null;
        const originProjectId = actual.workspaceId && workloadKey ? await cachedWorkloadOrigin(tx, actual.workspaceId, source.id, logEvidenceJson) : null;
        const event = await tx.errorEvent.create({ data: {
          dataSourceConnectionId: source.id, workloadKey, originProjectId, sourcePositionKey: log.sourcePositionKey, sourceTimestamp: sourceDate,
          logEvidenceJson,
          ...identity,
        } });
        if (billingSummary(business)) {
          const groups = new Map<string, Set<string>>();
          for (const failure of await failuresForReceipt(tx, event)) {
            const check = businessFields(object(failure.logEvidenceJson));
            const key = JSON.stringify([failure.originProjectId ?? failure.workloadKey, check.tenant, check.environment]);
            const ids = groups.get(key) ?? new Set<string>();
            ids.add(failure.taskId!);
            groups.set(key, ids);
          }
          for (const ids of groups.values()) if (ids.size > 1) await joinBillingTasks(tx, source, [...ids]);
          return 0;
        }
        const linked = scheduledBill(business) ? await joinBillingTasks(tx, source, await linkedBillingTaskIds(tx, event)) : null;
        const candidate = linked ?? await findGroup(tx, source, event, sourceDate);
        if (candidate) {
          await tx.errorEvent.update({ where: { id: event.id }, data: { taskId: candidate.id } });
          await refreshGroup(tx, candidate);
          return 0;
        }
        const task = await tx.investigationTask.create({ data: {
          projectId: source.projectId, workspaceId: source.workspaceId ?? null, errorEventId: event.id,
          status: "INVESTIGATION_PENDING", priority: "HIGH", firstSeenAt: sourceDate, lastSeenAt: sourceDate,
        } });
        await tx.errorEvent.update({ where: { id: event.id }, data: { taskId: task.id } });
        await enqueue(tx, task.id, new Date(Date.now() + AGGREGATION_DELAY_MS));
        return 1;
      }, { timeout: 30_000 });
    }
    return created;
  }

  /** Reapply business links to an explicitly selected set of historical investigations. */
  async reconcileBillingTasks(workspaceId: string, taskIds: readonly string[]) {
    const scope = { workspaceId, projectId: null };
    const allowed = new Set(taskIds);
    return this.prisma.$transaction(async tx => {
      await lockScope(tx, scope);
      const events = await tx.errorEvent.findMany({ where: { taskId: { in: [...allowed] }, groupedTask: { workspaceId } } });
      for (const event of events) {
        const ids = await linkedBillingTaskIds(tx, event);
        await joinBillingTasks(tx, scope, ids.filter(id => allowed.has(id)));
      }
      return tx.investigationTask.findMany({ where: { workspaceId, id: { in: [...allowed] }, mergedIntoTaskId: null }, select: { id: true, occurrenceCount: true } });
    }, { timeout: 30000 });
  }

  /** Reconcile duplicates without deleting evidence; historical completed investigations require explicit opt-in. */
  async reconcilePending(includeAwaitingApproval = false): Promise<number> {
    const statuses = includeAwaitingApproval ? ["INVESTIGATION_PENDING", "AWAITING_APPROVAL"] as const : ["INVESTIGATION_PENDING"] as const;
    const tasks = await this.prisma.investigationTask.findMany({ where: { status: { in: [...statuses] }, mergedIntoTaskId: null, approvals: { none: {} }, repairRuns: { none: {} } }, orderBy: { createdAt: "asc" }, take: 10_000, select: { id: true, projectId: true, workspaceId: true } });
    let merged = 0;
    for (const task of tasks) {
      merged += await this.prisma.$transaction(async (tx) => {
        await lockScope(tx, task);
        const current = await tx.investigationTask.findUniqueOrThrow({ where: { id: task.id }, include: { events: true, approvals: true, repairRuns: true } });
        if (!statuses.some((status) => status === current.status) || current.mergedIntoTaskId || current.approvals.length || current.repairRuns.length) return 0;
        await tx.$queryRaw`SELECT id FROM "InvestigationTask" WHERE id = ${current.id}::uuid FOR UPDATE`;
        const eligible = await tx.investigationTask.findFirst({ where: { id: current.id, status: { in: [...statuses] }, mergedIntoTaskId: null, approvals: { none: {} }, repairRuns: { none: {} } } });
        if (!eligible) return 0;
        for (const event of current.events) {
          const identity = aggregationIdentity(object(event.logEvidenceJson));
          await tx.errorEvent.update({ where: { id: event.id }, data: { ...identity, ...(task.workspaceId ? { workloadKey: workloadIdentity(event.logEvidenceJson) } : {}) } });
        }
        const anchor = await tx.errorEvent.findUniqueOrThrow({ where: { id: current.errorEventId } });
        const candidate = await findGroup(tx, task, anchor, anchor.sourceTimestamp, task.id);
        if (!candidate || candidate.createdAt > current.createdAt) return 0;
        await tx.errorEvent.updateMany({ where: { taskId: task.id }, data: { taskId: candidate.id } });
        await tx.outboxMessage.deleteMany({ where: { aggregateId: task.id, eventType: "InvestigationRequested" } });
        await tx.investigationTask.update({ where: { id: task.id }, data: { mergedIntoTaskId: candidate.id, status: "CLOSED" } });
        await refreshGroup(tx, candidate);
        return 1;
      }, { timeout: 30_000 });
    }
    return merged;
  }

  async recordBatch(source: EnabledSlsSource, logs: readonly DetectionLog[], created: number, workerId: string): Promise<void> {
    if (!logs.length) return;
    const current = await this.prisma.sLSConsumerState.findUnique({ where: { connectionId: source.id } });
    const summary = object(current?.checkpointSummary);
    const recentLogs = logs.slice(-5).map(({ record }) => evidence(record, [source.accessKeyId, source.accessKeySecret, source.securityToken ?? ""]));
    const result = await this.prisma.sLSConsumerState.updateMany({
      where: { connectionId: source.id, workerId, leaseExpiresAt: { gt: new Date() }, connection: eligibleSource },
      data: { checkpointSummary: {
        ...summary as Prisma.InputJsonObject,
        logsConsumed: Number(summary.logsConsumed ?? 0) + logs.length,
        tasksCreated: Number(summary.tasksCreated ?? 0) + created,
        lastLogAt: new Date(Math.max(...logs.map((log) => sourceTimestamp(log.record).getTime()))).toISOString(),
        recentLogs,
      } },
    });
    if (result.count !== 1) throw new Error("SLS worker lost its connection lease");
  }

  async setState(connectionId: string, consumerGroup: string, workerId: string, status: "STARTING" | "RUNNING" | "DEGRADED" | "STOPPED" | "FAILED", assignments: readonly number[], summary: Record<string, string | number | boolean | null>): Promise<void> {
    const previous = object((await this.prisma.sLSConsumerState.findUnique({ where: { connectionId } }))?.checkpointSummary);
    const metrics = Object.fromEntries(["logsConsumed", "tasksCreated", "lastLogAt", "recentLogs"].filter((key) => key in previous).map((key) => [key, previous[key]])) as Prisma.InputJsonObject;
    const result = await this.prisma.sLSConsumerState.updateMany({
      where: { connectionId, workerId, leaseExpiresAt: { gt: new Date() }, connection: eligibleSource },
      data: { consumerGroup, status, shardAssignments: [...assignments], checkpointSummary: { ...metrics, ...summary }, ...(status === "RUNNING" ? { lastHeartbeatAt: new Date() } : {}) },
    });
    if (result.count !== 1) throw new Error("SLS worker lost its connection lease");
  }

  async release(connectionId: string, workerId: string): Promise<void> {
    await this.prisma.sLSConsumerState.updateMany({
      where: { connectionId, workerId, status: { not: "FAILED" } },
      data: { workerId: null, leaseExpiresAt: null, status: "STOPPED", shardAssignments: [] },
    });
  }
}
