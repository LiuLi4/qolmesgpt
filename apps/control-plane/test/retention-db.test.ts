import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { investigationRetentionDays, pruneInvestigationHistory } from "../dist/detection/retention.js";
import { isolatedDatabase } from "./database-fixture.ts";

test("retention accepts only positive whole days", () => {
  assert.equal(investigationRetentionDays("30"), 30);
  assert.equal(investigationRetentionDays("7"), 7);
  for (const value of ["", "0", "-2", "1.5", "NaN", "Infinity", "9".repeat(20)]) {
    assert.throws(() => investigationRetentionDays(value), /QOLMESGPT_RETENTION_DAYS/);
  }
});

test("retention expires task history at the cutoff and preserves evidence still in use", { skip: !process.env.DATABASE_URL }, async () => {
  const database = await isolatedDatabase(process.env.DATABASE_URL!);
  const db = database.prisma;
  try {
    const user = await db.user.create({ data: { authSubject: randomUUID() } });
    const git = await db.gitLabConnection.create({ data: { userId: user.id, instanceUrl: "https://gitlab.example.test", authType: "PAT", accessTokenCiphertext: "fixture", credentialKeyVersion: "v1" } });
    const group = await db.gitLabGroup.create({ data: { connectionId: git.id, externalGroupId: "1", fullPath: "test" } });
    const ws = await db.groupWorkspace.create({ data: { groupId: group.id, relativePath: "test", automationEnabled: false } });
    const source = await db.dataSourceConnection.create({ data: { workspaceId: ws.id, streamKey: "test/logs", type: "ALIYUN_SLS", configJson: { project: "test", logstore: "logs" }, credentialsCiphertext: "fixture", credentialKeyVersion: "v1" } });
    const cutoff = new Date("2026-11-01T00:00:00Z");
    const fresh = new Date(cutoff.getTime() + 1);
    const event = (createdAt: Date, taskId?: string) => db.errorEvent.create({ data: {
      createdAt, taskId, dataSourceConnectionId: source.id, sourcePositionKey: randomUUID(), sourceTimestamp: cutoff, fingerprint: "error", logEvidenceJson: { msg: "fixture" },
    } });
    const task = (errorEventId: string, updatedAt: Date) => db.investigationTask.create({ data: {
      createdAt: cutoff, updatedAt, errorEventId, workspaceId: ws.id, investigationResultJson: { summary: "fixture" },
    } });
    const expiredAnchor = await event(cutoff);
    const expired = await task(expiredAnchor.id, cutoff);
    await event(cutoff, expired.id);
    await db.outboxMessage.create({ data: { aggregateId: expired.id, aggregateType: "InvestigationTask", eventType: "InvestigationRequested", payload: {} } });
    const activeAnchor = await event(cutoff);
    const active = await task(activeAnchor.id, fresh);
    const shared = await event(cutoff, active.id);
    const merged = await task(shared.id, cutoff);
    await db.investigationTask.update({where:{id:merged.id},data:{mergedIntoTaskId:active.id,updatedAt:cutoff}});
    const standalone = await event(fresh);
    await event(cutoff);
    const runs = await Promise.all([pruneInvestigationHistory(db, cutoff), pruneInvestigationHistory(db, cutoff)]);
    assert.equal(runs.reduce((sum, r) => sum + r.tasks, 0), 2);
    assert.equal(await db.outboxMessage.count(), 0);
    assert.deepEqual((await db.investigationTask.findMany()).map(t => t.id), [active.id]);
    // Concurrent batches can skip a row locked by the other transaction.
    await pruneInvestigationHistory(db, cutoff);
    assert.deepEqual(new Set((await db.errorEvent.findMany()).map(e => e.id)), new Set([activeAnchor.id, shared.id, standalone.id]));
    assert.deepEqual(await pruneInvestigationHistory(db, cutoff), { tasks: 0, events: 0 });
    assert.deepEqual(await pruneInvestigationHistory(db, fresh), { tasks: 1, events: 3 });
    assert.equal(await db.dataSourceConnection.count(), 1);
  } finally { await database.close(); }
});
