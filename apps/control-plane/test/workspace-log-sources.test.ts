import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { decryptSecret, encryptSecret } from "@qolmesgpt/security";
import { isolatedDatabase } from "./database-fixture.ts";
import { WorkspaceLogSources } from "../dist/integrations/sls/workspace-sources.js";
import { slsProjectSettings } from "../dist/integrations/sls/config.js";

const endpoint = "https://cn-shanghai.log.aliyuncs.com";
const config = { endpoint, project: "telemetry", accessKeyId: "fixture-id", accessKeySecret: "fixture-secret" };

test("accepts only regional HTTPS SLS endpoints and DNS-safe project names before using credentials", () => {
  assert.deepEqual(slsProjectSettings(endpoint + "/", "telemetry"), { endpoint, project: "telemetry" });
  for (const url of ["http://cn-shanghai.log.aliyuncs.com", endpoint + "/path", endpoint + ":444", endpoint + ".example.org", "https://localhost", "https://user@cn-shanghai.log.aliyuncs.com"])
    assert.throws(() => slsProjectSettings(url, "telemetry"));
  for (const name of ["a/b", "domain.example", "user@host", "%2f", "x?x", "x\n"])
    assert.throws(() => slsProjectSettings(endpoint, name));
});

test("workspace catalog, verified atomic configuration, rotation and resuming preserve source state", { skip: !process.env.DATABASE_URL }, async () => {
  const db = await isolatedDatabase(process.env.DATABASE_URL!);
  const p = db.prisma;
  try {
    const user = await p.user.create({ data: { authSubject: randomUUID() } });
    const outsider = await p.user.create({ data: { authSubject: randomUUID() } });
    const git = await p.gitLabConnection.create({ data: { userId: user.id, instanceUrl: "https://git.example", authType: "PAT", accessTokenCiphertext: "x", credentialKeyVersion: "v1" } });
    const group = await p.gitLabGroup.create({ data: { connectionId: git.id, externalGroupId: "1", fullPath: "root" } });
    const workspace = await p.groupWorkspace.create({ data: { groupId: group.id, relativePath: "root", status: "READY", automationEnabled: false } });
    const w = workspace.id;
    const otherGroup = await p.gitLabGroup.create({ data: { connectionId: git.id, externalGroupId: "2", fullPath: "other" } });
    const other = await p.groupWorkspace.create({ data: { groupId: otherGroup.id, relativePath: "other", status: "READY" } });
    const keys = { getKey: () => Buffer.alloc(32, 1) };
    const cipher = { encrypt: (value: string) => encryptSecret(value, "v1", keys), decrypt: (value: string) => decryptSecret(JSON.parse(value), keys) };
    const names = ["legacy", "orders", "orders-extra", "orders-later", "private", "race"];
    const calls: string[] = [];
    let rejectRenewal = false;
    let beforeRead: ((name: string) => Promise<void>) | undefined;
    const factory = { create: (credentials: { accessKeyId: string }) => ({
      listLogStore: async (_p: string, { logstoreName, offset, size }: { logstoreName: string; offset: number; size: number }) => {
        const filtered = names.filter(n => n.includes(logstoreName));
        return { logstores: filtered.slice(offset, offset + size), count: Math.min(size, filtered.length), total: filtered.length };
      },
      getLogStore: async (_p: string, name: string) => {
        if (!names.includes(name)) throw new Error("upstream includes fixture-secret");
        return { logstoreName: name };
      },
      getLogs: async (_p: string, name: string) => {
        calls.push(name);
        if (beforeRead) await beforeRead(name);
        if (rejectRenewal && credentials.accessKeyId === "renewed" && name === "orders") throw new Error("denied");
        if (credentials.accessKeyId === "expired") throw new Error("Expired STS");
        if (name === "private") throw new Error("upstream includes fixture-secret");
        return [];
      },
    }) };
    const service = new WorkspaceLogSources(p, cipher, "v1", factory);
    const conn = await service.connect(user.id, w, config);
    assert.deepEqual(Object.keys(conn).sort(), ["endpoint", "id", "project"]);
    assert.equal((await service.connect(user.id, w, config)).id, conn.id);
    const list = await service.directory(user.id, w, conn.id, "orders", 0, 2);
    assert.deepEqual(list.items.map(i => i.name), ["orders", "orders-extra"]);
    assert.equal(list.nextOffset, 2);
    assert.equal((await service.directory(user.id, w, conn.id, "orders", 2, 2)).nextOffset, null);
    assert.deepEqual(await service.overview(user.id, w), { connections: [conn], sources: [] });
    const configure = (logstores: string[]) => service.configure(user.id, w, { connectionId: conn.id, logstores });
    await assert.rejects(service.overview(outsider.id, w), { status: 404 });
    await assert.rejects(service.directory(user.id, other.id, conn.id, "", 0, 10), { status: 404 });
    await assert.rejects(service.configure(user.id, other.id, { connectionId: conn.id, logstores: ["orders"] }), { status: 404 });
    await assert.rejects(configure(["orders", "orders"]), { status: 400 });
    await assert.rejects(configure(["orders", "private"]), error => !String(error).includes("fixture-secret"));
    assert.equal(await p.dataSourceConnection.count(), 0);

    const result = await configure(["orders", "orders-extra"]);
    assert.deepEqual(await service.configure(user.id, w.toUpperCase(), { connectionId: conn.id.toUpperCase(), logstores: ["orders", "orders-extra"] }), result);
    assert.deepEqual((await service.directory(user.id, w, conn.id, "orders", 0, 1)).items, [{ name: "orders", configured: true }]);
    const concurrent = await Promise.all([configure(["race"]), configure(["race"])]);
    assert.deepEqual(concurrent[0], concurrent[1]);
    assert.equal(await p.dataSourceConnection.count(), 3);
    const trackedId = result.sources[0]!.id;
    await p.sLSConsumerState.create({ data: { connectionId: trackedId, consumerGroup: "tracked", checkpointSummary: { cursor: "same" } } });
    const initial = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: trackedId } });
    const renew = () => service.connect(user.id, w, { ...config, accessKeyId: "renewed", accessKeySecret: "new-secret", securityToken: "new-sts" });
    rejectRenewal = true;
    await assert.rejects(renew(), { status: 422 });
    assert.equal((await p.dataSourceConnection.findUniqueOrThrow({ where: { id: trackedId } })).credentialsCiphertext, initial.credentialsCiphertext);
    rejectRenewal = false;
    names.push("concurrent");
    beforeRead = async name => {
      if (name === "concurrent") {
        beforeRead = undefined;
        await renew();
      }
    };
    await assert.rejects(configure(["concurrent"]), /凭据已更新/);
    const rotated = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: trackedId }, include: { consumerState: true } });
    assert.deepEqual(JSON.parse(cipher.decrypt(rotated.credentialsCiphertext)), { accessKeyId: "renewed", accessKeySecret: "new-secret", securityToken: "new-sts" });
    assert.equal(rotated.enabledAt?.getTime(), initial.enabledAt?.getTime());
    assert.deepEqual(rotated.consumerState?.checkpointSummary, { cursor: "same" });
    assert.equal((await renew()).id, conn.id);
    names.push("appeared");
    beforeRead = async () => {
      beforeRead = undefined;
      await configure(["appeared"]);
    };
    await assert.rejects(service.connect(user.id, w, { ...config, accessKeyId: "third-id" }), /新增了 Logstore/);
    assert.equal((await p.dataSourceConnection.findUniqueOrThrow({ where: { id: trackedId } })).credentialsCiphertext, rotated.credentialsCiphertext);

    const start = new Date("2025-01-01T00:00:00Z");
    const historical = await p.dataSourceConnection.create({ data: {
      workspaceId: w, type: "ALIYUN_SLS", streamKey: "early-project/legacy", status: "PAUSED", enabledAt: start,
      configJson: { endpoint, project: "early-project", logstore: "legacy", consumerGroup: "old-group" },
      credentialsCiphertext: rotated.credentialsCiphertext, credentialKeyVersion: "v1",
    } });
    assert.equal((await service.overview(user.id, w)).sources.find(s => s.id === historical.id)?.status, "PAUSED");
    await assert.rejects(service.enable(outsider.id, w, historical.id), { status: 404 });
    assert.equal((await service.enable(user.id, w, historical.id)).status, "ENABLED");
    const direct = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: historical.id } });
    assert.equal(direct.slsConnectionId, null);
    assert.equal(direct.enabledAt?.getTime(), start.getTime());
    assert.equal(await p.dataSourceVerification.count({ where: { connectionId: direct.id, status: "PASSED" } }), 2);
    const shared = await service.connect(user.id, w, { ...config, project: "early-project" });
    assert.equal((await p.dataSourceConnection.findUniqueOrThrow({ where: { id: direct.id } })).slsConnectionId, shared.id);
    assert.equal((await p.groupWorkspace.findUniqueOrThrow({ where: { id: w } })).automationEnabled, false);

    const unavailable = JSON.stringify(encryptSecret(JSON.stringify({ accessKeyId: "old", accessKeySecret: "old" }), "retired", { getKey: () => Buffer.alloc(32, 7) }));
    await p.slsProjectConnection.update({ where: { id: conn.id }, data: { credentialKeyVersion: "retired", credentialsCiphertext: unavailable } });
    await assert.rejects(service.directory(user.id, w, conn.id, "", 0, 1), { status: 503 });
    rejectRenewal = true;
    await assert.rejects(renew(), { status: 422 });
    assert.equal((await p.slsProjectConnection.findUniqueOrThrow({ where: { id: conn.id } })).credentialsCiphertext, unavailable);
    rejectRenewal = false;
    assert.equal((await renew()).id, conn.id);
    const recovered = await p.slsProjectConnection.findUniqueOrThrow({ where: { id: conn.id } });
    assert.equal(recovered.credentialKeyVersion, "v1");
    assert.equal((await p.dataSourceConnection.findUniqueOrThrow({ where: { id: trackedId } })).credentialsCiphertext, recovered.credentialsCiphertext);
  } finally { await db.close(); }
});

test("shared stream migration keeps configured consumers and evidence and fences duplicate leases", { skip: !process.env.DATABASE_URL }, async () => {
  const name = "0012_shared_sources";
  const db = await isolatedDatabase(process.env.DATABASE_URL!, name);
  const p = db.prisma;
  try {
    const user = await p.user.create({ data: { authSubject: randomUUID() } });
    const connection = await p.gitLabConnection.create({ data: { userId: user.id, instanceUrl: "https://git.example", authType: "PAT", accessTokenCiphertext: "x", credentialKeyVersion: "v1" } });
    const group = await p.gitLabGroup.create({ data: { connectionId: connection.id, externalGroupId: "1", fullPath: "root" } });
    const workspace = await p.groupWorkspace.create({ data: { groupId: group.id, relativePath: "root", status: "READY", automationEnabled: false }, select: { id: true } });
    const repo = await p.project.create({ data: { connectionId: connection.id, groupId: group.id, externalProjectId: "p", pathWithNamespace: "root/p", defaultBranch: "main", createdByUserId: user.id } });
    await p.workspaceRepository.create({ data: { workspaceId: workspace.id, projectId: repo.id }, select: { projectId: true } });
    const start = new Date("2025-01-01T00:00:00Z");
    const leaseExpiry = new Date("2090-01-01T00:00:00Z");
    const create = async (logstore: string, status: "PAUSED" | "ENABLED" | "FAILED", checkpoint: string) => {
      const source = await p.dataSourceConnection.create({ data: {
        workspaceId: workspace.id, type: "ALIYUN_SLS", status, enabledAt: start,
        configJson: { endpoint, project: "telemetry", logstore, consumerGroup: checkpoint },
        credentialsCiphertext: "cipher-" + checkpoint, credentialKeyVersion: "old-version",
      } });
      await p.sLSConsumerState.create({ data: { connectionId: source.id, consumerGroup: checkpoint, workerId: checkpoint, status: "RUNNING", leaseExpiresAt: leaseExpiry, checkpointSummary: { cursor: checkpoint }, shardAssignments: [0] } });
      return source;
    };
    const duplicate = await create("orders", "ENABLED", "duplicate");
    const preferred = await create("orders", "PAUSED", "preferred");
    const standalone = await create("legacy", "FAILED", "standalone");
    await p.$executeRaw`UPDATE "DataSourceConnection" SET "streamKey"='telemetry/orders',"boundProjectId"=${repo.id}::uuid,"boundAt"=now() WHERE id=${preferred.id}::uuid`;
    const eventId = randomUUID();
    await p.$executeRaw`INSERT INTO "ErrorEvent" (id,"dataSourceConnectionId","sourcePositionKey","sourceTimestamp","logEvidenceJson",fingerprint,"originProjectId")
      VALUES (${eventId}::uuid,${duplicate.id}::uuid,'old',now(),'{"message":"old"}'::jsonb,'old',${repo.id}::uuid)`;
    const projectOnly = await p.dataSourceConnection.create({ data: {
      projectId: repo.id, type: "ALIYUN_SLS", status: "ENABLED", enabledAt: start, configJson: preferred.configJson!,
      credentialsCiphertext: "old-project-credentials", credentialKeyVersion: "old-version",
    } });
    await p.sLSConsumerState.create({ data: { connectionId: projectOnly.id, consumerGroup: "old-project", status: "RUNNING", workerId: "old-project", leaseExpiresAt: leaseExpiry, checkpointSummary: { cursor: "project-cursor" }, shardAssignments: [1] } });
    const oldProjectEvidence = randomUUID();
    await p.$executeRaw`INSERT INTO "ErrorEvent" (id,"dataSourceConnectionId","sourcePositionKey","sourceTimestamp","logEvidenceJson",fingerprint)
      VALUES (${oldProjectEvidence}::uuid,${projectOnly.id}::uuid,'project-old',now(),'{}'::jsonb,'project-old')`;
    await db.applyMigration(name);
    const retired = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: projectOnly.id }, include: { consumerState: true } });
    assert.equal(retired.status, "PAUSED");
    assert.equal(retired.projectId, repo.id);
    assert.equal(retired.credentialsCiphertext, projectOnly.credentialsCiphertext);
    assert.equal(retired.consumerState?.status, "STOPPED");
    assert.equal(retired.consumerState?.workerId, null);
    assert.equal(retired.consumerState?.leaseExpiresAt, null);
    assert.deepEqual(retired.consumerState?.checkpointSummary, { cursor: "project-cursor" });
    assert.equal(await p.errorEvent.count({ where: { id: oldProjectEvidence, dataSourceConnectionId: retired.id } }), 1);
    await assert.rejects(p.dataSourceConnection.update({ where: { id: projectOnly.id }, data: { status: "ENABLED" } }));
    const winner = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: preferred.id }, include: { consumerState: true } });
    assert.equal(winner.streamKey, "telemetry/orders");
    assert.equal(winner.status, "PAUSED");
    assert.equal(winner.credentialsCiphertext, preferred.credentialsCiphertext);
    assert.equal(winner.credentialKeyVersion, preferred.credentialKeyVersion);
    assert.deepEqual(winner.configJson, preferred.configJson);
    assert.equal(winner.enabledAt?.getTime(), start.getTime());
    assert.deepEqual(winner.consumerState?.checkpointSummary, { cursor: "preferred" });
    assert.equal(winner.consumerState?.consumerGroup, "preferred");
    const archived = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: duplicate.id }, include: { consumerState: true } });
    assert.equal(archived.streamKey, null);
    assert.equal(archived.status, "PAUSED");
    assert.equal(archived.consumerState?.status, "STOPPED");
    assert.equal(archived.consumerState?.workerId, null);
    assert.equal(archived.consumerState?.leaseExpiresAt, null);
    assert.deepEqual(archived.consumerState?.shardAssignments, []);
    assert.deepEqual(archived.consumerState?.checkpointSummary, { cursor: "duplicate" });
    assert.deepEqual(await p.errorEvent.findUniqueOrThrow({ where: { id: eventId }, select: { dataSourceConnectionId: true, originProjectId: true, logEvidenceJson: true } }), { dataSourceConnectionId: duplicate.id, originProjectId: repo.id, logEvidenceJson: { message: "old" } });
    const only = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: standalone.id } });
    assert.equal(only.streamKey, "telemetry/legacy");
    assert.equal(only.status, "FAILED");
    assert.equal(only.slsConnectionId, null);
    assert.equal((await p.groupWorkspace.findUniqueOrThrow({ where: { id: workspace.id }, select: { automationEnabled: true } })).automationEnabled, false);
    await assert.rejects(p.dataSourceConnection.update({ where: { id: duplicate.id }, data: { status: "ENABLED" } }));
    await assert.rejects(p.dataSourceConnection.update({ where: { id: duplicate.id }, data: { status: "ENABLED", streamKey: "telemetry/fake" } }));
    await assert.rejects(p.dataSourceConnection.update({ where: { id: duplicate.id }, data: { status: "ENABLED", streamKey: "telemetry/orders" } }));
  } finally { await db.close(); }
});
