import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { decryptSecret, encryptSecret } from "@qolmesgpt/security";
import { isolatedDatabase } from "./database-fixture.ts";
import { RepositoryLogSources } from "../dist/integrations/sls/repository-sources.js";
import { PrismaSlsDetectionStore } from "../dist/detection/prisma.js";
import { PrismaSlsDataSourceWriter } from "../dist/integrations/sls/prisma.js";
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

test("workspace catalog, atomic stream bindings, ownership and explicit adoption preserve original state", { skip: !process.env.DATABASE_URL }, async () => {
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
    async function repository(name: string, workspaceId: string, active: boolean) {
      const item = await p.project.create({ data: { connectionId: git.id, groupId: group.id, externalProjectId: name, pathWithNamespace: "root/" + name, defaultBranch: "main", createdByUserId: user.id } });
      await p.workspaceRepository.create({ data: { workspaceId, projectId: item.id, active } });
      return item.id;
    }
    const a = await repository("a", w, true);
    const b = await repository("b", w, true);
    const inactive = await repository("inactive", w, false);
    const foreign = await repository("foreign", other.id, true);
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
    const service = new RepositoryLogSources(p, cipher, "v1", factory);
    const conn = await service.connect(user.id, w, config);
    assert.deepEqual(Object.keys(conn).sort(), ["endpoint", "id", "project"]);
    assert.equal((await service.connect(user.id, w, config)).id, conn.id);
    const list = await service.directory(user.id, w, conn.id, "orders", 0, 2);
    assert.deepEqual(list.items.map(i => i.name), ["orders", "orders-extra"]);
    assert.equal(list.nextOffset, 2);
    assert.equal((await service.directory(user.id, w, conn.id, "orders", 2, 2)).nextOffset, null);
    assert.deepEqual((await service.overview(user.id, w)).repositories.map(r => r.projectId), [a, b]);
    const bind = (projectId: string, logstores: string[]) => service.bind(user.id, w, { projectId, connectionId: conn.id, logstores });
    await assert.rejects(service.overview(outsider.id, w));
    await assert.rejects(service.directory(user.id, other.id, conn.id, "", 0, 10));
    for (const id of [foreign, inactive, "invalid"]) await assert.rejects(bind(id, ["orders"]));
    await assert.rejects(bind(a, ["orders", "orders"]));
    await assert.rejects(bind(a, ["orders", "private"]), error => !String(error).includes("fixture-secret"));
    assert.equal(await p.dataSourceConnection.count(), 0);
    const result = await bind(a, ["orders", "orders-extra"]);
    assert.deepEqual(await service.bind(user.id, w.toUpperCase(), { projectId: a.toUpperCase(), connectionId: conn.id.toUpperCase(), logstores: ["orders", "orders-extra"] }), result);
    assert.equal((await service.directory(user.id, w.toUpperCase(), conn.id.toUpperCase(), "orders", 0, 1)).items[0]?.boundProjectId, a);
    await assert.rejects(bind(b, ["orders"]));
    assert.equal((await bind(b, ["orders-later"])).sources.length, 1);
    const attempts = await Promise.allSettled([bind(a, ["race"]), bind(b, ["race"])]);
    assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(await p.dataSourceConnection.count(), 4);
    const writer = new PrismaSlsDataSourceWriter(p, cipher, "v1");
    await assert.rejects(writer.createForWorkspace(w, user.id, { ...config, logstore: "orders" }));
    await assert.rejects(writer.createForWorkspace(w, user.id, { ...config, logstore: "unrelated" }, result.sources[0]!.id));
    const legacy = await writer.createForWorkspace(w, user.id, { ...config, logstore: "legacy", consumerGroup: "old-group", accessKeyId: "expired" });
    const before = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: legacy.id } });
    await p.sLSConsumerState.create({ data: { connectionId: legacy.id, consumerGroup: "old-group", checkpointSummary: { cursor: "durable" } } });
    const event = await p.errorEvent.create({ data: { dataSourceConnectionId: legacy.id, sourcePositionKey: "1", sourceTimestamp: new Date(), logEvidenceJson: {}, fingerprint: "before" } });
    assert.equal((await service.overview(user.id, w)).legacySources[0]?.id, legacy.id);
    await assert.rejects(bind(a, ["legacy"]));
    await assert.rejects(service.adopt(user.id, other.id, legacy.id, foreign));
    assert.equal((await service.adopt(user.id, w.toUpperCase(), legacy.id.toUpperCase(), b.toUpperCase())).id, legacy.id);
    assert.equal((await service.adopt(user.id, w, legacy.id, b)).id, legacy.id);
    await assert.rejects(service.adopt(user.id, w, legacy.id, a));
    const after = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: legacy.id }, include: { consumerState: true } });
    assert.deepEqual(after.configJson, before.configJson);
    assert.equal(after.status, "ENABLED");
    assert.equal(after.slsConnectionId, conn.id);
    assert.ok(after.boundAt);
    assert.ok(after.enabledAt);
    assert.equal(await p.dataSourceVerification.count({ where: { connectionId: after.id, status: "PASSED" } }), 2);
    assert.equal(after.boundProjectId, b);
    assert.deepEqual(after.consumerState?.checkpointSummary, { cursor: "durable" });
    assert.equal((await p.errorEvent.findUniqueOrThrow({ where: { id: event.id } })).originProjectId, null);
    assert.equal((await p.groupWorkspace.findUniqueOrThrow({ where: { id: w } })).automationEnabled, false);
    assert.ok(calls.includes("legacy"));
    const trackedId = result.sources[0]!.id;
    await p.sLSConsumerState.create({ data: { connectionId: trackedId, consumerGroup: "tracked", checkpointSummary: { cursor: "same" } } });
    const initial = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: trackedId } });
    const renew = () => service.connect(user.id, w, { ...config, accessKeyId: "renewed", accessKeySecret: "new-secret", securityToken: "new-sts" });
    rejectRenewal = true;
    await assert.rejects(renew());
    assert.equal((await p.dataSourceConnection.findUniqueOrThrow({ where: { id: trackedId } })).credentialsCiphertext, initial.credentialsCiphertext);
    rejectRenewal = false;
    names.push("concurrent");
    beforeRead = async name => {
      if (name === "concurrent") {
        beforeRead = undefined;
        assert.equal((await renew()).id, conn.id);
      }
    };
    await assert.rejects(bind(a, ["concurrent"]), /凭据已更新/);
    assert.equal(await p.dataSourceConnection.count(), 5);
    const rotated = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: trackedId }, include: { consumerState: true } });
    assert.deepEqual(JSON.parse(cipher.decrypt(rotated.credentialsCiphertext)), { accessKeyId: "renewed", accessKeySecret: "new-secret", securityToken: "new-sts" });
    assert.ok(rotated.updatedAt > initial.updatedAt);
    assert.equal(rotated.enabledAt?.getTime(), initial.enabledAt?.getTime());
    assert.deepEqual(rotated.consumerState?.checkpointSummary, { cursor: "same" });
    assert.equal((await renew()).id, conn.id);
    assert.ok((await bind(a, ["concurrent"])).sources.length);
    names.push("appeared");
    beforeRead = async () => {
      beforeRead = undefined;
      await bind(a, ["appeared"]);
    };
    await assert.rejects(service.connect(user.id, w, { ...config, accessKeyId: "third-id" }), /新增了 Logstore/);
    assert.equal((await p.dataSourceConnection.findUniqueOrThrow({ where: { id: trackedId } })).credentialsCiphertext, rotated.credentialsCiphertext);
    const renewedLegacy = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: legacy.id } });
    assert.equal(renewedLegacy.credentialsCiphertext, rotated.credentialsCiphertext);
    assert.equal(renewedLegacy.boundAt?.getTime(), after.boundAt?.getTime());
    assert.equal(rotated.boundAt?.getTime(), initial.boundAt?.getTime());

    // A project connection created after adoption must verify and attach those same sources.
    const early = await writer.createForWorkspace(w, user.id, { ...config, project: "early-project", logstore: "legacy" });
    const oldStart = new Date("2025-01-01");
    await p.dataSourceConnection.update({ where: { id: early.id }, data: { status: "PAUSED", enabledAt: oldStart } });
    assert.equal((await service.adopt(user.id, w, early.id, a)).status, "PAUSED");
    assert.equal((await p.dataSourceConnection.findUniqueOrThrow({ where: { id: early.id } })).slsConnectionId, null);
    const shared = await service.connect(user.id, w, { ...config, project: "early-project", accessKeyId: "renewed" });
    const attached = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: early.id } });
    assert.equal(attached.slsConnectionId, shared.id);
    assert.equal(attached.status, "PAUSED");
    await assert.rejects(service.enable(outsider.id, w, early.id, a));
    await assert.rejects(service.enable(user.id, w, early.id, b));
    assert.equal((await service.enable(user.id, w, early.id, a.toUpperCase())).status, "ENABLED");
    const resumed = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: early.id } });
    assert.equal(resumed.boundAt?.getTime(), attached.boundAt?.getTime());
    assert.equal(resumed.enabledAt?.getTime(), oldStart.getTime());
    for (const status of ["VERIFIED", "FAILED", "ENABLED"] as const) {
      const logstore = "history-" + status.toLowerCase();
      names.push(logstore);
      const historical = await writer.createForWorkspace(w, user.id, { ...config, logstore });
      await p.dataSourceConnection.update({ where: { id: historical.id }, data: { status, enabledAt: status === "ENABLED" ? oldStart : null } });
      assert.equal((await service.adopt(user.id, w, historical.id, b)).status, "ENABLED");
      const adopted = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: historical.id } });
      assert.ok(adopted.enabledAt);
      if (status === "ENABLED") assert.equal(adopted.enabledAt.getTime(), oldStart.getTime());
    }

    // Before stream uniqueness, different sources could consume one physical Logstore.
    const duplicateName = "old-log";
    names.push(duplicateName);
    await p.groupWorkspace.update({ where: { id: w }, data: { automationEnabled: true } });
    const monitor = new PrismaSlsDetectionStore(p, keys);
    async function legacyCopy(label: string) {
      const source = await p.dataSourceConnection.create({ data: {
        workspaceId: w, type: "ALIYUN_SLS", status: "ENABLED", enabledAt: oldStart,
        configJson: { endpoint, project: config.project, logstore: duplicateName, consumerGroup: label },
        credentialsCiphertext: rotated.credentialsCiphertext, credentialKeyVersion: "v1",
      } });
      await p.errorEvent.create({ data: { dataSourceConnectionId: source.id, sourcePositionKey: "old-event", sourceTimestamp: oldStart, logEvidenceJson: {}, fingerprint: label } });
      await p.sLSConsumerState.create({ data: { connectionId: source.id, consumerGroup: label, checkpointSummary: { cursor: label }, shardAssignments: [1] } });
      assert.equal(await monitor.claim(source.id, label, label), true);
      return source;
    }
    const unselected = await legacyCopy("preserve-history");
    const selected = await legacyCopy("continue-here");
    const inFlight = new PrismaSlsDetectionStore(p, keys);
    const renewLease = inFlight.renew.bind(inFlight);
    inFlight.renew = async (connectionId, workerId) => {
      const renewed = await renewLease(connectionId, workerId);
      assert.equal(renewed, true);
      assert.equal((await service.adopt(user.id, w, selected.id, a)).id, selected.id);
      return renewed;
    };
    const lateLog = { sourcePositionKey: "after-adoption", record: { level: 50, msg: "archived event", __time__: Math.floor(Date.now() / 1000) } };
    await assert.rejects(inFlight.persist({ id: unselected.id, workspaceId: w, projectId: null }, [lateLog], "preserve-history"), /paused|lease/i);
    assert.equal(await p.errorEvent.count({ where: { dataSourceConnectionId: unselected.id, sourcePositionKey: "after-adoption" } }), 0);
    assert.equal(await monitor.renew(selected.id, "continue-here"), true);
    assert.equal(await monitor.renew(unselected.id, "preserve-history"), false);
    assert.equal(await monitor.claim(unselected.id, "preserve-history", "new-worker"), false);
    const archived = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: unselected.id }, include: { consumerState: true } });
    await p.workspaceRepository.update({ where: { workspaceId_projectId: { workspaceId: w, projectId: a } }, data: { active: false } });
    const hiddenOwner = await service.overview(user.id, w);
    assert.equal(hiddenOwner.repositories.some(repo => repo.projectId === a), false);
    assert.equal(hiddenOwner.legacySources.find(source => source.id === unselected.id)?.ownedByProjectId, a);
    await p.workspaceRepository.update({ where: { workspaceId_projectId: { workspaceId: w, projectId: a } }, data: { active: true } });
    assert.equal(archived.status, "PAUSED");
    assert.equal(archived.boundProjectId, null);
    assert.equal(archived.consumerState?.status, "STOPPED");
    assert.equal(archived.consumerState?.workerId, null);
    assert.equal(archived.consumerState?.leaseExpiresAt, null);
    assert.deepEqual(archived.consumerState?.shardAssignments, []);
    assert.deepEqual(archived.consumerState?.checkpointSummary, { cursor: "preserve-history" });
    assert.equal((await p.errorEvent.findFirstOrThrow({ where: { dataSourceConnectionId: unselected.id } })).fingerprint, "preserve-history");
    assert.deepEqual((await p.sLSConsumerState.findUniqueOrThrow({ where: { connectionId: selected.id } })).checkpointSummary, { cursor: "continue-here" });
    assert.equal((await bind(a, [duplicateName])).sources[0]?.id, selected.id);
    assert.equal((await service.adopt(user.id, w, selected.id, a)).id, selected.id);
    await assert.rejects(service.adopt(user.id, w, unselected.id, b), { status: 409 });
    await assert.rejects(bind(b, [duplicateName]), { status: 409 });
    assert.deepEqual((await service.directory(user.id, w, conn.id, duplicateName, 0, 10)).items[0], { name: duplicateName, boundProjectId: a, legacySourceId: null });

    const retiredKey = { getKey: () => Buffer.alloc(32, 7) };
    const unavailable = JSON.stringify(encryptSecret(JSON.stringify({ accessKeyId: "old", accessKeySecret: "old" }), "retired", retiredKey));
    await p.slsProjectConnection.update({ where: { id: conn.id }, data: { credentialKeyVersion: "retired", credentialsCiphertext: unavailable } });
    await assert.rejects(service.directory(user.id, w, conn.id, "", 0, 1), { status: 503 });
    rejectRenewal = true;
    await assert.rejects(renew(), { status: 422 });
    assert.equal((await p.slsProjectConnection.findUniqueOrThrow({ where: { id: conn.id } })).credentialsCiphertext, unavailable);
    rejectRenewal = false;
    assert.equal((await renew()).id, conn.id);
    const recovered = await p.slsProjectConnection.findUniqueOrThrow({ where: { id: conn.id } });
    assert.equal(recovered.credentialKeyVersion, "v1");
    assert.equal(JSON.parse(cipher.decrypt(recovered.credentialsCiphertext)).accessKeyId, "renewed");
    assert.equal((await p.dataSourceConnection.findUniqueOrThrow({ where: { id: selected.id } })).credentialsCiphertext, recovered.credentialsCiphertext);

  } finally { await db.close(); }
});
