import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { getWebRuntime } from "../dist/control-plane.js";
import { connectionCredentials } from "../dist/workspace-log-sources.js";
import { isolatedDatabase } from "../../control-plane/test/database-fixture.ts";
import { PrismaSlsDetectionStore, WorkspaceLogSources } from "@qolmesgpt/control-plane";
import { decryptSecret, encryptSecret } from "@qolmesgpt/security";

test("SLS credentials come from one complete input, including its own session token", () => {
  const env = {
    ALIBABA_CLOUD_ACCESS_KEY_ID: "cloud-id", ALIBABA_CLOUD_ACCESS_KEY_SECRET: "cloud-key", ALIBABA_CLOUD_SECURITY_TOKEN: "cloud-token",
    SLS_ACCESS_KEY_ID: "legacy-id", SLS_ACCESS_KEY_SECRET: "legacy-key", SLS_SECURITY_TOKEN: "legacy-token",
  };
  const manual = { accessKeyId: "manual-id", accessKeySecret: "manual-key" };
  assert.deepEqual(connectionCredentials(manual, env), manual);
  assert.deepEqual(connectionCredentials({}, env), { accessKeyId: "cloud-id", accessKeySecret: "cloud-key", securityToken: "cloud-token" });
  assert.throws(() => connectionCredentials({ accessKeyId: "partial" }, env));
  assert.throws(() => connectionCredentials({}, { ...env, ALIBABA_CLOUD_ACCESS_KEY_SECRET: "" }));
  assert.deepEqual(connectionCredentials({}, { SLS_ACCESS_KEY_ID: "legacy-id", SLS_ACCESS_KEY_SECRET: "legacy-key" }), { accessKeyId: "legacy-id", accessKeySecret: "legacy-key" });
});

test("HTTP connection, directory and shared source routes authenticate workspace access and return only public fields", { skip: !process.env.DATABASE_URL }, async t => {
  const db = await isolatedDatabase(process.env.DATABASE_URL);
  const oldUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = db.connectionString;
  process.env.PORT = "0";
  const runtime = await getWebRuntime();
  const p = db.prisma;
  const user = await p.user.create({ data: { authSubject: randomUUID() } });
  const outsider = await p.user.create({ data: { authSubject: randomUUID() } });
  const keys = { getKey: () => Buffer.alloc(32, 2) };
  const cipher = { encrypt: v => encryptSecret(v, "v1", keys), decrypt: v => decryptSecret(JSON.parse(v), keys) };
  const fixture = {
    listLogStore: async () => ({ total: 1, count: 1, logstores: ["frontend"] }),
    getLogStore: async () => ({ logstoreName: "frontend" }),
    getLogs: async () => [{ message: "sample-private-value" }],
  };
  runtime.workspaceSources = new WorkspaceLogSources(p, cipher, "v1", { create: () => fixture });
  runtime.userId = user.id;
  const git = await p.gitLabConnection.create({ data: { userId: user.id, instanceUrl: "https://git.example", authType: "PAT", accessTokenCiphertext: "x", credentialKeyVersion: "v1" } });
  const group = await p.gitLabGroup.create({ data: { connectionId: git.id, externalGroupId: "g", fullPath: "g" } });
  const workspace = await p.groupWorkspace.create({ data: { groupId: group.id, relativePath: "g", status: "READY" } });
  const { server } = await import("../dist/index.js");
  if (!server.listening) await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await runtime.close();
    await db.close();
    process.env.DATABASE_URL = oldUrl;
  });
  const base = `http://127.0.0.1:${server.address().port}/api/workspaces/${workspace.id}`;
  const post = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const cfg = { endpoint: "https://cn-shanghai.log.aliyuncs.com", project: "observability", accessKeyId: "test-key", accessKeySecret: "test-secret" };
  const unsafePost = await fetch(base + "/sls-connections", { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(cfg) });
  assert.equal(unsafePost.status, 415);
  const response = await post("/sls-connections", cfg);
  assert.equal(response.status, 200);
  const conn = await response.json();
  assert.deepEqual(Object.keys(conn).sort(), ["endpoint", "id", "project"]);
  const directory = `/sls-connections/${conn.id}/logstores`;
  assert.equal((await fetch(base + directory + "?offset=-1")).status, 400);
  assert.equal((await fetch(base + directory + "?limit=101")).status, 400);
  assert.equal((await (await fetch(base + directory)).json()).items[0].name, "frontend");
  const selection = { connectionId: conn.id, logstores: ["frontend"] };
  assert.equal((await post("/log-sources", { ...selection, connectionId: {} })).status, 400);
  const created = await post("/log-sources", selection);
  assert.equal(created.status, 200);
  const [source] = (await created.json()).sources;
  assert.equal((await post(`/log-sources/${source.id}/enable`, {})).status, 200);
  assert.equal((await post("/log-source-bindings", selection)).status, 404);
  assert.equal((await post(`/log-sources/${source.id}/adopt`, {})).status, 404);
  const rulesPath = `/log-sources/${source.id}/error-rules`;
  const rules = { minLevel: null, minStatus: 502, keywords: ["failed", "异常"], ignorePhrases: ["failed=0"] };
  assert.equal((await post(rulesPath, {...rules, minLevel: -1})).status, 400);
  assert.equal((await post(rulesPath, { minLevel: null, minStatus: null, keywords: [], ignorePhrases: [] })).status, 400);
  assert.deepEqual(await (await post(rulesPath, rules)).json(), { errorRules: rules });
  const store = new PrismaSlsDetectionStore(p, keys);
  const [configured] = await store.listEnabled(source.id);
  assert.deepEqual(configured.errorRules, rules);
  const batches = [
    {msg:"正常完成 failed=0", level:50}, {msg:"failed=0 额度异常"}, {msg:"failed=0",status:502}, {msg:"failed=01"},
  ].map((record,i)=>({record:{...record,__time__:1794818108},sourcePositionKey:"rule-"+i}));
  assert.equal(await store.claim(source.id, "test-group", "rules-worker"), true);
  await store.persist(configured, batches.slice(0,2), "rules-worker");
  await store.release(source.id,"rules-worker");
  await store.persist(configured, batches.slice(2));
  const events = await p.errorEvent.findMany({where:{dataSourceConnectionId:source.id}, select:{sourcePositionKey:true}, orderBy:{sourcePositionKey:"asc"}});
  assert.deepEqual(events.map(e=>e.sourcePositionKey),["rule-1","rule-2","rule-3"]);
  const data = await (await fetch(base + "/log-sources")).json();
  assert.deepEqual(Object.keys(data).sort(), ["connections", "sources"]);
  assert.equal(data.sources[0].status, "ENABLED");
  assert.deepEqual(data.sources[0].errorRules, rules);
  assert.deepEqual((await (await fetch(base + directory)).json()).items, [{ name: "frontend", configured: true }]);
  assert.doesNotMatch(JSON.stringify(data), /test-secret|test-key|Ciphertext|sample-private/);
  runtime.userId = outsider.id;
  assert.equal((await post(rulesPath, rules)).status,404);
  assert.equal((await fetch(base + "/log-sources")).status, 404);
  assert.equal((await fetch(base + directory)).status, 404);
  assert.equal((await post("/log-sources", { ...selection, userId: user.id })).status, 404);
  const remove = () => fetch(base + "/log-sources/" + source.id, { method: "DELETE" });
  assert.equal((await remove()).status, 404);
  runtime.userId = user.id;
  const event = await p.errorEvent.create({ data: { dataSourceConnectionId: source.id, sourcePositionKey: "saved",
    sourceTimestamp: new Date(), logEvidenceJson: { msg: "saved error" }, fingerprint: "saved" } });
  const task = await p.investigationTask.create({ data: { workspaceId: workspace.id, errorEventId: event.id } });
  await p.sLSConsumerState.update({ where: {connectionId:source.id}, data: { consumerGroup: "group", workerId: "active",
    status: "RUNNING", leaseExpiresAt: new Date(Date.now()+30_000), shardAssignments: [1], checkpointSummary: { position: "saved" } } });
  assert.equal((await remove()).status, 200);
  assert.equal((await remove()).status, 200);
  assert.deepEqual((await (await fetch(base + "/log-sources")).json()).sources, []);
  assert.equal((await (await fetch(base + directory)).json()).items[0].configured, false);
  assert.equal((await post(`/log-sources/${source.id}/enable`, {})).status, 404);
  const archived = await p.dataSourceConnection.findUniqueOrThrow({ where: { id: source.id }, include: { consumerState: true } });
  assert.equal(archived.status, "PAUSED");
  assert.equal(archived.consumerState.workerId, null);
  assert.equal(archived.consumerState.status, "STOPPED");
  assert.deepEqual(archived.consumerState.checkpointSummary, { position: "saved" });
  assert.equal((await p.investigationTask.findUniqueOrThrow({ where: { id: task.id }, include: { errorEvent: true } })).errorEvent.dataSourceConnectionId, source.id);
  const replacement = (await (await post("/log-sources", selection)).json()).sources[0];
  assert.notEqual(replacement.id, source.id);
  await remove();
  assert.equal((await (await fetch(base + "/log-sources")).json()).sources[0].id, replacement.id);
});
