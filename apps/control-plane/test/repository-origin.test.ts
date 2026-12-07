import assert from "node:assert/strict";
import { workloadIdentity } from "../dist/investigation/workload-origin.js";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { isolatedDatabase } from "./database-fixture.ts";
import { evidence, PrismaSlsDetectionStore } from "../dist/detection/prisma.js";
import { PrismaInvestigationStore } from "../dist/investigation/prisma.js";
import { packInvestigationEvidence, requestKey } from "../dist/investigation/evidence.js";
import { prepareInvestigation } from "../dist/investigation/context.js";
import type { InvestigationJob } from "../dist/investigation/prisma.js";
import type { AliyunSlsAdapter } from "../dist/integrations/sls/adapter.js";
import { goModulePins, referencedProjects, repositoryAliases } from "../dist/investigation/repository-leads.js";

test("bounded stored evidence retains the workload tags from a large SLS record", () => {
  const tags = { "__tag__:_pod_name_": "orders-prod", "__tag__:_container_name_": "orders", "__tag__:_namespace_": "apps" };
  const noise = Object.fromEntries(Array.from({length: 120}, (_, i) => ["imageDebug" + i, "x".repeat(120)]));
  assert.equal(workloadIdentity(evidence({ ...noise, ...tags }, [])), workloadIdentity(tags));
});

test("a shared stream isolates unresolved workloads and reuses confirmed mappings while retaining cross-service traces", { skip: !process.env.DATABASE_URL }, async () => {
  const db = await isolatedDatabase(process.env.DATABASE_URL!);
  const p = db.prisma;
  try {
    const user = await p.user.create({ data: { authSubject: randomUUID() } });
    const conn = await p.gitLabConnection.create({ data: { userId: user.id, instanceUrl: "https://example.test", authType: "PAT", accessTokenCiphertext: "fixture", credentialKeyVersion: "v1" } });
    const group = await p.gitLabGroup.create({ data: { connectionId: conn.id, externalGroupId: "1", fullPath: "group" } });
    const workspace = await p.groupWorkspace.create({ data: { groupId: group.id, relativePath: "group", status: "READY" } });
    const scope = { workspaceId: workspace.id, projectId: null };
    const sourceData = { ...scope, type: "ALIYUN_SLS" as const, status: "ENABLED" as const, configJson: {}, credentialsCiphertext: "fixture", credentialKeyVersion: "v1" };
    const createRepo = async (name: string) => {
      const project = await p.project.create({ data: { connectionId: conn.id, groupId: group.id, externalProjectId: name, pathWithNamespace: "group/" + name, defaultBranch: "dev", createdByUserId: user.id } });
      await p.workspaceRepository.create({ data: { workspaceId: workspace.id, projectId: project.id, investigationBranch: "stable" } });
      return project;
    };
    const front = await createRepo("frontend");
    const back = await createRepo("backend");
    const source = await p.dataSourceConnection.create({ data: { ...sourceData, configJson: { project: "logs", logstore: "shared" }, streamKey: "logs/shared" } });
    const store = new PrismaSlsDetectionStore(p, { getKey: () => Buffer.alloc(32) });
    const tags = (container: string) => ({ namespace: "production", pod_name: container + "-fc8d99567-ab123", container_name: container });
    const write = (container: string, traceId: string, pos: string, msg = "request failed") => store.persist({ id: source.id, ...scope }, [{ sourcePositionKey: pos, record: { ...tags(container), __time__: 1794818108, level: 50, traceId, msg } }]);
    assert.equal(await write("unknown-a", "one", "old"), 1);
    assert.equal(await write("unknown-b", "one", "other"), 1);
    assert.equal(await write("unknown-a", "one", "old"), 0);
    for (const [container, projectId] of [["frontend", front.id], ["backend", back.id]]) {
      await p.workloadRepositoryMap.create({ data: { workspaceId: workspace.id, sourceId: source.id, workloadKey: workloadIdentity(tags(container))!, projectId, branch: "stable", repositoryConfigVersion: workspace.repositoryConfigVersion, evidence: { matcherVersion: 2 } } });
    }
    assert.equal(await write("frontend", "cross", "first"), 1);
    assert.equal(await write("backend", "other", "second"), 1);
    assert.equal(await write("backend", "cross", "propagation", "backend failure"), 0);
    const retired = await p.dataSourceConnection.create({ data: { ...sourceData, configJson: { project: "logs", logstore: "shared" }, status: "PAUSED" } });
    await p.errorEvent.create({ data: { dataSourceConnectionId: retired.id, sourcePositionKey: "historic", logEvidenceJson: {}, fingerprint: "historic", sourceTimestamp: new Date() } });
    assert.equal(await write("frontend", "new-trace", "historic"), 0);
    const retiredProject = await p.dataSourceConnection.create({ data: { ...sourceData, workspaceId: null, projectId: front.id, configJson: { project: "logs", logstore: "shared" }, status: "PAUSED" } });
    await p.errorEvent.create({ data: { dataSourceConnectionId: retiredProject.id, sourcePositionKey: "project-historic", logEvidenceJson: {}, fingerprint: "old", sourceTimestamp: new Date() } });
    assert.equal(await write("frontend", "replayed", "project-historic"), 0);
    for (const pos of ["historic", "project-historic"]) {
      assert.equal(await p.errorEvent.count({ where: { sourcePositionKey: pos } }), 1);
    }
    for (const sourcePositionKey of ["no-id-a","no-id-b"]) {
      assert.equal(await store.persist({ id: source.id, ...scope }, [{ sourcePositionKey, record: { __time__: 1794818108, level: 50, msg: "common error", requestId: "reused" } }]), 1);
    }
    const tasks = await p.investigationTask.findMany({ include: { errorEvent: true, events: true } });
    assert.equal(tasks.length, 6);
    const reporting = tasks.find((t) => t.errorEvent.originProjectId === front.id)!;
    assert.deepEqual(new Set(reporting.events.map((e) => e.originProjectId)), new Set([front.id, back.id]));
    await p.outboxMessage.updateMany({ data: { availableAt: new Date(Date.now() + 100_000) } });
    await p.outboxMessage.updateMany({ where: { aggregateId: reporting.id }, data: { availableAt: new Date(0) } });
    const claimed = await new PrismaInvestigationStore(p).claim("test");
    assert.equal(claimed?.originProjectId, front.id);
    assert.equal(claimed?.triggerSourceId, source.id);
  } finally { await db.close(); }
});

const repo = (id: string) => ({ id, projectPath: "g/" + id, branch: "selected", workspacePath: null });
const base: InvestigationJob = { taskId: "task", outboxId: "out", projectId: null, workspaceId: "ws", errorEventId: "anchor", triggerSourceId: "entry-source", originProjectId: "entry", relatedLogs: [
  { eventId: "anchor", originProjectId: "entry", sourceId: "entry-source", traceId: "shared", timestamp: "2026-12-02T00:00:00Z", log: { msg: "request failed" } },
], errorEvidence: { msg: "request failed" }, evidenceVersion: 1, projectPath: "g", workspacePath: null, attempts: 1, repositories: [repo("unrelated"), repo("processor"), repo("entry"), repo("shipping")] };
const empty = { listEnabled: async () => [] } as unknown as PrismaSlsDetectionStore;

test("selected reporting branch is searched first, then static dependency and matching trace lead into saved repositories", async () => {
  const order: string[] = [];
  const sources = { cachedOrigin: async (_ws: string, _source: string, rec: { container_name: string }) => rec.container_name || null, listEnabled: async () => [{ id: "src", workspaceId: "ws", mappedProjectIds: ["shipping"], accessKeySecret: "secret", accessKeyId: "key" }, { id: "other-workspace", workspaceId: "other" }] } as unknown as PrismaSlsDetectionStore;
  const adapter = { search: async (source: { id: string }) => { assert.equal(source.id, "src"); order.push("logs"); return { status: "passed", records: [{ traceId: "shared", __time__: 1796169600, level: 50, namespace: "production", pod_name: "shipping", container_name: "shipping", msg: "DELIVERY_FAILED" }, { traceId: "different", upstream: "unrelated" }] }; } } as unknown as AliyunSlsAdapter;
  const answer = await prepareInvestigation(base, sources, "/missing", adapter, async (repo) => {
    order.push(repo.id);
    assert.equal(repo.branch, "selected");
    return { version: { projectId: repo.id, projectPath: repo.projectPath, branch: repo.branch!, commitSha: "1".repeat(40), readAt: new Date().toISOString(), status: "READ" }, close: async () => {}, search: async (terms) => terms.length ? ["handler.ts:12"] : [],
      references: async (aliases) => repo.id === "entry" && aliases.get("processor") === "processor" ? [{ projectId: "processor", location: "docs/dependencies.md:23" }] : [] };
  });
  assert.deepEqual(order, ["entry", "logs", "processor", "shipping"]);
  assert.match(answer.repositoryVersions![1]!.reason!, /docs\/dependencies.md:23/);
  assert.match(answer.repositoryVersions![2]!.reason!, /trace:shared.*src/);
  assert.ok(answer.repositoryVersions![2]!.diagnosticMatches?.length);
  assert.doesNotMatch(JSON.stringify(answer.relatedLogs), /different|other-workspace/);
});

test("no supporting evidence reads only the reporting repo; inactive origin never falls back to unrelated code", async () => {
  for (const id of ["entry", "removed"]) {
    const visited: string[] = [];
    const answer = await prepareInvestigation({ ...base, originProjectId: id }, empty, "/missing", undefined, async (repo) => { visited.push(repo.id); throw new Error("private remote url"); });
    assert.deepEqual(visited, id === "entry" ? ["entry"] : []);
    assert.match(JSON.stringify(answer.relatedLogs), /未发现指向其他已保存仓库/);
    assert.doesNotMatch(JSON.stringify(answer), /private remote url/);
  }
});

test("repository references reject colliding short names and substring matches", () => {
  const aliases = repositoryAliases([{ id: "a", projectPath: "one/payments" }, { id: "b", projectPath: "two/payments" }, repo("shipping")]);
  assert.deepEqual([...referencedProjects("payments shipping-test another-shipping", aliases)], []);
  assert.deepEqual([...referencedProjects("https://git.test/one/payments.git and http://shipping/charge", aliases)], ["a", "shipping"]);
});

test("a diagnostic discovered in the reporting logstore is checked against the original snapshot without a second fetch", async () => {
  let opened = 0;
  let closed = false;
  const sources = { cachedOrigin: async (_ws: string, _source: string, rec: { container_name: string }) => rec.container_name || null, listEnabled: async () => [{ id: "entry-source", workspaceId: "ws", mappedProjectIds: ["entry"], accessKeyId: "id", accessKeySecret: "key" }] } as unknown as PrismaSlsDetectionStore;
  const adapter = { search: async () => ({ status: "passed", records: [{ traceId: "shared", __time__: 1796169600, level: 50, namespace: "production", pod_name: "entry", container_name: "entry", msg: "Rejected settlement" }] }) } as unknown as AliyunSlsAdapter;
  const prepared = await prepareInvestigation(base, sources, "/missing", adapter, async (repo) => {
    opened++;
    return { version: { projectId: repo.id, projectPath: repo.projectPath, branch: "selected", commitSha: "1".repeat(40), readAt: new Date().toISOString(), status: "READ" }, close: async () => { closed = true; }, search: async (terms) => {
      assert.equal(closed, false);
      return terms.includes("Rejected settlement") ? ["src/charge.ts:11"] : [];
    } };
  });
  assert.deepEqual((prepared.relatedLogs[0] as { logCollection: unknown }).logCollection, { queries: 1, sourcesQueried: 1, rowsReturned: 1, rowsCorrelated: 1 });
  assert.equal(opened, 1);
  assert.equal(closed, true);
  assert.deepEqual(prepared.repositoryVersions?.[0]?.diagnosticMatches?.[0]?.locations, ["src/charge.ts:11"]);
});

const at = 1796169600;
function enabledSource(id: string, project: string) {
  return { id, workspaceId: "ws", projectId: null, mappedProjectIds: [project], accessKeyId: "key", accessKeySecret: "secret" };
}
function fixedSnapshot(project: { id: string; projectPath: string }) {
  return { version: { projectId: project.id, projectPath: project.projectPath, branch: "selected", commitSha: "1".repeat(40), readAt: new Date().toISOString(), status: "READ" as const },
    search: async () => [] as string[], close: async () => {} };
}

test("same local request ID and service name cannot cross reporting repos, but same-repo streams and distributed traces correlate", async () => {
  const candidates = [enabledSource("entry-2", "entry"), enabledSource("shipping-source", "shipping")];
  const sources = { cachedOrigin: async (_ws: string, _source: string, rec: { container_name: string }) => rec.container_name || null, listEnabled: async () => candidates } as unknown as PrismaSlsDetectionStore;
  for (const distributed of [false, true]) {
    const correlation = distributed ? { traceId: "shared" } : { requestId: "common" };
    const example = { eventId: "anchor", originProjectId: "entry", sourceId: "entry-source", ...correlation, timestamp: new Date(at * 1000).toISOString(), log: { service: "api", level: 50, msg: "Pool exhausted" } };
    const adapter = { search: async (src) => ({ status: "passed", records: [{ namespace: "production", pod_name: "workload", container_name: src.mappedProjectIds[0], ...correlation, __time__: at, level: 50, service: "api", msg: "Pool exhausted" }] }) } as unknown as AliyunSlsAdapter;
    const ans = await prepareInvestigation({ ...base, relatedLogs: [example] }, sources, "/missing", adapter, async (r) => fixedSnapshot(r));
    const context = ans.relatedLogs.filter((r) => r && typeof r === "object" && "sourceId" in r).map((r) => r.sourceId);
    assert.ok(context.includes("entry-2"));
    assert.equal(context.includes("shipping-source"), distributed);
    assert.equal(ans.repositoryVersions?.some((r) => r.projectId === "shipping"), distributed);
  }
});

test("raw SLS replay attributes each event by workload on a shared stream", async () => {
  const sources = { cachedOrigin: async (_ws: string, _source: string, rec: { container_name: string }) => rec.container_name || null, listEnabled: async () => [enabledSource("shipping-source", "shipping")] } as unknown as PrismaSlsDetectionStore;
  const adapter = { search: async () => ({ status: "passed", records: ["", "entry", "shipping", ""].map((container) => ({ namespace: "production", pod_name: "service", container_name: container, __time__: at, traceId: "shared", msg: "failure " + container })) }) } as unknown as AliyunSlsAdapter;
  const ans = await prepareInvestigation(base, sources, "/missing", adapter, async (r) => fixedSnapshot(r));
  assert.deepEqual(ans.relatedLogs.filter((r) => r?.sourceId === "shipping-source").map((r) => r.originProjectId), [null, "entry", "shipping", null]);
});

test("explicit and dynamically discovered upstream repositories get SLS slots ahead of unrelated sources", async () => {
  const extras = Array.from({ length: 18 }, (_, n) => enabledSource("other-" + n, "other-" + n));
  const all = [enabledSource("entry-source", "entry"), ...extras, ...["processor", "shipping", "billing"].map((id) => enabledSource(id, id))];
  const preferences: string[][] = [];
  const sources = { cachedOrigin: async (_ws: string, _source: string, rec: { container_name: string }) => rec.container_name || null, listEnabled: async (_id, scope, preferred: string[]) => {
    preferences.push([...preferred]);
    return all.filter((s) => !scope.excludeSourceIds.includes(s.id)).sort((a,b) => Number(preferred.includes(b.mappedProjectIds[0])) - Number(preferred.includes(a.mappedProjectIds[0]))).slice(0,11);
  } } as unknown as PrismaSlsDetectionStore;
  const queried: string[] = [];
  const adapter = { search: async (s) => { queried.push(s.id); return { status: "passed", records: s.id === "processor" ? [{ traceId: "shared", __time__: at, peer: {service: "shipping"} }] : [] }; } } as unknown as AliyunSlsAdapter;
  const ans = await prepareInvestigation({ ...base, errorEvidence: { upstream: "processor", msg: "request failed" }, repositories: [...base.repositories!,repo("billing")] }, sources, "/missing", adapter, async (r) => ({ ...fixedSnapshot(r),
    references: async () => r.id === "shipping" ? [{ projectId: "billing", location: "config/routes.yml:7" }] : [] }));
  assert.ok(preferences[0]?.includes("processor"));
  assert.ok(queried.indexOf("processor") < 2 && queried.indexOf("shipping") < 3);
  assert.ok(queried.includes("billing"));
  assert.equal(queried.length, all.length);
  assert.equal(new Set(queried).size, all.length);
  assert.equal(ans.evidenceIncomplete, false);
  assert.deepEqual(ans.repositoryVersions?.map((r) => r.projectId), ["entry", "processor", "shipping", "billing"]);
});

test("all known leads omitted by count or time budgets retain FAILED provenance without extra fetches", async () => {
  const projects = Array.from({ length: 35 }, (_, n) => repo("service-" + n));
  for (const timeout of [false, true]) {
    let now = Date.now();
    const realNow = Date.now;
    const visited: string[] = [];
    try {
      Date.now = () => now;
      const outcome = await prepareInvestigation({ ...base, repositories: [repo("entry"), ...projects] }, empty, "/missing", undefined, async (r) => {
        visited.push(r.id);
        return { ...fixedSnapshot(r), references: async () => {
          if (r.id !== "entry") return [];
          if (timeout) now += 80_000;
          return projects.map((p) => ({ projectId: p.id, location: "README.md:1" }));
        } };
      });
      assert.equal(visited.length, timeout ? 1 : 30);
      assert.equal(outcome.repositoryVersions?.length, 36);
      const omitted = outcome.repositoryVersions!.filter((r) => r.status === "FAILED");
      assert.ok(omitted.every((r) => r.errorCode === "REPOSITORY_BUDGET_EXCEEDED" && r.commitSha === null && r.reason?.includes("README.md")));
      assert.equal(omitted.length, timeout ? 35 : 6);
      assert.equal(outcome.evidenceIncomplete, true);
    } finally { Date.now = realNow; }
  }
});

test("partial or failed reference scans preserve direct diagnostic checks on the original SHA", async () => {
  for (const overflow of [false, true]) {
    const logs = [{ ...base.relatedLogs[0], log: { level: 50, msg: "Settlement rejected" } }];
    const ans = await prepareInvestigation({ ...base, relatedLogs: logs }, empty, "/missing", undefined, async (r) => ({
      ...fixedSnapshot(r), search: async (terms) => terms.includes("Settlement rejected") ? ["src/settle.ts:14"] : [],
      references: async (_aliases, partial) => { if (!overflow) throw new Error("private source text"); partial?.(); return []; },
    }));
    const version = ans.repositoryVersions![0]!;
    assert.equal(version.status, "READ");
    assert.ok(version.errorCode);
    assert.deepEqual(version.diagnosticMatches, [{ evidenceId: "anchor", locations: ["src/settle.ts:14"] }]);
    assert.doesNotMatch(JSON.stringify(ans), /private source text/);
  }
});

test("invalid trace IDs use the reporting service's validated local request ID across anchor, stored events, replay and packed evidence", async () => {
  const zero = "0".repeat(32);
  const entry = { namespace: "production", pod_name: "entry", container_name: "entry", traceId: zero, requestId: "unique-A", service: "web", msg: "caller failure" };
  const stored = { ...base.relatedLogs[0], traceId: null, requestId: "unique-A", correlationKey: "request:web:unique-A", log: entry };
  const unrelated = { ...stored, originProjectId: "shipping", sourceId: "foreign", eventId: "foreign-event", requestId: "other-B", log: { ...entry, requestId: "other-B", upstream: "processor" } };
  const queries: string[] = [];
  const sources = { cachedOrigin: async (_ws: string, _source: string, rec: { container_name: string }) => rec.container_name || null, listEnabled: async () => [enabledSource("entry-source", "entry"), enabledSource("foreign", "shipping")] } as unknown as PrismaSlsDetectionStore;
  const adapter = { search: async (src, query) => {
    queries.push(src.id + query);
    return { status: "passed", records: [entry, { ...entry, requestId: "other-B", upstream: "processor" }, { ...entry, service: "unrelated-cron", upstream: "processor" }].map((record) => ({ ...record, __time__: at })) };
  } } as unknown as AliyunSlsAdapter;
  const result = await prepareInvestigation({ ...base, errorEvidence: entry, relatedLogs: [stored, unrelated] }, sources, "/missing", adapter, async (r) => fixedSnapshot(r));
  assert.deepEqual(queries, ['entry-source"unique-A"']);
  assert.deepEqual(result.repositoryVersions?.map((v) => v.projectId), ["entry"]);
  const packed = packInvestigationEvidence(result.relatedLogs);
  assert.ok(packed.records.every((r) => r.requestKey === "request:web:unique-A" && r.traceId === null));
  assert.doesNotMatch(JSON.stringify(packed.records), new RegExp(zero + "|other-B|foreign-event"));
  for (const traceId of ["-", "...", "null", "undefined", "N/A", "00000000-0000-0000-0000-000000000000"]) {
    assert.equal(requestKey({ log: { ...entry, traceId } }), "request:web:unique-A");
  }
  assert.equal(requestKey({ log: entry }), "request:web:unique-A");
  assert.equal(requestKey({ eventId: "raw", log: { trace_id: zero, request_id: "000" } }), "raw");
});

test("a diagnostic in a ninth reporting repository stream gets checked on the original SHA ahead of unrelated logstores", async () => {
  const order: string[] = [];
  const sources = { cachedOrigin: async (_ws: string, _source: string, rec: { container_name: string }) => rec.container_name || null, listEnabled: async () => [enabledSource("entry-source", "entry"), ...Array.from({ length: 7 }, (_, i) => enabledSource("noise-" + i, "unrelated")), enabledSource("ninth", "entry")] } as unknown as PrismaSlsDetectionStore;
  const adapter = { search: async (s) => {
    order.push(s.id);
    return { status: "passed", records: s.id === "ninth" ? [{ __time__: at, traceId: "shared", level: 50, namespace: "production", pod_name: "entry", container_name: "entry", msg: "Settlement shortfall" }] : [] };
  } } as unknown as AliyunSlsAdapter;
  const ans = await prepareInvestigation(base, sources, "/missing", adapter, async (r) => ({ ...fixedSnapshot(r), search: async (terms) => terms.includes("Settlement shortfall") ? ["settle.ts:2"] : [] }));
  assert.deepEqual(order.slice(0, 2), ["entry-source", "ninth"]);
  assert.equal(order.length, 9);
  assert.deepEqual(ans.repositoryVersions?.[0]?.diagnosticMatches?.[0]?.locations, ["settle.ts:2"]);
  assert.equal(ans.evidenceIncomplete, false);
});

test("diagnostics arriving after the immutable snapshot closes mark both the result and repository coverage as partial", async () => {
  let closed = false;
  const sources = { cachedOrigin: async (_ws: string, _source: string, rec: { container_name: string }) => rec.container_name || null, listEnabled: async () => closed ? [enabledSource("late", "entry")] : [enabledSource("entry-source", "entry")] } as unknown as PrismaSlsDetectionStore;
  const adapter = { search: async (s) => ({ status: "passed", records: s.id === "late" ? [{ __time__: at, traceId: "shared", level: 50, namespace: "production", pod_name: "entry", container_name: "entry", msg: "Delayed exception" }] : [] }) } as unknown as AliyunSlsAdapter;
  const ans = await prepareInvestigation(base, sources, "/missing", adapter, async (r) => ({ ...fixedSnapshot(r), close: async () => { closed = true; } }));
  assert.equal(ans.evidenceIncomplete, true);
  assert.equal(ans.repositoryVersions?.[0]?.errorCode, "REPOSITORY_LATE_DIAGNOSTIC");
  assert.match(JSON.stringify(ans.relatedLogs), /未核对其代码位置/);
});

test("a symbolic provider subcode locates a diagnostic even when a numeric transport or business code is too broad", async () => {
  const log = { providerCode: "40004", providerSubCode: "CATALOG.ITEM_ARCHIVED", httpStatus: 200, operation: "catalog.lookup", service: "catalog" };
  const entry = { eventId: "stored", originProjectId: "entry", sourceId: "entry-source", traceId: "shared", log };
  const answer = await prepareInvestigation({ ...base, relatedLogs: [entry], errorEvidence: log }, empty, "/missing", undefined, async project => ({
    ...fixedSnapshot(project),
    search: async terms => {
      assert.ok(!terms.includes("40004"));
      return terms[0] === "CATALOG.ITEM_ARCHIVED" ? ["catalog/lookup.py:32"] : [];
    },
  }));
  assert.deepEqual(answer.repositoryVersions?.[0]?.diagnosticMatches, [{ evidenceId: "stored", locations: ["catalog/lookup.py:32"], externalResult: true }]);
});

test("module revisions require the exact saved project and host and do not override replacements", () => {
  const aliases = new Map([["g/cache", "project"], ["cache", "project"]]);
  const version = "v1.2.4-0.20261201103000-abcdef123456";
  const pins = (manifest: string) => [...goModulePins(manifest, "git.test", aliases)];
  assert.equal(pins(`require (\n git.test/g/cache.git ${version} // indirect\n)`)[0]?.[1].revision, "abcdef123456");
  for (const path of ["other.test/g/cache", "git.test/else/cache", "git.test/cache"]) assert.deepEqual(pins(`require ${path} ${version}`), []);
  assert.deepEqual(pins(`require git.test/g/cache ${version}\nreplace git.test/g/cache => ../cache`), []);
  assert.deepEqual(pins("require git.test/g/cache v1.2.3"), []);
});

test("follow a trace past the first page; skip unavailable pages and report a partial search at the query limit", async () => {
  const all = Array.from({ length: 75 }, (_, i) => enabledSource("warehouse-" + i, "warehouse"));
  const sources = { listEnabled: async (_id, scope) => {
    scope.onEligibleCount?.(all.length);
    const page = all.filter(s => !scope.excludeSourceIds.includes(s.id)).slice(0, 11);
    return page.filter(s => {
      if (all.indexOf(s) >= 11) return true;
      scope.onUnavailable(s.id); return false;
    });
  } } as unknown as PrismaSlsDetectionStore;
  const queried = new Set<string>();
  const adapter = { search: async (source) => {
    assert.ok(!queried.has(source.id)); queried.add(source.id);
    return { status: "no_data", records: [] };
  } } as unknown as AliyunSlsAdapter;
  const report = await prepareInvestigation(base, sources, "/missing", adapter, async repo => fixedSnapshot(repo));
  assert.ok(queried.has("warehouse-70"));
  assert.equal(queried.size, 60);
  const stats = report.relatedLogs[0] as { logCollection: { eligibleSources: number }; contextDiagnostics: string[] };
  assert.equal(stats.logCollection.eligibleSources, 75);
  assert.ok(stats.contextDiagnostics.some(s => s.includes("60 queries")));
  assert.equal(report.evidenceIncomplete, true);
});

test("billing investigations follow the embedded run, scheduler context, newly discovered trace and literal error code", async () => {
  const source = enabledSource("entry-source", "entry");
  const logged = (msg: string, extra = {}) => ({ __time__: at, namespace: "prod", pod_name: "entry", container_name: "entry", service: "billing", msg, ...extra });
  const msg = "event=alipay_automatic_delivery run_id=run-2630 merchant_id=101 bill_date=2026-12-04 phase=retry check_status=FAIL error_code=PAYMENT_EMPTY";
  const anchor = logged(msg);
  const event = { eventId: "anchor", sourceId: source.id, originProjectId: "entry", timestamp: new Date(at * 1000).toISOString(), log: anchor };
  const sources = { listEnabled: async () => [source], cachedOrigin: async () => null } as unknown as PrismaSlsDetectionStore;
  const queries: string[] = [];
  const adapter = { search: async (_source: unknown, query: string) => {
    queries.push(query);
    const records = query === '"run-2630"' ? [logged(msg, { traceId: "found" }), logged(msg.replace("101", "202"), { note: "wrong merchant" })] :
      query === '"found"' ? [logged("upstream outcome", { traceId: "found" })] :
      [logged("event=alipay_schedule status=failed phase=retry bill_date=2026-12-04 error_code=AUTOMATIC_DELIVERY_INCOMPLETE")];
    return { status: "passed", records };
  } } as unknown as AliyunSlsAdapter;
  const prepared = await prepareInvestigation({ ...base, errorEvidence: anchor, relatedLogs: [event] }, sources, "/missing", adapter, async repo => ({
    ...fixedSnapshot(repo), search: async terms => terms.includes("PAYMENT_EMPTY") ? ["internal/check.go:91"] : [],
  }));
  assert.deepEqual(queries, ['"run-2630"', '"2026-12-04"', '"found"']);
  assert.match(JSON.stringify(prepared.relatedLogs), /upstream outcome/);
  assert.match(JSON.stringify(prepared.relatedLogs), /AUTOMATIC_DELIVERY_INCOMPLETE/);
  assert.doesNotMatch(JSON.stringify(prepared.relatedLogs), /wrong merchant/);
  assert.match(JSON.stringify(prepared.repositoryVersions), /internal\/check.go:91/);
});
