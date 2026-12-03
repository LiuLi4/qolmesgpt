import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { promisify } from "node:util";
import { classifySlsError } from "../integrations/sls/classifier.js";
import { AliyunSlsAdapter } from "../integrations/sls/adapter.js";
import { packInvestigationEvidence, prioritizeEvidence, requestKey, evidenceCorrelation, evidenceFields, evidenceIdOf, completionLog } from "./evidence.js";
import { repositoryAliases, referencedProjects } from "./repository-leads.js";
import { correlationIdentity, logFields } from "../detection/aggregation.js";
import { evidence, originAt, type EnabledSlsSource, type PrismaSlsDetectionStore } from "../detection/prisma.js";
import type { RepositorySnapshot, RepositoryVersion } from "./repositories.js";
import type { InvestigationJob } from "./prisma.js";

const exec = promisify(execFile);
function object(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }

type Repo = NonNullable<InvestigationJob["repositories"]>[number];
type OpenSnapshot = (repo: Repo, deadline?: number) => Promise<RepositorySnapshot>;

/** A shared per-job budget lets newly discovered dependencies take precedence over unrelated sources. */
function logCollector(job: InvestigationJob, sources: PrismaSlsDetectionStore, adapter: AliyunSlsAdapter, relatedLogs: unknown[], diagnostics: string[], deadline = Infinity, initialLogs: readonly unknown[] = job.relatedLogs) {
  const requestIds = new Set<string>();
  const requests = prioritizeEvidence(initialLogs).filter((entry) => {
    const key = evidenceCorrelation(entry).correlationKey;
    if (!key || requestIds.has(key)) return false;
    requestIds.add(key); return true;
  }).slice(0, 6).map(object);
  const localOwners = new Set(requests.map((e) => e.originProjectId).filter((id): id is string => typeof id === "string"));
  const localOnly = localOwners.size > 0 && requests.every((e) => e.originProjectId && !evidenceCorrelation(e).traceId);
  const visited = new Set<string>();
  let remainingMs = 20_000;
  let incomplete = false;
  function gap(message: string) {
    incomplete = true;
    if (!diagnostics.includes(message)) diagnostics.push(message);
  }
  async function collect(preferred: ReadonlyMap<string, string>, mode: "initial" | "targeted" | "final", discover?: (records: unknown[]) => void) {
    if (!requests.length) return;
    const start = Date.now();
    const end = Math.min(deadline, start + remainingMs);
    const fetchCandidates = async () => {
      const eligible = await sources.listEnabled(undefined, { ...job, excludeSourceIds: [...visited] }, [...(localOnly ? localOwners : []), ...preferred.keys()]);
      return eligible.filter((source) => !visited.has(source.id) && (!localOnly || Boolean(source.boundProjectId && localOwners.has(source.boundProjectId))) && (job.workspaceId ? source.workspaceId === job.workspaceId : source.projectId === job.projectId && !source.workspaceId));
    };
    function priority(source: EnabledSlsSource) {
      if (source.id === job.triggerSourceId) return 0;
      if (source.boundProjectId && preferred.has(source.boundProjectId)) return 1;
      if (job.originProjectId && source.boundProjectId === job.originProjectId) return 2;
      return 3;
    }
    try {
      let candidates = await fetchCandidates();
      while (candidates.length) {
        if (visited.size >= 10) { gap("Log source budget reached (10 sources)"); break; }
        if (Date.now() >= end) { gap("Log context collection time budget reached"); break; }
        candidates.sort((a, b) => priority(a) - priority(b));
        const source = candidates.shift()!;
        if (priority(source) === 3 && (mode === "targeted" || (mode === "initial" && visited.size >= 8))) break;
        visited.add(source.id);
        const matched: unknown[] = [];
        for (const event of requests) {
          if (Date.now() >= end) { gap("Log context collection time budget reached"); break; }
          const fields = evidenceFields(event);
          const { traceId: trace, requestId } = evidenceCorrelation(event);
          const id = trace ?? requestId;
          const time = new Date(String(event.timestamp)).getTime();
          if (!id || !Number.isFinite(time)) continue;
          if (!trace && event.originProjectId && source.boundProjectId !== event.originProjectId) continue;
          const result = await adapter.search(source, `"${id}"`, { from: new Date(time - 5 * 60_000), to: new Date(time + 5 * 60_000) }, 100, Math.max(1, end - Date.now()));
          if (result.status === "failed") incomplete = true;
          diagnostics.push(`${source.id}: ${result.status}${result.errorCode ? ` (${result.errorCode})` : ""}; trace/request=${id}; ±5min; limit=100`);
          for (const record of result.records) {
            const log = logFields(record);
            const live = correlationIdentity(log);
            if ((trace ? live.traceId : live.requestId) !== id) continue;
            const sourceTime = record.__time__ == null || record.__time__ === "" ? NaN : new Date(Number(record.__time__) * 1000).getTime();
            const originProjectId = originAt(source, sourceTime);
            if (!trace && (event.originProjectId ?? null) !== originProjectId) continue;
            if (!trace && ((log.service ?? "") !== (fields.service ?? "") || (!fields.service && source.id !== event.sourceId))) continue;
            matched.push({ sourceId: source.id, originProjectId, traceId: live.traceId, requestId: live.requestId,
              timestamp: new Date(Number.isFinite(sourceTime) ? sourceTime : time).toISOString(), log: evidence(record, [source.accessKeyId, source.accessKeySecret, source.securityToken ?? ""]) });
          }
        }
        relatedLogs.push(...matched);
        const previous = preferred.size;
        discover?.(matched);
        if (preferred.size > previous && visited.size < 10) candidates = await fetchCandidates();
      }
    } finally { remainingMs = Math.max(0, remainingMs - (Date.now() - start)); }
  }
  return { collect, sampledRequests: requests.length, get incomplete() { return incomplete; } };
}

function searchTerms(anchor: unknown, relatedLogs: readonly unknown[]) {
  const fields = logFields(object(anchor));
  const terms = new Set<string>();
  // Prefer stack file locations and exception/service/component names over generic request completion text.
  const text = JSON.stringify(packInvestigationEvidence(relatedLogs).records);
  for (const entry of prioritizeEvidence(relatedLogs).filter((value) => !completionLog(value)).slice(0, 30)) {
    const f = evidenceFields(entry);
    for (const value of [f.errorCode, object(f.err).code, object(f.error).code, f.route, f.routeTemplate]) if (typeof value === "string" && /^[A-Za-z0-9_./:-]{3,100}$/.test(value)) terms.add(value);
    const message = String(f.msg ?? f.message ?? "");
    if (message.length >= 4 && message.length <= 100 && !/[\r\n]/.test(message)) terms.add(message);
  }
  for (const match of text.matchAll(/[A-Za-z0-9_./-]+\.(?:ts|js|py|go|java)(?=[:"\\])/g)) terms.add(match[0].split("/").at(-1)!);
  for (const match of text.matchAll(/\b(?:[A-Z][A-Za-z]+(?:Error|Exception)|E[A-Z_]{4,30})\b/g)) terms.add(match[0]);
  for (const value of [fields.component, fields.service, object(fields.err).type, object(fields.error).name]) if (typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.-]{3,79}$/.test(value)) terms.add(value);
  return [...terms];
}

function errorClassification(error: unknown): string {
  const allowed = ["REPOSITORY_CONFIGURATION_MISSING", "REPOSITORY_ACCESS_UNAVAILABLE", "REPOSITORY_IDENTITY_CHANGED", "REPOSITORY_API_TIMEOUT", "REPOSITORY_SNAPSHOT_TIMEOUT", "REPOSITORY_FETCH_FAILED", "REPOSITORY_SEARCH_FAILED", "REPOSITORY_BUDGET_EXCEEDED", "INVALID_INVESTIGATION_BRANCH", "INVALID_REPOSITORY_ORIGIN", "INVALID_REPOSITORY_COMMIT"];
  return error instanceof Error && allowed.includes(error.message) ? error.message : "REPOSITORY_READ_FAILED";
}

/** Read-only, bounded evidence collection. Never executes text from logs or model output. */
export async function prepareInvestigation(job: InvestigationJob, sources: PrismaSlsDetectionStore, root: string, adapter = new AliyunSlsAdapter(), openSnapshot?: OpenSnapshot): Promise<InvestigationJob & { codeEvidence: string[]; repositoryVersions?: RepositoryVersion[]; evidenceIncomplete?: boolean }> {
  const started = Date.now();
  const relatedLogs: unknown[] = [...job.relatedLogs];
  const diagnostics: string[] = [];
  if (job.workspaceId && job.originProjectId) {
    return prepareBoundInvestigation(job, job.originProjectId, sources, adapter, relatedLogs, diagnostics, openSnapshot);
  }
  const collector = logCollector(job, sources, adapter, relatedLogs, diagnostics);
  await collector.collect(new Map(), "final");
  const sampledRequests = collector.sampledRequests;
  const terms = new Set(searchTerms(job.errorEvidence, relatedLogs));
  const codeEvidence: string[] = [];
  const repositoryVersions: RepositoryVersion[] = [];
  const rootPath = await realpath(root).catch(() => null);
  if (!rootPath) diagnostics.push("Workspace checkout root unavailable; code locations not collected");
  for (const repo of (job.repositories ?? [{ id: job.projectId ?? "", projectPath: job.projectPath, workspacePath: job.workspacePath }]).slice(0, 30)) {
    if (openSnapshot && job.workspaceId) {
      let snapshot: RepositorySnapshot | undefined;
      try {
        if (Date.now() - started > 70_000) throw new Error("REPOSITORY_BUDGET_EXCEEDED");
        snapshot = await openSnapshot(repo);
        const locations = await snapshot.search([...terms]);
        repositoryVersions.push(snapshot.version);
        codeEvidence.push(`Repository ${repo.id} (${repo.projectPath}); selected branch ${snapshot.version.branch}; actual commit ${snapshot.version.commitSha}; matching source locations (source text withheld): ${JSON.stringify(locations)}`);
      } catch (error) {
        // Only fixed internal classifications may reach prompts/UI; provider messages can contain secrets.
        const errorCode = errorClassification(error);
        repositoryVersions.push({ projectId: repo.id, projectPath: repo.projectPath, branch: repo.branch ?? "", commitSha: null, readAt: new Date().toISOString(), status: "FAILED", errorCode });
        diagnostics.push(`${repo.projectPath}: ${errorCode}; selected branch could not be read; no cache/default fallback; evidence incomplete`);
      } finally { await snapshot?.close(); }
      continue;
    }
    if (!repo.workspacePath || !rootPath) continue;
    if (Date.now() - started > 35_000) { diagnostics.push("Code context collection time budget reached"); break; }
    try {
      const path = await realpath(resolve(rootPath, repo.workspacePath));
      if (!path.startsWith(rootPath + sep)) throw new Error("OUTSIDE_WORKSPACE");
      if (!terms.size) { diagnostics.push(`${repo.projectPath}: no specific code search terms; code attribution unavailable`); continue; }
      const args = ["grep", "-n", "-I", "-F", ...[...terms].slice(0, 6).flatMap((term) => ["-e", term]), "--", "*.ts", "*.tsx", "*.js", "*.py", "*.go", "*.java", ":(exclude)*test*", ":(exclude)*lock*", ":(exclude)*config*", ":(exclude)*secret*"];
      let output = "";
      try { output = (await exec("git", args, { cwd: path, timeout: 5_000, maxBuffer: 256_000 })).stdout; }
      catch (error) { const failure = error as { code?: number; stdout?: string }; if (failure.code === 1) output = ""; else if (failure.stdout) output = failure.stdout; else throw error; }
      // Keep private source contents out of model prompts: provide locations only.
      const locations = output.split("\n").map((line) => /^([^:]+):(\d+):/.exec(line)).filter((match) => match !== null).slice(0, 60).map((match) => `${match[1]}:${match[2]}`);
      codeEvidence.push(`Repository ${repo.id} (${repo.projectPath}); matching source locations (source text withheld): ${JSON.stringify([...new Set(locations)])}`);
      if (codeEvidence.join("").length > 35_000) break;
    } catch { diagnostics.push(`${repo.projectPath}: code checkout unavailable or search failed`); }
  }
  if (openSnapshot && job.workspaceId) for (const repo of (job.repositories ?? []).slice(30)) repositoryVersions.push({ projectId: repo.id, projectPath: repo.projectPath, branch: repo.branch ?? "", commitSha: null, readAt: new Date().toISOString(), status: "FAILED", errorCode: "REPOSITORY_BUDGET_EXCEEDED" });
  // Both loops are bounded: at most 6 requests * 10 sources * 100 records plus 200 stored events.
  // Leave the final budget decision to the shared packer so no intermediate slice silently drops evidence.
  relatedLogs.unshift({ contextDiagnostics: diagnostics, sampledRequests, note: "Context is bounded; empty results do not prove absence of errors." });
  return { ...job, relatedLogs: relatedLogs as InvestigationJob["relatedLogs"], codeEvidence, ...(openSnapshot && job.workspaceId ? { repositoryVersions } : {}) };
}

async function prepareBoundInvestigation(job: InvestigationJob, originId: string, sources: PrismaSlsDetectionStore, adapter: AliyunSlsAdapter, logs: unknown[], diagnostics: string[], openSnapshot?: OpenSnapshot) {
  const deadline = Date.now() + 70_000;
  const repos = new Map((job.repositories ?? []).map((repo) => [repo.id, repo]));
  const origin = repos.get(originId);
  const versions: RepositoryVersion[] = [];
  const codeEvidence: string[] = [];
  const leads = new Map<string, string>();
  const visited = new Set<string>();
  const aliases = repositoryAliases(job.repositories ?? []);
  // Bound argv and work per search without ever matching an ambiguous short name.
  const searchAliases = new Map([...aliases].filter(([, id]) => id !== originId).slice(0, 200));
  if (aliases.size > 202) diagnostics.push("Repository reference search limited to 200 names");
  function addLead(id: string, reason: string) {
    if (id !== originId && repos.has(id) && !visited.has(id) && !leads.has(id)) leads.set(id, reason);
  }

  const anchor = { eventId: job.errorEventId, sourceId: job.triggerSourceId, originProjectId: originId, log: job.errorEvidence };
  const originTraces = new Set([anchor, ...job.relatedLogs.filter((entry) => object(entry).originProjectId === originId)].map((entry) => evidenceCorrelation(entry).traceId).filter(Boolean));
  function linkedToOrigin(entry: unknown) {
    const trace = evidenceCorrelation(entry).traceId;
    return object(entry).originProjectId === originId || Boolean(trace && originTraces.has(trace));
  }
  function discover(entries: readonly unknown[]) {
    for (const entry of entries) {
      const record = object(entry);
      const request = requestKey(entry);
      if (!linkedToOrigin(entry)) continue;
      const reason = `关联日志 ${evidenceIdOf(entry)} · ${request} · 源 ${record.sourceId ?? "未知"}`;
      if (typeof record.originProjectId === "string") addLead(record.originProjectId, reason);
      const fields = evidenceFields(entry);
      if (fields.peer && typeof fields.peer === "object") fields["peer.service"] ??= object(fields.peer).service;
      for (const field of ["upstream", "downstream", "peer.service", "targetService", "repo", "repository", "projectPath", "upstreamService", "downstreamService"]) {
        if (typeof fields[field] !== "string") continue;
        for (const id of referencedProjects(fields[field], aliases)) addLead(id, reason + " · " + field);
      }
    }
  }
  // Keep stored history intact. Cross-repository records enter this investigation only through a valid shared trace.
  const linked = logs.filter(linkedToOrigin);
  if (linked.length < logs.length) diagnostics.push(`排除 ${logs.length - linked.length} 条与报错仓缺少有效 trace 关联的跨仓日志。`);
  logs = [...linked];
  discover([anchor, ...logs]);
  const collector = logCollector(job, sources, adapter, logs, diagnostics, deadline, linked);
  const diagnosticsChecked = new Map<string, number>();
  let ranInitial = false;
  let evidenceIncomplete = searchAliases.size < [...aliases].filter(([, id]) => id !== originId).length;
  async function inspect(repo: Repo, reason: string) {
    visited.add(repo.id);
    let snapshot: RepositorySnapshot | undefined;
    try {
      if (!openSnapshot) throw new Error("REPOSITORY_CONFIGURATION_MISSING");
      if (Date.now() >= deadline) throw new Error("REPOSITORY_BUDGET_EXCEEDED");
      snapshot = await openSnapshot(repo, deadline);
      const own = logs.filter((log) => object(log).originProjectId === repo.id);
      const terms = searchTerms(repo.id === originId ? job.errorEvidence : {}, own.length ? own : logs);
      const version: RepositoryVersion = { ...snapshot.version, reason, diagnosticMatches: [] };
      versions.push(version);
      try {
        const locations = await snapshot.search(terms);
        codeEvidence.push(`Repository ${repo.projectPath} @ ${version.commitSha}; ${reason}; matching locations: ${JSON.stringify(locations)}`);
      } catch (error) {
        version.errorCode = errorClassification(error);
        diagnostics.push(`${repo.projectPath}: ${version.errorCode}; code location search incomplete`);
      }
      const previousLeads = leads.size;
      if (snapshot.references) {
        const candidates = new Map([...searchAliases].filter(([, id]) => !visited.has(id)));
        try {
          const references = await snapshot.references(candidates, () => { version.errorCode = "REPOSITORY_REFERENCE_LIMIT"; });
          for (const ref of references) addLead(ref.projectId, `仓内引用 ${repo.projectPath}@${version.commitSha} ${ref.location}`);
        } catch (error) {
          version.errorCode = errorClassification(error);
          diagnostics.push(`${repo.projectPath}: ${version.errorCode}; repository reference search incomplete`);
        }
      }
      // The immutable reporting snapshot stays open while logs are correlated, so a newly discovered
      // diagnostic can be checked against the same commit that was inspected on the first hop.
      if (repo.id === originId) {
        ranInitial = true;
        await collector.collect(leads, "initial", discover);
      } else if (leads.size > previousLeads) await collector.collect(leads, "targeted", discover);
      const diagnosticLogs = logs.filter((entry) => object(entry).originProjectId === repo.id && !completionLog(entry) && classifySlsError(evidenceFields(entry)).isError);
      const selected = packInvestigationEvidence(diagnosticLogs, 16_000, 3);
      if (selected.coverage.omittedLogs > 0) {
        evidenceIncomplete = true;
        diagnostics.push(`${repo.projectPath}: 诊断日志超过单仓代码核对上限，${selected.coverage.omittedLogs} 条未核对。`);
      }
      diagnosticsChecked.set(repo.id, logs.length);
      for (const record of selected.records) {
        const fields = evidenceFields(record);
        const markers = [fields.errorCode, object(fields.err).code, object(fields.error).code, object(fields.err).message, object(fields.error).message, fields.msg, fields.message]
          .filter((v): v is string => typeof v === "string" && v.trim().length >= 4 && v.length <= 100 && !/[\r\n]/.test(v) && !/^(?:request (?:failed|completed|finished|ended)|internal server error|bad gateway|service unavailable|gateway timeout|unknown error|error)$/i.test(v.trim()));
        if (!markers.length) continue;
        const matches = (await snapshot.search(markers)).slice(0, 8);
        if (matches.length) version.diagnosticMatches!.push({ evidenceId: String(record.evidenceId), locations: matches });
      }
    } catch (error) {
      const errorCode = errorClassification(error);
      const partial = versions.find((version) => version.projectId === repo.id);
      if (partial) partial.errorCode = errorCode;
      else {
        versions.push({ projectId: repo.id, projectPath: repo.projectPath, branch: repo.branch ?? "", commitSha: snapshot?.version.commitSha ?? null, readAt: new Date().toISOString(), status: "FAILED", errorCode, reason });
      }
      diagnostics.push(`${repo.projectPath}: ${errorCode}; evidence incomplete`);
    } finally { await snapshot?.close(); }
  }

  if (origin) await inspect(origin, `首查报错仓，触发源 ${job.triggerSourceId ?? "未知"}`);
  else diagnostics.push("报错仓已不在当前 Workspace 的有效仓库中，无法读取其分支。");
  if (!ranInitial) await collector.collect(leads, "initial", discover);
  async function followLeads() {
    for (const [id, reason] of leads) {
      if (visited.size >= 30 || Date.now() >= deadline) break;
      if (!visited.has(id)) await inspect(repos.get(id)!, reason);
    }
  }
  await followLeads();
  await collector.collect(leads, "final", discover);
  await followLeads();
  for (const [id, reason] of leads) {
    if (visited.has(id)) continue;
    const repo = repos.get(id)!;
    versions.push({ projectId: id, projectPath: repo.projectPath, branch: repo.branch ?? "", commitSha: null, readAt: new Date().toISOString(), status: "FAILED", errorCode: "REPOSITORY_BUDGET_EXCEEDED", reason });
    evidenceIncomplete = true;
  }
  for (const version of versions) {
    const index = diagnosticsChecked.get(version.projectId);
    if (index === undefined) continue;
    const late = logs.slice(index).find((entry) => object(entry).originProjectId === version.projectId && !completionLog(entry) && classifySlsError(evidenceFields(entry)).isError);
    if (late) {
      evidenceIncomplete = true;
      version.errorCode ??= "REPOSITORY_LATE_DIAGNOSTIC";
      diagnostics.push(`${version.projectPath}: 代码快照读取后收到诊断日志 ${evidenceIdOf(late)}，未核对其代码位置。`);
    }
  }
  if (versions.some((v) => v.errorCode === "REPOSITORY_BUDGET_EXCEEDED")) diagnostics.push("关联仓调查达到仓库数量或时间上限，证据不完整。");
  if (!leads.size) diagnostics.push("未发现指向其他已保存仓库的调用或同请求证据。");
  logs.unshift({ contextDiagnostics: diagnostics, sampledRequests: collector.sampledRequests, note: "关联关系只说明调查路径，根因仍需代码与错误日志共同支持。" });
  return { ...job, relatedLogs: logs as InvestigationJob["relatedLogs"], repositoryVersions: versions, codeEvidence, evidenceIncomplete: evidenceIncomplete || collector.incomplete };
}
