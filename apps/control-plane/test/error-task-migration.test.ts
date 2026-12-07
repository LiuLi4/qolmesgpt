import assert from "node:assert/strict";
import test from "node:test";
import { isolatedDatabase } from "./database-fixture.ts";

test("existing tasks retain their report and acquire error-specific child IDs for all events", { skip: !process.env.DATABASE_URL }, async () => {
  const migration = "0018_investigation_error_tasks";
  const db = await isolatedDatabase(process.env.DATABASE_URL!, migration);
  const p = db.prisma;
  try {
    const user = await p.user.create({ data: { authSubject: "owner" } });
    const connection = await p.gitLabConnection.create({ data: { userId: user.id, instanceUrl: "https://git.test", authType: "PAT", accessTokenCiphertext: "fixture", credentialKeyVersion: "v1" } });
    const group = await p.gitLabGroup.create({ data: { connectionId: connection.id, externalGroupId: "1", fullPath: "billing" } });
    const workspace = await p.groupWorkspace.create({ data: { groupId: group.id, relativePath: "billing", status: "READY" } });
    const source = await p.dataSourceConnection.create({ data: { workspaceId: workspace.id, streamKey: "prod/billing", type: "ALIYUN_SLS", configJson: { project: "prod", logstore: "billing" }, credentialsCiphertext: "fixture", credentialKeyVersion: "v1" } });
    const rows = [{ msg: "event=job error_code=EMPTY" }, { content: { errorCode: "EMPTY" } }, { msg: 'errorCode="MISSING"' }, { msg: "upstream timed out" }];
    const ids: string[] = [];
    for (const [index, log] of rows.entries()) {
      const e = await p.errorEvent.create({ data: { dataSourceConnectionId: source.id, sourcePositionKey: String(index), sourceTimestamp: new Date(), logEvidenceJson: log, fingerprint: "old" }, select: { id: true } });
      ids.push(e.id);
    }
    const task = await p.investigationTask.create({ data: { workspaceId: workspace.id, errorEventId: ids[0]!, status: "AWAITING_APPROVAL", investigationResultJson: { summary: "original" } } });
    await p.errorEvent.updateMany({ where: { id: { in: ids } }, data: { taskId: task.id } });
    await db.applyMigration(migration);
    const children = await p.investigationErrorTask.findMany({ where: { taskId: task.id }, orderBy: { title: "asc" }, include: { _count: { select: { events: true } } } });
    assert.deepEqual(children.map(c => [c.title, c._count.events]), [["EMPTY", 2], ["MISSING", 1], ["upstream timed out", 1]]);
    assert.deepEqual((await p.investigationTask.findUniqueOrThrow({ where: { id: task.id } })).investigationResultJson, { summary: "original" });
    assert.equal(await p.outboxMessage.count(), 0);
  } finally { await db.close(); }
});
