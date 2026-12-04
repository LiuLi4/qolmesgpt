import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { isolatedDatabase } from "./database-fixture.ts";
import { PrismaInvestigationStore } from "../dist/investigation/prisma.js";
import { workloadIdentity } from "../dist/investigation/workload-origin.js";
import { createInvestigationRuntime } from "../dist/investigation/runtime.js";

test("unidentified work parks without an outbox, retries, and only attributes matching source/workload evidence", { skip: !process.env.DATABASE_URL }, async () => {
  const db = await isolatedDatabase(process.env.DATABASE_URL!);
  const oldUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = db.connectionString;
  const runtime = await createInvestigationRuntime();
  const p = db.prisma;
  const store = new PrismaInvestigationStore(p);
  try {
    const user = await p.user.create({ data: { authSubject: randomUUID() } });
    const git = await p.gitLabConnection.create({ data: { userId: user.id, instanceUrl: "https://git.example", authType: "PAT", accessTokenCiphertext: "x", credentialKeyVersion: "v1" } });
    const group = await p.gitLabGroup.create({ data: { connectionId: git.id, externalGroupId: "g", fullPath: "root" } });
    const ws = await p.groupWorkspace.create({ data: { groupId: group.id, relativePath: "root", status: "READY", automationEnabled: true } });
    const makeSource = (logstore: string) => p.dataSourceConnection.create({ data: {
      workspaceId: ws.id, type: "ALIYUN_SLS", streamKey: "logs/" + logstore, configJson: { project: "logs", logstore },
      credentialsCiphertext: "x", credentialKeyVersion: "v1",
    } });
    const shared = await makeSource("shared"), other = await makeSource("other");
    const record = (container: string) => ({ "k8s.container.name": container, "k8s.deployment.name": container, "k8s.namespace.name": "stage", msg: "failed" });
    const event = (sourceId: string, container: string, taskId?: string, workloadKey?: string) => p.errorEvent.create({ data: {
      dataSourceConnectionId: sourceId, sourceTimestamp: new Date(), sourcePositionKey: randomUUID(), fingerprint: "test",
      logEvidenceJson: record(container), workloadKey, taskId,
    } });
    const trigger = await event(shared.id, "orders");
    const task = await p.investigationTask.create({ data: { workspaceId: ws.id, errorEventId: trigger.id } });
    await p.errorEvent.update({ where: { id: trigger.id }, data: { taskId: task.id } });
    const workloadKey = workloadIdentity(record("orders"))!;
    assert.ok(workloadKey);
    const same = await event(shared.id, "orders", task.id, workloadKey);
    const historical = await event(shared.id, "orders", task.id);
    const sibling = await event(shared.id, "billing", task.id);
    const remote = await event(other.id, "orders", task.id, workloadKey);
    const unrelated = await event(shared.id, "orders", undefined, workloadKey);
    await store.retry(task.id);
    assert.equal(await new PrismaInvestigationStore(p, randomUUID()).claim("unrelated"), null);
    const first = await new PrismaInvestigationStore(p, task.id).claim("first");
    assert.ok(first);
    assert.equal(await runtime.prepare(first, "first"), null);
    const parked = await p.investigationTask.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal(parked.status, "PENDING_IDENTIFICATION");
    assert.match(JSON.stringify(parked.investigationResultJson), /唯一/);
    assert.equal(await p.outboxMessage.count(), 0);
    assert.equal(await store.claim("idle"), null);

    const repo = await p.project.create({ data: { connectionId: git.id, groupId: group.id, externalProjectId: "orders", pathWithNamespace: "root/orders", defaultBranch: "main", createdByUserId: user.id } });
    await p.workspaceRepository.create({ data: { workspaceId: ws.id, projectId: repo.id, investigationBranch: "main" } });
    await p.workloadRepositoryMap.create({ data: { workspaceId: ws.id, sourceId: shared.id, projectId: repo.id, branch: "main", repositoryConfigVersion: ws.repositoryConfigVersion, workloadKey, evidence: { matcherVersion: 2, file: "deployment.yaml" } } });
    await store.retry(task.id);
    const second = await store.claim("second");
    assert.ok(second);
    await assert.rejects(store.recordOrigin(second, "expired-owner", repo.id), /lease lost/);
    const identified = await runtime.prepare(second, "second");
    assert.equal(identified?.originProjectId, repo.id);
    assert.equal(identified?.repositoryVersions?.[0]?.projectId, repo.id);
    const owners = await p.errorEvent.findMany({ select: { id: true, originProjectId: true, workloadKey: true } });
    for (const { id } of [trigger, same, historical]) {
      assert.equal(owners.find(e => e.id === id)?.originProjectId, repo.id);
      assert.equal(owners.find(e => e.id === id)?.workloadKey, workloadKey);
    }
    for (const { id } of [sibling, remote, unrelated]) assert.equal(owners.find(e => e.id === id)?.originProjectId, null);
    await p.groupWorkspace.update({ where: { id: ws.id }, data: { repositoryConfigVersion: { increment: 1 } } });
    await store.complete(second.outboxId, "second", { summary: "stale", rootCause: "", proposedFix: "", codeContext: [], confidence: "low" }, second.evidenceVersion, second.repositoryConfigVersion);
    assert.equal((await p.investigationTask.findUniqueOrThrow({ where: { id: task.id } })).status, "INVESTIGATION_PENDING");
  } finally {
    await runtime.close();
    process.env.DATABASE_URL = oldUrl;
    await db.close();
  }
});
