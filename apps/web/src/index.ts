import { isTaskFilter, taskFilters, type TaskFilter } from "./task-filters.js";
import { handleWorkspaceLogSources } from "./workspace-log-sources.js";
import { logSourceName } from "./shared-sources.js";
import { billingDetails, defaultSlsErrorRules, SlsRequestError, WorkspaceRepositoryService } from "@qolmesgpt/control-plane";
import { WorkspaceAutomationService } from "@qolmesgpt/control-plane";
import { PrismaInvestigationStore } from "@qolmesgpt/control-plane";
import { backfillSls, AliyunSlsConsumerProtocol } from "@qolmesgpt/workers";
import { GitRepositoryCheckout } from "@qolmesgpt/control-plane";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { page } from "./ui.js";
import { closeWebRuntime, getWebRuntime } from "./control-plane.js";

const previewVersion = randomUUID();
const livePreviewPage = page.replace("<head>", `<head><meta id="preview-version" content="${previewVersion}">`);

const port = Number(process.env.PORT ?? 5050);
const host = process.env.HOST ?? "127.0.0.1";

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (chunks.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Request failed";
}

function statusForError(error: unknown): number {
  if (error instanceof SlsRequestError) return error.status;
  const message = errorMessage(error);
  if (/required for the real control-plane|DATABASE_URL|credential key/i.test(message)) return 503;
  if (/not found|does not exist|unavailable/i.test(message)) return 404;
  if (/cannot|must|invalid|already|awaiting|verification|permission|approval|credentials/i.test(message)) return 400;
  return 500;
}

function statusLabel(status: string, approved: boolean): string {
  if (approved) return "已批准";
  const labels: Record<string, string> = {
    PENDING_IDENTIFICATION: "待识别",
    INVESTIGATION_PENDING: "待调查",
    INVESTIGATING: "调查中",
    AWAITING_APPROVAL: "待审批",
    REPAIRING: "修复中",
    VERIFIED: "已验证",
    FAILED: "失败",
    CLOSED: "已关闭",
  };
  return labels[status] ?? status;
}

function telemetry(source: { enabledAt: Date | null; consumerState: { checkpointSummary: unknown } | null }) {
  const summary = (source.consumerState?.checkpointSummary ?? {}) as Record<string, unknown>;
  return { enabledAt: source.enabledAt?.toISOString() ?? null, logsConsumed: Number(summary.logsConsumed ?? 0), tasksCreated: Number(summary.tasksCreated ?? 0), lastLogAt: summary.lastLogAt ?? null, recentLogs: Array.isArray(summary.recentLogs) ? summary.recentLogs : [] };
}

const eventOriginSelect = {
  logEvidenceJson: true, sourceTimestamp: true, dataSourceConnectionId: true,
  dataSourceConnection: { select: { configJson: true } },
  originProject: { select: { id: true, pathWithNamespace: true } },
} as const;

function taskOrigin(event: {
  dataSourceConnectionId: string;
  dataSourceConnection: { configJson: unknown };
  originProject: { id: string; pathWithNamespace: string } | null;
}) {
  const config = event.dataSourceConnection.configJson as Record<string, unknown> | null;
  const stream = typeof config?.logstore === "string" && typeof config.project === "string"
    ? logSourceName({ logstore: config.logstore, project: config.project }) : null;
  return { triggerSourceId: event.dataSourceConnectionId, triggerSourceName: stream, reportingRepository: event.originProject };
}

function identificationReason(task: { status: string; investigationResultJson: unknown }): string | null {
  const result = task.investigationResultJson as Record<string, unknown> | null;
  return task.status === "PENDING_IDENTIFICATION" && typeof result?.identificationReason === "string" ? result.identificationReason : null;
}

const errorTaskSelect = { id: true, title: true, _count: { select: { events: true } } } as const;
const errorTaskPageSize = 20;

async function listTasks(runtime: Awaited<ReturnType<typeof getWebRuntime>>, workspaceId?: string, filter?: TaskFilter) {
  const tasks = await runtime.prisma.investigationTask.findMany({
    where: { mergedIntoTaskId: null, ...(filter ? { status: { in: [...taskFilters[filter].statuses] } } : {}), ...(workspaceId ? { workspaceId } : {}), OR: [{ project: { createdByUserId: runtime.userId } }, { workspace: { group: { connection: { userId: runtime.userId } } } }] },
    orderBy: [{ lastSeenAt: "desc" }, { id: "desc" }],
    take: 100,
    include: { errorTasks: { select: errorTaskSelect, orderBy: [{ title: "asc" }, { id: "asc" }], take: errorTaskPageSize }, _count: { select: { errorTasks: true } }, project: { select: { id: true, pathWithNamespace: true } }, workspace: { select: { displayName: true, group: { select: { fullPath: true } } } }, repositories: { select: { project: { select: { id: true, pathWithNamespace: true } } } }, errorEvent: { select: eventOriginSelect }, approvals: { select: { decision: true, approvedAt: true }, take: 1 } },
  });
  return tasks.map((task) => {
    const approval = task.approvals[0];
    return {
      id: task.id,
      workspaceId: task.workspaceId, errorTasks: task.errorTasks, errorTaskCount: task._count.errorTasks,
      occurrenceCount: task.occurrenceCount, requestCount: task.requestCount,
      firstSeenAt: task.firstSeenAt, lastSeenAt: task.lastSeenAt,
      investigation: task.investigationResultJson,
      ...taskOrigin(task.errorEvent),
      identificationReason: identificationReason(task),
      detectedAt: task.errorEvent.sourceTimestamp.toISOString(),
      logEvidence: task.errorEvent.logEvidenceJson,
      projectId: task.projectId,
      project: task.project?.pathWithNamespace ?? task.workspace?.displayName ?? task.workspace?.group.fullPath ?? "Group Workspace",
      repositories: task.repositories.map(({ project }) => project.pathWithNamespace),
      title: (() => {
        const log = (task.errorEvent.logEvidenceJson ?? {}) as Record<string, unknown>;
        if (billingDetails([log]).length) return "支付宝账单自动交付异常";
        const content = typeof log.content === "object" && log.content ? log.content as Record<string, unknown> : {};
        return String(log.msg ?? log.message ?? content.msg ?? content.message ?? "日志错误，需要调查").slice(0, 300);
      })(),
      status: task.status,
      statusLabel: statusLabel(task.status, approval?.decision === "APPROVED"),
      approved: approval?.decision === "APPROVED",
      updatedAt: task.updatedAt.toISOString(),
      file: "由 HolmesGPT 调查结果提供",
    };
  });
}

async function statePayload(workspaceId?: string, filter?: TaskFilter) {
  const runtime = await getWebRuntime();
  const projects = await runtime.prisma.project.findMany({
    where: { createdByUserId: runtime.userId },
    orderBy: { updatedAt: "desc" },
    include: { workspace: true },
  });
  const groupWorkspaces = await runtime.prisma.groupWorkspace.findMany({
    where: { group: { connection: { userId: runtime.userId } } },
    include: { group: true, repositories: { where: { active: true }, include: { project: true } }, dataSources: { where: { type: "ALIYUN_SLS", streamKey: { not: null } }, include: { consumerState: true } } },
    orderBy: { updatedAt: "desc" },
  });
  const [tasks, filteredTasks] = await Promise.all([
    listTasks(runtime, workspaceId),
    filter && workspaceId ? listTasks(runtime, workspaceId, filter) : undefined,
  ]);
  const sources = groupWorkspaces.filter(workspace => !workspaceId || workspace.id === workspaceId).flatMap(workspace => workspace.dataSources.map(source => {
    const config = source.configJson as Record<string, unknown>;
    const summary = source.consumerState?.checkpointSummary as Record<string, unknown> | null;
    return {
      ...telemetry(source),
      id: source.id,
      workspaceId: workspace.id,
      name: "Aliyun SLS",
      project: String(config.project ?? ""),
      logstore: String(config.logstore ?? ""),
      errorRules: config.errorRules ?? defaultSlsErrorRules,
      endpoint: String(config.endpoint ?? ""),
      consumerGroup: source.consumerState?.consumerGroup ?? String(config.consumerGroup ?? ""),
      status: source.status,
      consumerStatus: source.consumerState?.status ?? "STOPPED",
      lastHeartbeatAt: source.consumerState?.lastHeartbeatAt?.toISOString() ?? null,
      consumerErrorCode: summary?.errorCode ?? null,
      lagging: summary?.lagging ?? null,
    };
  }));
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const errorCount = await runtime.prisma.errorEvent.count({ where: {
    sourceTimestamp: { gte: cutoff }, NOT: { fingerprint: { startsWith: "billing-summary:" } },
    dataSourceConnection: { ...(workspaceId ? { workspaceId } : {}), workspace: { group: { connection: { userId: runtime.userId } } } },
  } });
  const overview = workspaceId ? {
    workspaceId, errorCount,
    pendingApprovals: await runtime.prisma.investigationTask.count({ where: {
      workspaceId, workspace: { group: { connection: { userId: runtime.userId } } },
      status: "AWAITING_APPROVAL", mergedIntoTaskId: null, approvals: { none: { decision: "APPROVED" } },
    } }),
  } : null;
  return {
    projects: projects.map((project) => ({
      id: project.id,
      name: project.pathWithNamespace.split("/").at(-1) ?? project.pathWithNamespace,
      repository: project.pathWithNamespace,
      workspace: project.workspace?.relativePath ?? "未建立",
      status: project.workspace?.status === "FAILED" ? "attention" : "healthy",
      health: project.workspace?.status === "READY" ? 100 : project.workspace ? 60 : 25,
    })),
    workspaces: groupWorkspaces.map((workspace) => ({
      id: workspace.id,
      connectionId: workspace.group.connectionId,
      group: workspace.group.fullPath,
      displayName: workspace.displayName,
      automationEnabled: workspace.automationEnabled,
      status: workspace.status,
      relativePath: workspace.relativePath,
      errorMessage: workspace.errorMessage,
      repositories: workspace.repositories.map(({ project, investigationBranch, checkoutPath, checkoutStatus, checkoutHeadSha }) => ({
        id: project.id, pathWithNamespace: project.pathWithNamespace, branch: investigationBranch,
        checkoutPath, headSha: checkoutHeadSha, status: checkoutStatus ?? "INITIALIZING",
        errorMessage: checkoutStatus === "FAILED" ? "仓库代码检出失败" : null,
      })),
      dataSources: workspace.dataSources.map((source) => ({ id: source.id, type: source.type, status: source.status, consumerStatus: source.consumerState?.status ?? "STOPPED" })),
    })),
    sources,
    tasks,
    ...(filteredTasks ? { [filter + "Tasks"]: filteredTasks } : {}),
    errorCount, overview,
    real: true,
  };
}

async function cloneSelectedProject(runtime: Awaited<ReturnType<typeof getWebRuntime>>, input: { connectionId: string; groupId: string; externalProjectId: string }) {
  const projects = await runtime.gitlab.listProjects(runtime.userId, input.connectionId, input.groupId);
  const selected = projects.items.find((project) => project.id === input.externalProjectId);
  if (!selected) throw new Error("GitLab project is not available in the selected Group");
  const group = await runtime.prisma.gitLabGroup.upsert({
    where: { connectionId_externalGroupId: { connectionId: input.connectionId, externalGroupId: input.groupId } },
    create: { connectionId: input.connectionId, externalGroupId: input.groupId, fullPath: selected.pathWithNamespace.split("/").slice(0, -1).join("/") },
    update: {},
  });
  const project = await runtime.prisma.project.upsert({
    where: { connectionId_externalProjectId: { connectionId: input.connectionId, externalProjectId: selected.id } },
    create: { connectionId: input.connectionId, groupId: group.id, externalProjectId: selected.id, pathWithNamespace: selected.pathWithNamespace, defaultBranch: selected.defaultBranch, createdByUserId: runtime.userId },
    update: { groupId: group.id, pathWithNamespace: selected.pathWithNamespace, defaultBranch: selected.defaultBranch },
  });
  const root = resolve(process.env.QOLMESGPT_WORKSPACE_ROOT ?? resolve(process.cwd(), ".qolmesgpt-workspaces"));
  const relativePath = `projects/${project.id}`;
  const token = await runtime.gitlab.getAccessToken(runtime.userId, input.connectionId);
  const remoteUrl = `${selected.webUrl.replace(/\/$/, "")}.git`;
  try {
    await runtime.prisma.projectWorkspace.upsert({
      where: { projectId: project.id },
      create: { projectId: project.id, relativePath, branch: selected.defaultBranch, status: "INITIALIZING" },
      update: { relativePath, branch: selected.defaultBranch, status: "INITIALIZING" },
    });
    const checkout = await new GitRepositoryCheckout(root).prepare({ relativePath, remoteUrl, branch: selected.defaultBranch, token });
    const workspace = await runtime.prisma.projectWorkspace.update({ where: { projectId: project.id }, data: { ...checkout, errorMessage: checkout.status === "DIRTY" ? "Repository contains uncommitted changes" : null } });
    return { project, workspace };
  } catch (error) {
    await runtime.prisma.projectWorkspace.update({ where: { projectId: project.id }, data: { status: "FAILED" } }).catch(() => undefined);
    throw new Error(`Workspace initialization failed: ${errorMessage(error)}`);
  }
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `${host}:${port}`}`);
  if (req.method === "GET" && url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(url.searchParams.get("preview") === "live" ? livePreviewPage : page);
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/health") {
    try {
      const runtime = await getWebRuntime();
      await runtime.prisma.$queryRaw`SELECT 1`;
      sendJson(res, 200, { ok: true, service: "qolmesgpt-web", mode: "connected", database: "connected", userId: runtime.userId, timestamp: new Date().toISOString() });
    } catch (error) {
      sendJson(res, statusForError(error), { ok: false, service: "qolmesgpt-web", mode: "connected", message: errorMessage(error) });
    }
    return;
  }
  try {
    if (req.method === "GET" && url.pathname === "/api/state") {
      res.setHeader("X-Preview-Version", previewVersion);
      const filter = url.searchParams.get("taskFilter");
      sendJson(res, 200, await statePayload(url.searchParams.get("workspaceId") || undefined, isTaskFilter(filter) ? filter : undefined));
      return;
    }
    if (await handleWorkspaceLogSources(req, res, url, readBody, sendJson)) return;
    const repositoryPath = url.pathname.match(/^\/api\/workspaces\/([^/]+)\/(repository-groups|repository-catalog|repository-branches)$/);
    if (repositoryPath) {
      const runtime = await getWebRuntime();
      const service = new WorkspaceRepositoryService(runtime.prisma, runtime.gitlab, runtime.checkout);
      const id = decodeURIComponent(repositoryPath[1]!);
      if (req.method === "GET" && repositoryPath[2] === "repository-groups") { sendJson(res, 200, await service.get(runtime.userId, id)); return; }
      if (req.method === "PUT" && repositoryPath[2] === "repository-groups") {
        const body = await readBody(req);
        sendJson(res, 200, await service.save(runtime.userId, id, body as unknown as Parameters<WorkspaceRepositoryService["save"]>[2])); return;
      }
      if (req.method === "GET" && repositoryPath[2] === "repository-catalog") { sendJson(res, 200, await service.catalog(runtime.userId, id, url.searchParams.get("groupId") ?? "", Number(url.searchParams.get("page") ?? 1))); return; }
      if (req.method === "GET" && repositoryPath[2] === "repository-branches") { sendJson(res, 200, await service.branches(runtime.userId, id, url.searchParams.get("projectId") ?? "", Number(url.searchParams.get("page") ?? 1))); return; }
    }
    const namePath = req.method === "PATCH" && url.pathname.match(/^\/api\/workspaces\/([0-9a-f-]{36})\/name$/i);
    if (namePath) {
      const { displayName } = await readBody(req);
      const name = typeof displayName === "string" ? displayName.trim() : "";
      if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) {
        sendJson(res, 400, { message: "请输入 1 至 100 个字符的单行 Workspace 名称。" });
        return;
      }
      const runtime = await getWebRuntime();
      const result = await runtime.prisma.groupWorkspace.updateMany({
        where: { id: namePath[1]!, group: { connection: { userId: runtime.userId, status: "ACTIVE" } } },
        data: { displayName: name },
      });
      if (!result.count) { sendJson(res, 404, { message: "找不到可编辑的 Workspace。" }); return; }
      sendJson(res, 200, { displayName: name });
      return;
    }
    const automationPath = req.method === "POST" && url.pathname.match(/^\/api\/workspaces\/([^/]+)\/automation$/);
    if (automationPath) {
      const runtime = await getWebRuntime();
      const body = await readBody(req);
      if (typeof body.enabled !== "boolean") { sendJson(res, 400, { message: "enabled must be a boolean" }); return; }
      const result = await new WorkspaceAutomationService(runtime.prisma).set(runtime.userId, decodeURIComponent(automationPath[1]!), body.enabled);
      sendJson(res, 200, { ok: true, ...result, message: result.automationEnabled ? "自动读取日志已启用，将从原消费位置继续。" : "自动读取日志已暂停，已有调查任务会继续分析。" });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/sls/backfill") {
      const runtime = await getWebRuntime();
      const body = await readBody(req);
      const sourceId = String(body.sourceId ?? "");
      const allowed = await runtime.prisma.dataSourceConnection.findFirst({ where: { id: sourceId, type: "ALIYUN_SLS", status: "ENABLED", streamKey: { not: null }, workspace: { group: { connection: { userId: runtime.userId } } } }, select: { id: true } });
      if (!allowed) throw new Error("Enabled data source not found");
      const [source] = await runtime.detection.listEnabled(sourceId);
      if (!source) throw new Error("Data source credentials unavailable");
      let cursors: Record<string, string> | undefined;
      if (body.cursors !== undefined) {
        if (!body.cursors || typeof body.cursors !== "object" || Array.isArray(body.cursors) || Object.keys(body.cursors).length > 1024 || Object.entries(body.cursors).some(([key, value]) => !/^\d+$/.test(key) || typeof value !== "string" || value.length > 512)) throw new Error("Invalid historical cursors");
        cursors = body.cursors as Record<string, string>;
      }
      try {
        const protocol = new AliyunSlsConsumerProtocol({ ...source, consumerId: "historical-read-only" });
        const result = await backfillSls(protocol, new Date(String(body.from)), new Date(String(body.to)), (logs) => runtime.detection.persist(source, logs), cursors);
        sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        const message = errorMessage(error);
        throw new Error(message.startsWith("Historical") || message.startsWith("Invalid historical") ? message : "历史日志补查失败，请检查 SLS 权限和时间范围；已生成任务会保留，重试会去重。");
      }
      return;
    }
    const errorTaskRoute = req.method === "GET" && url.pathname.match(/^\/api\/tasks\/([\da-f-]{36})\/errors(?:\/([\da-f-]{36}))?$/i);
    if (errorTaskRoute) {
      const runtime = await getWebRuntime();
      const parent = await runtime.prisma.investigationTask.findFirst({
        where: { id: errorTaskRoute[1], mergedIntoTaskId: null, OR: [{ project: { createdByUserId: runtime.userId } }, { workspace: { group: { connection: { userId: runtime.userId } } } }] },
        select: { id: true, status: true, approvals: { where: { decision: "APPROVED" }, take: 1, select: { id: true } }, _count: { select: { errorTasks: true } } },
      });
      if (!parent) { sendJson(res, 404, { message: "调查任务不存在" }); return; }
      if (!errorTaskRoute[2]) {
        const page = Number(url.searchParams.get("page") ?? 0);
        if (!Number.isSafeInteger(page) || page < 0 || page > Math.ceil(parent._count.errorTasks / errorTaskPageSize)) {
          sendJson(res, 400, { message: "页码无效" }); return;
        }
        const items = await runtime.prisma.investigationErrorTask.findMany({ where: { taskId: parent.id }, select: errorTaskSelect,
          orderBy: [{ title: "asc" }, { id: "asc" }], skip: page * errorTaskPageSize, take: errorTaskPageSize });
        sendJson(res, 200, { items, page, hasMore: (page + 1) * errorTaskPageSize < parent._count.errorTasks }); return;
      }
      const child = await runtime.prisma.investigationErrorTask.findFirst({
        where: { taskId: parent.id, id: errorTaskRoute[2] }, select: { ...errorTaskSelect,
          events: { where: { taskId: parent.id }, orderBy: [{ sourceTimestamp: "desc" }, { id: "asc" }], take: 100, select: { id: true, sourceTimestamp: true, logEvidenceJson: true } },
        },
      });
      if (!child) { sendJson(res, 404, { message: "报错子任务不存在" }); return; }
      sendJson(res, 200, { ...child, parentId: parent.id, statusLabel: statusLabel(parent.status, !!parent.approvals.length),
        billingDetails: billingDetails(child.events.map(e => e.logEvidenceJson)) });
      return;
    }
    const retryInvestigation = req.method === "POST" && url.pathname.match(/^\/api\/tasks\/([^/]+)\/investigate$/);
    if (retryInvestigation) {
      const runtime = await getWebRuntime();
      const task = await runtime.prisma.investigationTask.findFirst({ where: { id: decodeURIComponent(retryInvestigation[1]!), OR: [{ project: { createdByUserId: runtime.userId } }, { workspace: { group: { connection: { userId: runtime.userId } } } }] }, select: { id: true } });
      if (!task) { sendJson(res, 404, { message: "任务不存在" }); return; }
      await new PrismaInvestigationStore(runtime.prisma).retry(task.id);
      sendJson(res, 200, { ok: true, message: "已重新加入 HolmesGPT 调查队列" });
      return;
    }
    const approval = url.pathname.match(/^\/api\/tasks\/([^/]+)\/approve$/);
    const taskDetail = req.method === "GET" && url.pathname.match(/^\/api\/tasks\/([^/]+)$/);
    if (taskDetail) {
      const runtime = await getWebRuntime();
      const task = await runtime.prisma.investigationTask.findFirst({
        where: { id: decodeURIComponent(taskDetail[1]!), OR: [{ project: { createdByUserId: runtime.userId } }, { workspace: { group: { connection: { userId: runtime.userId } } } }] },
        include: { events: { orderBy: { sourceTimestamp: "asc" }, take: 100, select: { sourceTimestamp: true, logEvidenceJson: true, traceId: true, requestId: true, dataSourceConnectionId: true, originProjectId: true, originProject: { select: { pathWithNamespace: true } } } }, project: { select: { pathWithNamespace: true } }, workspace: { select: { displayName: true, group: { select: { fullPath: true } } } }, repositories: { select: { project: { select: { pathWithNamespace: true } } } }, errorEvent: { select: eventOriginSelect }, approvals: { select: { decision: true, groupRoleAtApproval: true, approvedAt: true } }, repairRuns: { include: { mergeRequest: true } } },
      });
      if (!task) { sendJson(res, 404, { message: "任务不存在" }); return; }
      sendJson(res, 200, {
        id: task.id,
        project: task.project?.pathWithNamespace ?? task.workspace?.displayName ?? task.workspace?.group.fullPath ?? "Group Workspace",
        repositories: task.repositories.map(({ project }) => project.pathWithNamespace),
        status: task.status,
        priority: task.priority,
        occurrenceCount: task.occurrenceCount, requestCount: task.requestCount,
        firstSeenAt: task.firstSeenAt, lastSeenAt: task.lastSeenAt,
        evidenceVersion: task.evidenceVersion, analyzedVersion: task.analyzedVersion,
        billingDetails: billingDetails(task.events.map(event => event.logEvidenceJson)),
        groupedLogs: task.events, mergedIntoTaskId: task.mergedIntoTaskId,
        ...taskOrigin(task.errorEvent),
        identificationReason: identificationReason(task),
        detectedAt: task.errorEvent.sourceTimestamp.toISOString(),
        logEvidence: task.errorEvent.logEvidenceJson,
        investigation: task.investigationResultJson,
        approvals: task.approvals,
        repairs: task.repairRuns.map((run) => ({ status: run.status, tests: run.testResult, slsRecheck: run.slsRecheckResult, mergeRequest: run.mergeRequest ? { url: run.mergeRequest.url, status: run.mergeRequest.status } : null })),
      });
      return;
    }
    if (req.method === "POST" && approval) {
      const runtime = await getWebRuntime();
      const record = await runtime.approvals.approve(runtime.userId, decodeURIComponent(approval[1]));
      sendJson(res, 200, { ok: true, record, message: "审批已写入数据库，RepairRequested 已加入 outbox。" });
      return;
    }
    const reject = url.pathname.match(/^\/api\/tasks\/([^/]+)\/reject$/);
    if (req.method === "POST" && reject) {
      const runtime = await getWebRuntime();
      const record = await runtime.approvals.reject(runtime.userId, decodeURIComponent(reject[1]));
      sendJson(res, 200, { ok: true, record, message: "任务已拒绝并关闭。" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/gitlab/connections") {
      const runtime = await getWebRuntime();
      const connections = await runtime.prisma.gitLabConnection.findMany({ where: { userId: runtime.userId }, select: { id: true, instanceUrl: true, authType: true, status: true, expiresAt: true } });
      sendJson(res, 200, { connections: connections.map((item) => ({ ...item, expiresAt: item.expiresAt?.toISOString() ?? null })) });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/gitlab/pat") {
      const runtime = await getWebRuntime();
      const body = await readBody(req);
      const connection = await runtime.gitlab.connectPAT(runtime.userId, { instanceUrl: String(body.instanceUrl ?? ""), personalAccessToken: String(body.personalAccessToken ?? "") });
      sendJson(res, 200, { ok: true, connection });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/gitlab/oauth/start") {
      if (!process.env.GITLAB_OAUTH_CLIENT_ID?.trim()) {
        const redirectUri = process.env.GITLAB_OAUTH_REDIRECT_URI ?? "http://127.0.0.1:5050/api/gitlab/oauth/callback";
        sendJson(res, 503, {
          ok: false,
          code: "GITLAB_OAUTH_NOT_CONFIGURED",
          message: `尚未配置 GitLab OAuth 应用。请在 GitLab 用户设置 → 应用（Applications）注册应用，将 Application ID 配置为服务端 GITLAB_OAUTH_CLIENT_ID，回调地址填写 ${redirectUri}。也可先使用 PAT 连接。`,
          redirectUri,
        });
        return;
      }
      const runtime = await getWebRuntime();
      const instanceUrl = url.searchParams.get("instanceUrl") ?? "https://gitlab.com";
      sendJson(res, 200, await runtime.gitlab.startOAuth(runtime.userId, { instanceUrl }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/gitlab/oauth/callback") {
      const runtime = await getWebRuntime();
      const connection = await runtime.gitlab.completeOAuth(runtime.userId, {
        state: url.searchParams.get("state") ?? undefined,
        code: url.searchParams.get("code") ?? undefined,
        error: url.searchParams.get("error") ?? undefined,
        errorDescription: url.searchParams.get("error_description") ?? undefined,
      });
      res.writeHead(302, { location: "/#projects" });
      res.end(`GitLab OAuth connected: ${connection.id}`);
      return;
    }
    const groupsPath = url.pathname.match(/^\/api\/gitlab\/connections\/([^/]+)\/groups$/);
    if (req.method === "GET" && groupsPath) {
      const runtime = await getWebRuntime();
      sendJson(res, 200, await runtime.gitlab.listGroups(runtime.userId, decodeURIComponent(groupsPath[1]), Math.max(1, Number(url.searchParams.get("page") ?? 1))));
      return;
    }
    const projectsPath = url.pathname.match(/^\/api\/gitlab\/connections\/([^/]+)\/groups\/([^/]+)\/projects$/);
    if (req.method === "GET" && projectsPath) {
      const runtime = await getWebRuntime();
      sendJson(res, 200, await runtime.gitlab.listProjects(runtime.userId, decodeURIComponent(projectsPath[1]), decodeURIComponent(projectsPath[2])));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/workspaces") {
      const runtime = await getWebRuntime();
      const body = await readBody(req);
      const workspace = await runtime.workspaces.create(runtime.userId, String(body.connectionId ?? ""), String(body.groupId ?? ""));
      await runtime.workspaces.synchronize(runtime.userId, workspace.id);
      sendJson(res, 201, { ok: true, workspace, message: "GitLab Group Workspace 已建立，并已同步 Group 与子 Group 的仓库。" });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/projects") {
      const runtime = await getWebRuntime();
      const body = await readBody(req);
      const result = await cloneSelectedProject(runtime, { connectionId: String(body.connectionId ?? ""), groupId: String(body.groupId ?? ""), externalProjectId: String(body.externalProjectId ?? "") });
      sendJson(res, 201, { ok: true, ...result, message: "GitLab 项目已关联并建立独立 workspace。" });
      return;
    }
    sendJson(res, 404, { detail: "Not Found" });
  } catch (error) {
    sendJson(res, statusForError(error), { ok: false, message: url.pathname === "/api/sls/backfill" && !/^(Historical|Invalid historical)/.test(errorMessage(error)) ? "历史补查失败，请检查数据库与 SLS 服务。已生成的任务会保留，重试会按日志位置去重。" : errorMessage(error) });
  }
}

const server = createServer((req, res) => { void handleRequest(req, res); });
server.listen(port, host, () => console.log(`QolmesGPT Web UI listening at http://${host}:${port}`));
const shutdown = () => { void closeWebRuntime().finally(() => server.close()); };
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

export { server };
