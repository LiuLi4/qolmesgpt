import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { isolatedDatabase } from "./database-fixture.ts";
import { aggregationIdentity } from "../dist/detection/aggregation.js";
import { PrismaSlsDetectionStore } from "../dist/detection/prisma.js";
import { PrismaInvestigationStore } from "../dist/investigation/prisma.js";
import { prepareInvestigation } from "../dist/investigation/context.js";
import { AliyunSlsAdapter } from "../dist/integrations/sls/adapter.js";

test("fingerprints normalize volatile values but preserve exception, status and scope", () => {
  const a = aggregationIdentity({ content: JSON.stringify({ traceId: "abc", requestId: "one", service: "api", err: { type: "Timeout", message: "Order 123 failed" } }) });
  const b = aggregationIdentity({ traceId: "def", service: "api", err: { type: "Timeout", message: "Order 456 failed" } });
  assert.equal(a.fingerprint, b.fingerprint);
  assert.equal(a.correlationKey, "trace:abc");
  assert.notEqual(a.fingerprint, aggregationIdentity({ service: "other", msg: "Order 123 failed" }).fingerprint);
  assert.equal(aggregationIdentity({ traceId: "0000", requestId: "r", service: "s" }).correlationKey, "request:s:r");
});

test("request grouping, fingerprint windows, concurrency, approvals and investigation snapshot fencing", { skip: !process.env.DATABASE_URL }, async () => {
  const db = await isolatedDatabase(process.env.DATABASE_URL!);
  const p = db.prisma;
  try {
    const user = await p.user.create({ data: { authSubject: randomUUID() } });
    const connection = await p.gitLabConnection.create({ data: { userId: user.id, instanceUrl: "https://example.test", authType: "PAT", accessTokenCiphertext: "test", credentialKeyVersion: "v1" } });
    const group = await p.gitLabGroup.create({ data: { connectionId: connection.id, externalGroupId: "1", fullPath: "group" } });
    const workspace = await p.groupWorkspace.create({ data: { groupId: group.id, relativePath: "group", status: "READY" } });
    const data = { workspaceId: workspace.id, type: "ALIYUN_SLS" as const, status: "ENABLED" as const, streamKey: "logs/first", configJson: { project: "logs", logstore: "first" }, credentialsCiphertext: "test", credentialKeyVersion: "v1" };
    const s1 = await p.dataSourceConnection.create({ data });
    const s2 = await p.dataSourceConnection.create({ data: { ...data, streamKey: "logs/second", configJson: { project: "logs", logstore: "second" } } });
    const store = new PrismaSlsDetectionStore(p, { getKey: () => Buffer.alloc(32) });
    const source = { id: s1.id, workspaceId: workspace.id, projectId: null };
    const time = 1794818108;
    const log = (pos: string, traceId: string, msg: string, offset = 0) => ({ sourcePositionKey: pos, record: { namespace: "production", pod_name: "orders", container_name: "api", __time__: time + offset, level: 50, traceId, msg } });
    assert.equal(await store.persist(source, [log("a", "trace1", "database failed 123")]), 1);
    // Different message in same trace, across a different datasource, still one request.
    assert.equal(await store.persist({ ...source, id: s2.id }, [log("b", "trace1", "request completed", 1)]), 0);
    await Promise.all([store.persist(source, [log("c", "trace2", "database failed 456", 2)]), store.persist(source, [log("d", "trace2", "database failed 789", 3)])]);
    assert.equal(await store.persist(source, [log("d", "trace2", "database failed 789", 3)]), 0);
    let task = await p.investigationTask.findFirstOrThrow({ where: { mergedIntoTaskId: null } });
    assert.equal(await p.investigationTask.count(), 1);
    assert.equal(task.occurrenceCount, 4);
    assert.equal(task.requestCount, 2);
    assert.equal(task.evidenceVersion, 4);
    assert.equal(task.firstSeenAt.getTime(), time * 1000);
    assert.equal(task.lastSeenAt.getTime(), (time + 3) * 1000);
    // Out-of-order logs preserve min/max; a different fingerprint remains separate.
    await store.persist(source, [log("e", "trace1", "earlier causal exception", -10)]);
    assert.equal(await store.persist(source, [log("f", "trace3", "different failure 999", 901)]), 1);
    task = await p.investigationTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(task.firstSeenAt.getTime(), (time - 10) * 1000);
    assert.equal(task.lastSeenAt.getTime(), (time + 3) * 1000);
    const investigations = new PrismaInvestigationStore(p);
    const job = await investigations.claim("tester", new Date(Date.now() + 120_000));
    assert.ok(job);
    assert.equal(job.relatedLogs.length, 5);
    await store.persist(source, [log("g", "trace1", "late exception", 4)]);
    const result = { summary: "s", rootCause: "r", codeContext: [], proposedFix: "p", confidence: "low" as const, affectedProjectIds: [] };
    await investigations.complete(job.outboxId, "tester", result, job.evidenceVersion);
    assert.equal((await p.investigationTask.findUniqueOrThrow({ where: { id: task.id } })).status, "INVESTIGATION_PENDING");
    const retry = await investigations.claim("tester", new Date(Date.now() + 120_000));
    assert.ok(retry);
    await investigations.complete(retry.outboxId, "tester", result, retry.evidenceVersion);
    assert.equal((await p.investigationTask.findUniqueOrThrow({ where: { id: task.id } })).analyzedVersion, retry.evidenceVersion);
    await p.approval.create({ data: { taskId: task.id, approverUserId: user.id, groupRoleAtApproval: "DEVELOPER", decision: "APPROVED", roleCheckedAt: new Date() } });
    assert.equal(await store.persist(source, [log("h", "trace1", "late exception", 5)]), 1);
    assert.equal((await p.investigationTask.findUniqueOrThrow({ where: { id: task.id } })).status, "AWAITING_APPROVAL");
    await assert.rejects(investigations.retry(task.id), /cannot be retried/);
    const other = await p.investigationTask.findFirstOrThrow({ where: { id: { not: task.id }, status: "INVESTIGATION_PENDING" } });
    await p.investigationTask.update({ where: { id: other.id }, data: { status: "FAILED" } });
    await investigations.retry(other.id);
    assert.equal(await p.outboxMessage.count({ where: { aggregateId: other.id, eventType: "InvestigationRequested" } }), 1);
    for (let n = 0; n < 3; n++) {
      const event = await p.errorEvent.create({ data: { dataSourceConnectionId: s1.id, sourcePositionKey: `legacy-${n}`, sourceTimestamp: new Date((time + 10_000) * 1000), logEvidenceJson: { traceId: "legacy-trace", msg: `legacy ${n}` }, fingerprint: `old-${n}` } });
      const legacy = await p.investigationTask.create({ data: { errorEventId: event.id, workspaceId: workspace.id, firstSeenAt: event.sourceTimestamp, lastSeenAt: event.sourceTimestamp } });
      await p.errorEvent.update({ where: { id: event.id }, data: { taskId: legacy.id } });
      await p.outboxMessage.create({ data: { aggregateType: "InvestigationTask", aggregateId: legacy.id, eventType: "InvestigationRequested", payload: {} } });
    }
    assert.equal(await store.reconcilePending(), 2);
    assert.equal(await p.investigationTask.count({ where: { mergedIntoTaskId: { not: null } } }), 2);
    const legacy = await p.investigationTask.findFirstOrThrow({ where: { mergedIntoTaskId: null, events: { some: { traceId: "legacy-trace" } } } });
    assert.equal(legacy.occurrenceCount, 3);
    assert.equal(legacy.requestCount, 1);

    const bill = (position: string, merchant: string, code: string, phase: string) =>
      log(position, "same-scheduler-trace", `event=alipay_automatic_delivery merchant_id=${merchant} bill_date=2026-12-04 check_status=FAIL error_code=${code} phase=${phase}`);
    const daily = bill("bill-1", "101", "EMPTY", "daily");
    const repeated = bill("bill-2", "101", "EMPTY", "retry");
    assert.equal(await store.persist(source, [daily, repeated, repeated]), 1);
    const firstBill = await p.errorEvent.findFirstOrThrow({ where: { sourcePositionKey: "bill-1" } });
    assert.equal((await p.investigationTask.findUniqueOrThrow({ where: { id: firstBill.taskId! } })).occurrenceCount, 2);
    assert.equal(await store.persist(source, [bill("bill-3", "102", "EMPTY", "retry"), bill("bill-4", "101", "MISSING_REFUND", "daily")]), 2);

    const scheduled = (key: string, merchant: string, date: string, code: string, offset: number) =>
      log(key, "", `service=billing event=alipay_automatic_delivery trigger=scheduled source_environment=production merchant_id=${merchant} bill_date=${date} phase=daily check_status=FAIL error_code=${code}`, offset);
    const receipt = log("receipt", "", "service=billing event=alipay_schedule status=failed bill_date=2026-12-04 phase=daily error_code=AUTOMATIC_DELIVERY_INCOMPLETE", 50000);
    const previous = scheduled("previous-day", "202", "2026-12-03", "EMPTY", 10000);
    const next = scheduled("next-day", "202", "2026-12-04", "EMPTY", 50000);
    const refund = scheduled("refund", "303", "2026-12-04", "REFUND", 50000);
    assert.equal(await store.persist(source, [previous, next, refund]), 2);
    const taskFor = async (pos: string) => (await p.errorEvent.findFirstOrThrow({ where: { sourcePositionKey: pos } })).taskId;
    assert.equal(await taskFor("previous-day"), await taskFor("next-day"));
    assert.notEqual(await taskFor("next-day"), await taskFor("refund"));
    const sibling = scheduled("sibling-empty", "606", "2026-12-04", "EMPTY", 50000);
    assert.equal(await store.persist(source, [sibling]), 1);
    assert.notEqual(await taskFor("sibling-empty"), await taskFor("previous-day"));
    await store.persist(source, [receipt, receipt]);
    const primary = await taskFor("refund");
    assert.equal(await taskFor("previous-day"), primary);
    assert.equal(await taskFor("receipt"), null);
    assert.equal((await p.investigationTask.findUniqueOrThrow({ where: { id: primary! } })).occurrenceCount, 4);
    await store.persist(source, [scheduled("late", "404", "2026-12-04", "LATE", 50000)]);
    assert.equal(await taskFor("late"), primary);
    await store.persist(source, [scheduled("another-round", "505", "2026-12-04", "OTHER", 50100), scheduled("gap", "202", "2026-12-06", "EMPTY", 90000)]);
    assert.notEqual(await taskFor("another-round"), primary);
    assert.notEqual(await taskFor("gap"), primary);
    const sameCode = scheduled("other-merchant-empty", "606", "2026-12-04", "EMPTY", 50000);
    assert.equal(await store.persist(source, [sameCode, sameCode]), 0);
    const children = await p.investigationErrorTask.findMany({ where: { taskId: primary! }, orderBy: { title: "asc" },
      select: { title: true, id: true, _count: { select: { events: true } } } });
    assert.deepEqual(children.map(c => [c.title, c._count.events]), [["EMPTY", 4], ["LATE", 1], ["REFUND", 1]]);
    assert.equal((await p.errorEvent.findFirstOrThrow({ where: { sourcePositionKey: "previous-day" } })).errorTaskId, children[0]!.id);
    assert.equal((await p.errorEvent.findFirstOrThrow({ where: { sourcePositionKey: "sibling-empty" } })).errorTaskId, children[0]!.id);
    assert.equal((await p.errorEvent.findFirstOrThrow({ where: { sourcePositionKey: "receipt" } })).errorTaskId, null);
    assert.notEqual((await p.errorEvent.findFirstOrThrow({ where: { sourcePositionKey: "gap" } })).errorTaskId, children[0]!.id);

  } finally { await db.close(); }
});


test("unresolved fingerprints persist across time gaps and historical unapproved duplicates merge without losing evidence", { skip: !process.env.DATABASE_URL }, async () => {
  const db = await isolatedDatabase(process.env.DATABASE_URL!);
  const p = db.prisma;
  try {
    const user = await p.user.create({ data: { authSubject: randomUUID() } });
    const connection = await p.gitLabConnection.create({ data: { userId: user.id, instanceUrl: "https://example.test", authType: "PAT", accessTokenCiphertext: "test", credentialKeyVersion: "v1" } });
    const group = await p.gitLabGroup.create({ data: { connectionId: connection.id, externalGroupId: "1", fullPath: "group" } });
    const workspace = await p.groupWorkspace.create({ data: { groupId: group.id, relativePath: "group", status: "READY" } });
    const source = await p.dataSourceConnection.create({ data: { workspaceId: workspace.id, type: "ALIYUN_SLS", status: "ENABLED", streamKey: "logs/first", configJson: { project: "logs", logstore: "first" }, credentialsCiphertext: "test", credentialKeyVersion: "v1" } });
    const store = new PrismaSlsDetectionStore(p, { getKey: () => Buffer.alloc(32) });
    const scope = { id: source.id, workspaceId: workspace.id, projectId: null };
    const time = 1795508547;
    const log = (position: string, offset: number, status = "502") => ({ sourcePositionKey: position, record: { namespace: "production", pod_name: "orders", container_name: "api", __time__: time + offset, service: "ec-saas", component: "domain", level: 50, method: "POST", status, msg: "request completed", traceId: position } });
    await store.persist(scope, [log("first-request", 0)]);
    const original = await p.investigationTask.findFirstOrThrow();
    await p.investigationTask.update({ where: { id: original.id }, data: { status: "AWAITING_APPROVAL", analyzedVersion: 1, investigationResultJson: { summary: "previous evidence" } } });
    assert.equal(await store.persist(scope, [log("new-request", 91 * 60)]), 0, "an unresolved identical fingerprint must reuse the task after 91 minutes");
    let main = await p.investigationTask.findUniqueOrThrow({ where: { id: original.id } });
    assert.equal(main.status, "INVESTIGATION_PENDING");
    assert.equal(main.occurrenceCount, 2);
    assert.equal(main.requestCount, 2);
    assert.equal(main.investigationResultJson, null);
    assert.equal(main.analyzedVersion, 0);
    assert.equal(await store.persist(scope, [log("different-status", 92 * 60, "503")]), 1);
    const historical = log("historical-duplicate", 93 * 60);
    const event = await p.errorEvent.create({ data: { dataSourceConnectionId: source.id, sourcePositionKey: historical.sourcePositionKey, sourceTimestamp: new Date(historical.record.__time__ * 1000), logEvidenceJson: historical.record, ...aggregationIdentity(historical.record) } });
    const duplicate = await p.investigationTask.create({ data: { workspaceId: workspace.id, errorEventId: event.id, status: "AWAITING_APPROVAL", firstSeenAt: event.sourceTimestamp, lastSeenAt: event.sourceTimestamp, investigationResultJson: { summary: "historical result" } } });
    await p.errorEvent.update({ where: { id: event.id }, data: { taskId: duplicate.id } });
    assert.equal(await store.reconcilePending(true), 1);
    assert.equal((await p.investigationTask.findUniqueOrThrow({ where: { id: duplicate.id } })).mergedIntoTaskId, original.id);
    assert.equal(await p.errorEvent.count({ where: { taskId: original.id } }), 3);
    main = await p.investigationTask.findUniqueOrThrow({ where: { id: original.id } });
    assert.equal(main.occurrenceCount, 3);
    assert.equal(main.lastSeenAt.getTime(), (time + 93 * 60) * 1000);
    assert.equal(await store.reconcilePending(true), 0);
    await p.approval.create({ data: { taskId: original.id, approverUserId: user.id, groupRoleAtApproval: "DEVELOPER", decision: "APPROVED", roleCheckedAt: new Date() } });
    assert.equal(await store.persist(scope, [log("after-approval", 94 * 60)]), 1);
    assert.equal((await p.investigationTask.findUniqueOrThrow({ where: { id: original.id } })).occurrenceCount, 3);
  } finally { await db.close(); }
});

test("context collection filters exact request IDs, redacts secrets and reads only bounded checkout code", async () => {
  const root = await mkdtemp(join(tmpdir(), "qolmes-context-"));
  try {
    const repo = join(root, "repo"); await mkdir(repo);
    execFileSync("git", ["init", "-q", repo]);
    await writeFile(join(repo, "handler.ts"), 'export const domain = "connection timeout";\n');
    await writeFile(join(repo, "secret.ts"), 'const domain = "private token";\n');
    execFileSync("git", ["add", "."], { cwd: repo });
    const source = { id: "s", workspaceId: null, projectId: "r", endpoint: "https://cn-shanghai.log.aliyuncs.com", project: "p", logstore: "l", accessKeyId: "credential-id", accessKeySecret: "credential-secret" };
    const adapter = new AliyunSlsAdapter({ create: () => ({ getProject: async () => ({}), getLogStore: async () => ({}), getLogs: async () => [
      { __time__: 1794818108, content: '{"traceId":"abc","msg":"causal exception password=customer-secret credential-secret"}' },
      { __time__: 1794818108, traceId: "unrelated", msg: "unrelated" },
    ] }) });
    const job = { outboxId: "o", taskId: "t", workspaceId: null, projectId: "r", errorEventId: "e", errorEvidence: { component: "domain" }, relatedLogs: [{ timestamp: "2026-11-16T08:35:08Z", correlationKey: "trace:abc", traceId: "abc" }], evidenceVersion: 1, projectPath: "group", workspacePath: "repo", attempts: 1, repositories: [{ id: "r", projectPath: "group/repo", workspacePath: "repo" }] };
    const prepared = await prepareInvestigation(job, { listEnabled: async () => [source] } as unknown as PrismaSlsDetectionStore, root, adapter);
    const output = JSON.stringify(prepared);
    assert.match(output, /causal exception/);
    assert.match(output, /handler.ts/);
    assert.doesNotMatch(output, /customer-secret|credential-secret|private token|unrelated|export const domain/);
    assert.match(output, /contextDiagnostics/);
    const legacy = await prepareInvestigation({ ...job, workspaceId: null, projectId: "r" }, { listEnabled: async () => [] } as unknown as PrismaSlsDetectionStore, root, adapter, async () => { throw new Error("Workspace snapshots must not replace legacy project checkout evidence"); });
    assert.match(JSON.stringify(legacy.codeEvidence), /handler.ts/);
    assert.equal(legacy.repositoryVersions, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("investigation snapshots cover all task statistics and retain older causal events", { skip: !process.env.DATABASE_URL }, async () => {
  const db = await isolatedDatabase(process.env.DATABASE_URL!);
  const p = db.prisma;
  try {
    const user = await p.user.create({ data: { authSubject: randomUUID() } });
    const connection = await p.gitLabConnection.create({ data: { userId: user.id, instanceUrl: "https://example.test", authType: "PAT", accessTokenCiphertext: "test", credentialKeyVersion: "v1" } });
    const group = await p.gitLabGroup.create({ data: { connectionId: connection.id, externalGroupId: "1", fullPath: "group" } });
    const workspace = await p.groupWorkspace.create({ data: { groupId: group.id, relativePath: "group", status: "READY" } });
    const source = await p.dataSourceConnection.create({ data: { workspaceId: workspace.id, type: "ALIYUN_SLS", configJson: {}, credentialsCiphertext: "test", credentialKeyVersion: "v1" } });
    const rows = [];
    for (let i = 0; i < 48; i++) {
      rows.push({ dataSourceConnectionId: source.id, sourcePositionKey: `completed-${i}`, sourceTimestamp: new Date(1795500000000 + i * 1000), correlationKey: `trace:t${i}`, traceId: `t${i}`, fingerprint: "502", logEvidenceJson: { msg: "request completed", status: 502, traceId: `t${i}` } });
      if (i < 9) for (const msg of ["金融商响应异常", "finance user-auth 上游异常"]) rows.push({ dataSourceConnectionId: source.id, sourcePositionKey: `${msg}-${i}`, sourceTimestamp: new Date(1795490000000 + i * 1000), correlationKey: `trace:t${i}`, traceId: `t${i}`, fingerprint: msg, logEvidenceJson: { content: { msg, status: 503, errorCode: "C0001", traceId: `t${i}` } } });
    }
    await p.errorEvent.createMany({ data: rows });
    const anchor = await p.errorEvent.findFirstOrThrow();
    const task = await p.investigationTask.create({ data: { workspaceId: workspace.id, errorEventId: anchor.id, occurrenceCount: 66, requestCount: 48 } });
    await p.errorEvent.updateMany({ data: { taskId: task.id } });
    await p.outboxMessage.create({ data: { aggregateType: "InvestigationTask", aggregateId: task.id, eventType: "InvestigationRequested", payload: {} } });
    const job = await new PrismaInvestigationStore(p).claim("tester");
    assert.ok(job);
    assert.equal(job.evidenceSummary?.totalLogs, 66);
    assert.equal(job.evidenceSummary?.totalRequests, 48);
    assert.equal(job.evidenceSummary?.requestsWithDiagnosticLogs, 9);
    assert.equal(job.evidenceSummary?.requestsWithoutDiagnosticLogs, 39);
    assert.equal(job.relatedLogs.length, 66);
    assert.match(JSON.stringify(job.relatedLogs), /金融商响应异常/);
    assert.equal(job.evidenceSummary?.messageTypes.find((t) => t.message === "金融商响应异常")?.logs, 9);
    await p.errorEvent.createMany({ data: Array.from({ length: 300 }, (_, i) => ({ taskId: task.id, dataSourceConnectionId: source.id, sourcePositionKey: `extra-${i}`, sourceTimestamp: new Date(1795600000000 + i * 1000), correlationKey: `trace:extra-${i}`, traceId: `extra-${i}`, fingerprint: "502", logEvidenceJson: { msg: "request completed", status: 502 } })) });
    const first = await p.outboxMessage.findFirstOrThrow();
    await p.outboxMessage.update({ where: { id: first.id }, data: { claimOwner: null, claimedAt: null } });
    const larger = await new PrismaInvestigationStore(p).claim("tester-2");
    assert.equal(larger?.evidenceSummary?.totalLogs, 366);
    assert.equal(larger?.evidenceSummary?.totalRequests, 348);
    assert.equal(larger?.evidenceSummary?.requestsWithDiagnosticLogs, 9);
    assert.equal(larger?.relatedLogs.length, 200);
    const snapshot = JSON.stringify(larger?.relatedLogs);
    assert.match(snapshot, /金融商响应异常/);
    assert.match(snapshot, /finance user-auth 上游异常/);

  } finally { await db.close(); }
});


test("context searches a diagnostic request before unrelated recent completion requests", async () => {
  const queries: string[] = [];
  const source = { id: "s", workspaceId: null, projectId: "r", endpoint: "https://cn-shanghai.log.aliyuncs.com", project: "p", logstore: "l", accessKeyId: "id", accessKeySecret: "secret" };
  const adapter = new AliyunSlsAdapter({ create: () => ({ getProject: async () => ({}), getLogStore: async () => ({}), getLogs: async (_project: string, _store: string, _from: Date, _to: Date, params: { query: string }) => { queries.push(params.query); return []; } }) });
  const rows = Array.from({ length: 12 }, (_, i) => ({ timestamp: "2026-11-24T10:00:00Z", correlationKey: `trace:completion-${i}`, traceId: `completion-${i}`, log: { msg: "request completed", status: 502 } }));
  rows.push({ timestamp: "2026-11-24T09:00:00Z", correlationKey: "trace:causal", traceId: "causal", log: { msg: "finance user-auth 上游异常", status: 503 } });
  const job = { outboxId: "o", taskId: "t", workspaceId: null, projectId: "r", errorEventId: "e", errorEvidence: {}, relatedLogs: rows, evidenceVersion: 1, projectPath: "g", workspacePath: null, attempts: 1 };
  await prepareInvestigation(job, { listEnabled: async () => [source] } as unknown as PrismaSlsDetectionStore, "/missing-checkout", adapter);
  assert.match(queries[0]!, /causal/);
  assert.equal(queries.length, 6);
});

test("investigation snapshots disclose a failed repository while preserving successful actual SHA metadata", async () => {
  const job = { outboxId: "o", taskId: "t", projectId: null, workspaceId: "w", errorEventId: "e", originProjectId: "ok", errorEvidence: { msg: "failed C0001", upstream: "two/api" }, relatedLogs: [], evidenceVersion: 1, projectPath: "group", workspacePath: null, attempts: 1, repositories: [{ id: "ok", projectPath: "one/api", branch: "dev", workspacePath: null }, { id: "bad", projectPath: "two/api", branch: "staging", workspacePath: null }] };
  const prepared = await prepareInvestigation(job, { listEnabled: async () => [] } as unknown as PrismaSlsDetectionStore, "/missing", undefined, async (repo) => {
    if(repo.id === "bad")throw new Error("credential-like-private-error");
    return { version: { projectId: repo.id, projectPath: repo.projectPath, branch: repo.branch!, commitSha: "a".repeat(40), readAt: new Date().toISOString(), status: "READ" }, search: async () => ["handler.ts:1"], close: async () => {} };
  });
  assert.equal(prepared.repositoryVersions?.[0]?.commitSha,"a".repeat(40));
  assert.equal(prepared.repositoryVersions?.[1]?.commitSha,null);
  assert.equal(prepared.repositoryVersions?.[1]?.status,"FAILED");
  assert.match(JSON.stringify(prepared),/REPOSITORY_READ_FAILED/);
  assert.doesNotMatch(JSON.stringify(prepared),/credential-like-private-error/);
});


test("repository evidence preserves only safe classified failures and never upstream messages", async () => {
  const codes = ["REPOSITORY_ACCESS_UNAVAILABLE", "REPOSITORY_API_TIMEOUT", "REPOSITORY_IDENTITY_CHANGED", "token=private-provider-response"];
  const job = { outboxId: "o", taskId: "t", projectId: null, workspaceId: "w", errorEventId: "e", originProjectId: "0", errorEvidence: { upstream: ["g/p1","g/p2","g/p3"] }, relatedLogs: [], evidenceVersion: 1, projectPath: "g", workspacePath: null, attempts: 1, repositories: codes.map((code, index) => ({ id: String(index), projectPath: `g/p${index}`, branch: "dev", workspacePath: null })) };
  for (const [index, code] of codes.entries()) {
    const prepared = await prepareInvestigation({ ...job, originProjectId: String(index) }, { listEnabled: async () => [] } as unknown as PrismaSlsDetectionStore, "/missing", undefined, async () => { throw new Error(code); });
    assert.equal(prepared.repositoryVersions?.[0]?.errorCode, index < 3 ? code : "REPOSITORY_READ_FAILED");
    assert.ok(prepared.repositoryVersions?.every(v => v.commitSha === null && v.status === "FAILED"));
    assert.doesNotMatch(JSON.stringify(prepared), /private-provider-response/);
  }
});

test("business fingerprints aggregate retries and distinguish merchant, date and failure", () => {
  const msg = "event=alipay_automatic_delivery phase=daily run_id=r1 tenant_id= merchant_id=101 source_environment=production bill_date=2026-12-04 check_status=FAIL error_code=EMPTY";
  const id = (text: string) => aggregationIdentity({ content: JSON.stringify({ msg: text, service: "billing" }) });
  const retry = id(msg.replace("daily", "retry").replace("r1", "r2"));
  assert.match(retry.fingerprint, /^business:/);
  assert.equal(retry.fingerprint, id(msg).fingerprint);
  assert.notEqual(retry.correlationKey, id(msg).correlationKey);
  for (const [a, b] of [["101", "102"], ["12-04", "12-05"], ["EMPTY", "REFUND"], ["production", "staging"]])
    assert.notEqual(id(msg.replace(a!, b!)).fingerprint, retry.fingerprint);
});
