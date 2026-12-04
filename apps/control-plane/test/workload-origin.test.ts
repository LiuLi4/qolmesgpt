import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { encryptSecret } from "@qolmesgpt/security";
import { cachedWorkloadOrigin, resolveWorkloadOrigin, workloadIdentity } from "../dist/investigation/workload-origin.js";
import { isolatedDatabase } from "./database-fixture.ts";

const log = {
  "__tag__:_cluster_id_": "cluster-a",
  "__tag__:_namespace_": "production",
  "__tag__:_pod_name_": "ec-saas-domain-prod-tob-7d646f6dbd-4x7qr",
  "__tag__:_container_name_": "domain",
  "__tag__:_image_name_": "sha256:" + "a".repeat(64),
  content: JSON.stringify({ service: "ec-saas", component: "domain", msg: "private diagnostic" }),
};

test("source-scoped workload key is stable across replicas and distinct across clusters, namespaces, containers and images", () => {
  const key = workloadIdentity(log);
  assert.ok(key);
  const fromContents = Object.fromEntries(Object.entries(log).map(([field, value]) =>
    [field.replace(/^__tag__:_(pod_name|container_name|namespace|image_name)_$/, "__qolmes_workload.Contents.$1"), value]));
  assert.equal(workloadIdentity(fromContents), key);
  assert.equal(workloadIdentity({ ...fromContents, "__qolmes_workload.conflict": 1 }), null);
  assert.equal(workloadIdentity({ ...log, log: "application text" }), key);
  const conflicting = { ...log, "__tag__:_container_name_": "spoofed" };
  assert.equal(workloadIdentity({ ...log, log: conflicting, content: JSON.stringify(conflicting) }), key);
  assert.equal(workloadIdentity({ level: "error", log: conflicting, content: log.content }), null);
  assert.equal(workloadIdentity({ log: conflicting }), null);
  assert.equal(workloadIdentity({ content: JSON.stringify(conflicting) }), null);
  assert.equal(workloadIdentity({ eventId: "anchor", logEvidenceJson: log }), key);
  assert.equal(workloadIdentity({ eventId: "anchor", log: { ...log, "__tag__:_pod_name_": "ec-saas-domain-prod-tob-7b7df488bf-f6vqk" } }), key);
  for (const [field, value] of [["cluster_id", "cluster-b"], ["namespace", "test"], ["container_name", "proxy"], ["image_name", "sha256:" + "b".repeat(64)]]) {
    assert.notEqual(workloadIdentity({ ...log, [`__tag__:_${field}_`]: value }), key);
  }
  assert.equal(workloadIdentity({ content: log.content }), null);
  assert.equal(workloadIdentity({ pod_name: "api", container_name: "api" }), null);
  assert.notEqual(workloadIdentity({ ...log, "__tag__:_pod_name_": "ec-saas-domain-prod-tob-filenames-admin" }), key);
  assert.equal(workloadIdentity({ "__tag__:_container_name_": "domain", "__tag__:_image_name_": log["__tag__:_image_name_"] }), null);
});

test("GitLab branch proof, cache isolation, conflicting evidence and unreadable candidates", { skip: !process.env.DATABASE_URL }, async () => {
  const db = await isolatedDatabase(process.env.DATABASE_URL!);
  const projects = new Map<string, { name: string; files: Record<string, string> }>();
  const seen: string[] = [];
  const sha = "3".repeat(40);
  let inaccessible = "";
  const provider = createServer((req, res) => {
    const uri = new URL(req.url!, "http://local.test");
    const match = /^\/api\/v4\/projects\/(\d+)(.*)$/.exec(uri.pathname);
    if (!match || req.method !== "GET" || req.headers["private-token"] !== "fixture-token") { res.writeHead(403).end(); return; }
    const [, id, endpoint] = match;
    seen.push(id + endpoint);
    const project = projects.get(id!);
    if (!project || inaccessible === id) { res.writeHead(403).end("private provider diagnostic"); return; }
    if (!endpoint) { res.end(JSON.stringify({ id, path_with_namespace: project.name })); return; }
    if (endpoint === "/repository/branches/selected") { res.end(JSON.stringify({ name: "selected", commit: { id: sha } })); return; }
    if (uri.searchParams.get("ref") !== sha) { res.writeHead(400).end(); return; }
    if (endpoint === "/repository/tree") {
      const dir = uri.searchParams.get("path") ?? "";
      const entries = new Map();
      for (const path of Object.keys(project.files)) {
        if (dir && !path.startsWith(dir + "/")) continue;
        const [name, child] = (dir ? path.slice(dir.length + 1) : path).split("/");
        entries.set(name, { name, path: dir ? dir + "/" + name : name, type: child ? "tree" : "blob", mode: child ? "040000" : "100644" });
      }
      res.end(JSON.stringify([...entries.values()]));
      return;
    }
    const file = /^\/repository\/files\/(.+)\/raw$/.exec(endpoint!);
    const body = file && project.files[decodeURIComponent(file[1]!)];
    if (typeof body === "string") res.end(body);
    else res.writeHead(404).end();
  });
  provider.listen(0, "127.0.0.1");
  try {
    await once(provider, "listening");
    const p = db.prisma;
    const user = await p.user.create({ data: { authSubject: randomUUID() } });
    const keys = { getKey: () => Buffer.alloc(32, 4) };
    const conn = await p.gitLabConnection.create({ data: { userId: user.id, instanceUrl: "http://127.0.0.1:" + (provider.address() as AddressInfo).port,
      authType: "PAT", accessTokenCiphertext: JSON.stringify(encryptSecret("fixture-token", "v1", keys)), credentialKeyVersion: "v1" } });
    const group = await p.gitLabGroup.create({ data: { connectionId: conn.id, externalGroupId: "1", fullPath: "examples" } });
    const workspace = await p.groupWorkspace.create({ data: { groupId: group.id, relativePath: "examples" } });
    const workspaceId = workspace.id;
    const sourceData = { workspaceId, type: "ALIYUN_SLS" as const, configJson: {}, credentialKeyVersion: "v1", credentialsCiphertext: "fixture" };
    const source = await p.dataSourceConnection.create({ data: sourceData });
    const another = await p.dataSourceConnection.create({ data: sourceData });
    const add = async (externalProjectId: string, name: string, files: Record<string, string>) => {
      projects.set(externalProjectId, { name, files });
      const project = await p.project.create({ data: { externalProjectId, connectionId: conn.id, groupId: group.id, pathWithNamespace: name, defaultBranch: "unused", createdByUserId: user.id } });
      await p.workspaceRepository.create({ data: { workspaceId, projectId: project.id, investigationBranch: "selected" } });
      return project.id;
    };
    const packageFile = { "package.json": JSON.stringify({ name: "ec-saas-domain", private: true, description: "private package details" }) };
    const origin = await add("1", "examples/ec-saas-domain", packageFile);
    await add("2", "examples/unused", { "README.md": "ec-saas-domain" });
    const resolve = (record: typeof log = log) => resolveWorkloadOrigin(p, keys, workspaceId, source.id, record);
    const cache = () => cachedWorkloadOrigin(p, workspaceId, source.id, log);
    assert.deepEqual(await Promise.all([resolve(), resolve()]), [origin, origin]);
    const files = projects.get("2")!.files;
    files["go.mod"] = "module " + new URL(conn.instanceUrl).host + "/examples/unused.git\n";
    const goLog = { ...log, "__tag__:_pod_name_": "unused-7d646f6dbd-4x7qr", "__tag__:_container_name_": "unused" };
    const goProject = await p.project.findFirstOrThrow({ where: { externalProjectId: "2" } });
    assert.equal(await resolve(goLog), goProject.id);
    await p.workloadRepositoryMap.deleteMany({ where: { projectId: goProject.id } });
    files["go.mod"] = "module wrong.example/examples/unused.git\n";
    assert.equal(await resolve(goLog), null);
    delete files["go.mod"];
    const before = seen.length;
    assert.equal(await resolve(), origin);
    assert.equal(seen.length, before);
    assert.equal(await p.workloadRepositoryMap.count(), 1);
    const saved = await p.workloadRepositoryMap.findFirstOrThrow();
    assert.equal((saved.evidence as { commit: string }).commit, sha);
    assert.doesNotMatch(JSON.stringify(saved), /fixture-token|private package details|private diagnostic/);
    assert.equal(await cachedWorkloadOrigin(p, workspaceId, another.id, log), null);
    const membership = { workspaceId_projectId: { workspaceId, projectId: origin } };
    await p.workspaceRepository.update({ where: membership, data: { active: false } });
    assert.equal(await cache(), null);
    await p.workspaceRepository.update({ where: membership, data: { active: true, investigationBranch: "changed" } });
    assert.equal(await cache(), null);
    await p.workspaceRepository.update({ where: membership, data: { investigationBranch: "selected" } });
    await p.groupWorkspace.update({ where: { id: workspaceId }, data: { repositoryConfigVersion: { increment: 1 } } });
    assert.equal(await cache(), null);
    await p.workloadRepositoryMap.deleteMany();
    inaccessible = "2";
    assert.equal(await resolve(), null);
    inaccessible = "";
    const unrelatedFiles = projects.get("2")!.files;
    projects.get("2")!.files = Object.fromEntries(Array.from({ length: 101 }, (_, i) => ["file-" + i, ""]));
    assert.equal(await resolve(), null);
    projects.get("2")!.files = unrelatedFiles;
    assert.equal(await resolve({ ...log, "__tag__:_container_name_": "sidecar" }), null);
    assert.equal(await resolve({ ...log, "__tag__:_image_name_": "registry.test/team/unused:v2" }), null);
    assert.equal(await p.workloadRepositoryMap.count(), 0);

    const declaration = 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ledger-worker\n  namespace: production\nspec:\n  template:\n    spec:\n      containers:\n        - name: consumer\n          image: warehouse/processes:1\n';
    projects.get("2")!.files["k8s/workers.yaml"] = declaration;
    const worker = { ...log, "__tag__:_pod_name_": "ledger-worker-7d646f6dbd-4x7qr", "__tag__:_container_name_": "consumer", "__tag__:_image_name_": "warehouse/processes:2" };
    const second = await p.project.findFirstOrThrow({ where: { externalProjectId: "2" } });
    assert.equal(await resolve(worker), second.id);
    assert.equal(await resolve({ ...worker, "__tag__:_namespace_": "other" }), null);
    assert.equal(await resolve({ ...worker, "__tag__:_container_name_": "proxy" }), null);
    assert.equal(await resolve({ ...worker, "__tag__:_image_name_": "registry.test/another" }), null);
    await p.workloadRepositoryMap.deleteMany();
    await add("3", "other/ec-saas-domain", { ...packageFile, "deploy/workers.yaml": declaration });
    assert.equal(await resolve(), null);
    assert.equal(await resolve(worker), null);
    assert.equal(await p.workloadRepositoryMap.count(), 0);
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await db.close();
  }
});
