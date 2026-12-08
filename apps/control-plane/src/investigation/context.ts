import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { promisify } from "node:util";
import { classifySlsError, createSlsClassifier } from "../integrations/sls/classifier.js";
import { AliyunSlsAdapter } from "../integrations/sls/adapter.js";
import { packInvestigationEvidence, prioritizeEvidence, requestKey, evidenceCorrelation, evidenceFields, evidenceIdOf, completionLog } from "./evidence.js";
import { repositoryAliases, referencedProjects, type goModulePins } from "./repository-leads.js";
import { billScopes, followBill } from "./billing-followup.js";
import { billAudit } from "./billing-audit.js";
import { businessSearches, matchSearch, type LogSearch } from "./business-search.js";
import { businessFields, correlationIdentity, logFields } from "../detection/aggregation.js";
import { evidence, type EnabledSlsSource, type PrismaSlsDetectionStore } from "../detection/prisma.js";
import { workloadIdentity } from "./workload-origin.js";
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
    const correlation = evidenceCorrelation(entry).correlationKey;
    const business = businessSearches(businessFields(evidenceFields(entry)));
    const key = correlation ?? (business.length ? JSON.stringify([object(entry).sourceId, object(entry).originProjectId, business, object(entry).timestamp]) : null);
    if (!key || requestIds.has(key)) return false;
    requestIds.add(key); return true;
  }).slice(0, 6).map(object);
  const localOwners = new Set(requests.map((e) => e.originProjectId).filter((id): id is string => typeof id === "string"));
  let localOnly = localOwners.size > 0 && requests.every((e) => e.originProjectId && !evidenceCorrelation(e).traceId);
  // Stored events already passed the source rules in effect when they were ingested.
  const errorEntries = new Set(initialLogs.filter(entry => object(entry).eventId || classifySlsError(evidenceFields(entry)).isError));
  const visited = new Set<string>();
  const discoveredTraces = new Map<string, Record<string, unknown>>();
  const origins = new Map<string, string | null>();
  async function lookup(sourceId: string, record: unknown) {
    if (!job.workspaceId) return null;
    const key = workloadIdentity(record);
    if (!key) return null;
    const scoped = sourceId + "/" + key;
    if (!origins.has(scoped)) origins.set(scoped, await sources.cachedOrigin(job.workspaceId, sourceId, record));
    return origins.get(scoped) ?? null;
  }
  const collection: { eligibleSources?: number; queries: number; sourcesQueried: number; rowsReturned: number; rowsCorrelated: number } = { queries: 0, sourcesQueried: 0, rowsReturned: 0, rowsCorrelated: 0 };
  const scopes = billScopes(initialLogs);
  const tracked = scopes.slice(0, 6);
  const billingFollowups: Awaited<ReturnType<typeof followBill>>[] = [];
  const billingAudits: Awaited<ReturnType<typeof billAudit>>[] = [];
  function billingCoverage() {
    return scopes.length ? { billingFollowups, billingAudits, omittedBillingScopes: scopes.length - tracked.length,
      unqueriedBillingScopes: tracked.filter(s => !billingFollowups.some(r => s.sourceId === r.sourceId && s.merchant === r.merchant && s.date === r.date && s.tenant === r.tenant && s.environment === r.environment)).map(s => ({ merchant: s.merchant, date: s.date, sourceId: s.sourceId })) } : {};
  }
  const queriedSources = new Set<string>();
  let remainingMs = 20_000;
  let incomplete = false;
  function gap(message: string) {
    incomplete = true;
    if (!diagnostics.includes(message)) diagnostics.push(message);
  }
  async function collect(preferred: ReadonlyMap<string, string>, mode: "initial" | "targeted" | "final", discover?: (records: unknown[]) => void) {
    if (!requests.length) {
      if (initialLogs.length) gap("触发日志缺少可用于回查的 traceId、requestId、运行编号或业务标识。");
      return;
    }
    const start = Date.now();
    const end = Math.min(deadline, start + remainingMs);
    const fetchCandidates = async (): Promise<EnabledSlsSource[]> => {
      const eligible = await sources.listEnabled(undefined, {
        ...job, excludeSourceIds: [...visited], localOwnerIds: localOnly ? [...localOwners] : [],
        onEligibleCount: collection.eligibleSources === undefined ? count => { collection.eligibleSources = count; } : undefined,
        onUnavailable: id => { visited.add(id); gap(`${id}: source credentials or configuration unavailable; not queried`); },
      }, [...(localOnly ? localOwners : []), ...preferred.keys()]);
      return eligible.filter((source) => !visited.has(source.id) && (!localOnly || source.id === job.triggerSourceId || source.mappedProjectIds?.some((id) => localOwners.has(id))) && (job.workspaceId ? source.workspaceId === job.workspaceId : source.projectId === job.projectId && !source.workspaceId));
    };
    function priority(source: EnabledSlsSource) {
      if (source.id === job.triggerSourceId) return 0;
      if (source.mappedProjectIds?.some((id) => preferred.has(id))) return 1;
      if (job.originProjectId && source.mappedProjectIds?.includes(job.originProjectId)) return 2;
      return 3;
    }
    try {
      let candidates: EnabledSlsSource[] = [];
      for (;;) {
        if (!candidates.length) {
          const previous = visited.size;
          candidates = await fetchCandidates();
          // An entire page may be unavailable. Keep paging only when exclusions advanced.
          if (!candidates.length) {
            if (visited.size > previous && Date.now() < end) continue;
            if (visited.size > previous) gap("Log context collection time budget reached");
            break;
          }
        }
        if (collection.queries >= 60) { gap("Log query budget reached (60 queries); source/request coverage incomplete"); break; }
        if (Date.now() >= end) { gap("Log context collection time budget reached"); break; }
        candidates.sort((a, b) => priority(a) - priority(b));
        const source = candidates.shift()!;
        if (priority(source) === 3 && (mode === "targeted" || (mode === "initial" && visited.size >= 8))) break;
        visited.add(source.id);
        const classify = source.errorRules ? createSlsClassifier(source.errorRules) : classifySlsError;
        const matched: unknown[] = [];
        for (const event of [...requests, ...[...discoveredTraces.values()].filter(entry => entry.sourceId !== source.id)]) {
          if (Date.now() >= end) { gap("Log context collection time budget reached"); break; }
          const fields = evidenceFields(event);
          const { traceId: trace, requestId } = evidenceCorrelation(event);
          const time = new Date(String(event.timestamp)).getTime();
          if (!Number.isFinite(time)) continue;
          const business = businessFields(fields);
          const plans: LogSearch[] = [];
          if (trace) plans.push({ kind: "trace", id: trace });
          else if (requestId) plans.push({ kind: "request", id: requestId });
          const sourceLocal = source.id === event.sourceId;
          if (sourceLocal) plans.push(...businessSearches(business));
          const seen = new Set<string>();
          for (const plan of plans) {
            if (collection.queries >= 60 || Date.now() >= end) { gap("Log context collection budget reached"); break; }
            if (plan.kind !== "trace" && !sourceLocal && event.originProjectId && !source.mappedProjectIds?.includes(String(event.originProjectId))) continue;
            collection.queries++;
            queriedSources.add(source.id);
            collection.sourcesQueried = queriedSources.size;
            const result = await adapter.search(source, `"${plan.id}"`, { from: new Date(time - 5 * 60_000), to: new Date(time + 5 * 60_000) }, 100, Math.max(1, end - Date.now()));
            if (result.status === "failed") incomplete = true;
            collection.rowsReturned += result.records.length;
            const before = matched.length;
            const thisQuery = new Set<string>();
            for (const record of result.records) {
              const log = logFields(record);
              const sourceTime = record.__time__ == null || record.__time__ === "" ? NaN : Number(record.__time__) * 1000;
              if (!matchSearch(plan, business, log, Math.abs(time - sourceTime) / 1000)) continue;
              const cached = await lookup(source.id, record);
              const workload = sourceLocal && !cached && event.originProjectId ? workloadIdentity(fields) : null;
              const originProjectId = cached ?? (workload && workload === workloadIdentity(record) ? String(event.originProjectId) : null);
              if (plan.kind !== "trace" && ((event.originProjectId ?? null) !== originProjectId ||
                (log.service ?? "") !== (fields.service ?? "") || (!fields.service && !sourceLocal))) continue;
              const rowKey = JSON.stringify(record);
              if (seen.has(rowKey)) continue;
              thisQuery.add(rowKey);
              const live = correlationIdentity(log);
              const entry = { provenance: "sls-context", sourceId: source.id, originProjectId, traceId: live.traceId, requestId: live.requestId,
                timestamp: new Date(Number.isFinite(sourceTime) ? sourceTime : time).toISOString(), log: evidence(record, [source.accessKeyId, source.accessKeySecret, source.securityToken ?? ""]) };
              matched.push(entry);
              if (classify(record).isError) errorEntries.add(entry);
              // A locally verified run can reveal a trace that was missing on the triggering event.
              if (plan.kind === "run" && live.traceId && plans.length < 5 && !plans.some(p => p.kind === "trace" && p.id === live.traceId)) {
                plans.push({ kind: "trace", id: live.traceId });
                if (discoveredTraces.size < 3 && originProjectId === job.originProjectId && !discoveredTraces.has(live.traceId)) {
                  discoveredTraces.set(live.traceId, entry);
                  localOnly = false;
                  candidates = [];
                }
              }
            }
            for (const key of thisQuery) seen.add(key);
            collection.rowsCorrelated += matched.length - before;
            diagnostics.push(`${source.id} (${source.project}/${source.logstore}): ${result.status}${result.errorCode ? ` (${result.errorCode})` : ""}; ${plan.kind}=${plan.id}; ±5min; limit=100; returned=${result.records.length}; correlated=${matched.length - before}`);
          }
        }
        for (const scope of tracked.filter(s => s.sourceId === source.id)) {
          const follow = await followBill(scope, source, adapter, row => lookup(source.id, row),
            page => collection.queries + page < 60 ? end - Date.now() : 0);
          billingFollowups.push(follow);
          collection.queries += follow.queries;
          collection.rowsReturned += follow.returned;
          collection.rowsCorrelated += follow.correlated;
          if (!["window_end", "observed_pass", "explicit_final_failure"].includes(follow.stop)) gap("账单后续状态取证范围受限：" + follow.stop);
        }
        relatedLogs.push(...matched);
        const previous = preferred.size;
        discover?.(matched);
        if (preferred.size > previous) candidates = [];
      }
    } finally { remainingMs = Math.max(0, remainingMs - (Date.now() - start)); }
  }
  async function finishBilling() {
    for (const scope of tracked) billingAudits.push(await billAudit(job.workspaceId, scope));
    return billingCoverage();
  }
  return { collect, collection, finishBilling, errorEntries, sampledRequests: requests.length, get incomplete() { return incomplete; } };
}

/** External systems often report a broad numeric result and a more specific symbolic subcode. */
function diagnosticMarkers(fields: Record<string, unknown>): string[] {
  const err = object(fields.err);
  const error = object(fields.error);
  const codes = [fields.providerSubCode, fields.subCode, fields.errorCode, businessFields(fields).code, err.code, error.code, fields.providerCode, fields.code]
    .filter((value): value is string => typeof value === "string" && /^[A-Za-z0-9_.:-]{4,100}$/.test(value) && /[a-z]/i.test(value));
  const messages = [err.message, error.message, fields.msg, fields.message]
    .filter((value): value is string => typeof value === "string" && value.trim().length >= 4 && value.length <= 100 && !/[\r\n]/.test(value)
      && !/^(?:request (?:failed|completed|finished|ended)|internal server error|bad gateway|service unavailable|gateway timeout|unknown error|error)$/i.test(value.trim()));
  return [...new Set([...codes, ...messages])];
}

function searchTerms(anchor: unknown, relatedLogs: readonly unknown[]) {
  const fields = logFields(object(anchor));
  const terms = new Set<string>();
  // Prefer stack file locations and exception/service/component names over generic request completion text.
  const text = JSON.stringify(packInvestigationEvidence(relatedLogs).records);
  for (const entry of prioritizeEvidence(relatedLogs).filter((value) => !completionLog(value)).slice(0, 30)) {
    const f = evidenceFields(entry);
    for (const value of [...diagnosticMarkers(f), f.operation, f.route, f.routeTemplate]) if (typeof value === "string" && /^[A-Za-z0-9_./:-]{3,100}$/.test(value)) terms.add(value);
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
  if (job.workspaceId) {
    if (!job.originProjectId) throw new Error("HOLMES_REPOSITORY_PENDING_IDENTIFICATION");
    return prepareBoundInvestigation(job, job.originProjectId, sources, adapter, relatedLogs, diagnostics, openSnapshot);
  }
  const collector = logCollector(job, sources, adapter, relatedLogs, diagnostics);
  await collector.collect(new Map(), "final");
  const sampledRequests = collector.sampledRequests;
  const terms = new Set(searchTerms(job.errorEvidence, relatedLogs));
  const codeEvidence: string[] = [];
  const rootPath = await realpath(root).catch(() => null);
  if (!rootPath) diagnostics.push("Workspace checkout root unavailable; code locations not collected");
  for (const repo of (job.repositories ?? [{ id: job.projectId ?? "", projectPath: job.projectPath, workspacePath: job.workspacePath }]).slice(0, 30)) {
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
  // Both loops are bounded: at most 60 SLS queries * 100 records plus 200 stored events.
  // Leave the final budget decision to the shared packer so no intermediate slice silently drops evidence.
  relatedLogs.unshift({ contextDiagnostics: diagnostics, ...await collector.finishBilling(), logCollection: collector.collection, sampledRequests, note: "Context is bounded; empty results do not prove absence of errors." });
  return { ...job, relatedLogs: relatedLogs as InvestigationJob["relatedLogs"], codeEvidence };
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
      const trace = evidenceCorrelation(entry).traceId;
      if (record.originProjectId === originId && trace) originTraces.add(trace);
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
  // Name matches in a related repository are candidates until an import or package pin corroborates them.
  const originCalls = new Set<string>();
  const structureEvidence: string[] = [];
  let structureBudget = 18_000;
  let declaredPins: ReturnType<typeof goModulePins> = new Map();
  const anchorFields = evidenceFields(anchor);
  const telemetryTerms = [anchorFields.operation, anchorFields.event, anchorFields.failureStage]
    .filter((v): v is string => typeof v === "string" && /^[A-Za-z][\w.:-]{4,99}$/.test(v));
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
      if (repo.id === originId && snapshot.dependencyPins) {
        try { declaredPins = await snapshot.dependencyPins(searchAliases); }
        catch { diagnostics.push(`${repo.projectPath}: dependency manifest unavailable`); evidenceIncomplete = true; }
        for (const [id, pin] of declaredPins) addLead(id, `依赖声明 ${repo.projectPath}@${version.commitSha} ${pin.location} · revision ${pin.revision}`);
      }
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
      const diagnosticLogs = logs.filter((entry) => object(entry).originProjectId === repo.id && !completionLog(entry) && collector.errorEntries.has(entry));
      const selected = packInvestigationEvidence(diagnosticLogs, 16_000, 3);
      if (selected.coverage.omittedLogs > 0) {
        evidenceIncomplete = true;
        diagnostics.push(`${repo.projectPath}: 诊断日志超过单仓代码核对上限，${selected.coverage.omittedLogs} 条未核对。`);
      }
      diagnosticsChecked.set(repo.id, logs.length);
      const explained = new Set<string>();
      async function addStructure(terms: string[], definitions: boolean, trail: string) {
        if (!snapshot?.structure || !terms.length || structureBudget < 512) return;
        const facts = await snapshot.structure(terms, definitions);
        const prefix = `Static structure in ${repo.projectPath}@${version.commitSha}; ${trail}: `;
        const selectedFacts = [];
        let size = prefix.length + 2;
        for (const fact of facts) {
          const length = JSON.stringify(fact).length + 1;
          if (length + size > Math.min(9_000, structureBudget)) continue;
          selectedFacts.push(fact); size += length;
          if (repo.id === originId && fact.kind === "matching condition") {
            for (const call of fact.calls ?? []) if (originCalls.size < 12) originCalls.add(call);
          }
        }
        if (selectedFacts.length) { structureEvidence.push(prefix + JSON.stringify(selectedFacts)); structureBudget -= size; }
      }
      for (const record of selected.records) {
        const fields = evidenceFields(record);
        const markers = diagnosticMarkers(fields);
        if (!markers.length) continue;
        const matches = (await snapshot.search(markers)).slice(0, 8);
        if (matches.length) version.diagnosticMatches!.push({
          evidenceId: String(record.evidenceId), locations: matches,
          ...((fields.providerSubCode || fields.providerCode) ? { externalResult: true } : {}),
        });
        const key = JSON.stringify(markers);
        if (matches.length && !explained.has(key)) {
          explained.add(key);
          await addStructure(markers, false, `diagnostic ${record.evidenceId}; marker scope and related test declarations`);
        }
      }
      if (repo.id !== originId) {
        const pin = declaredPins.get(repo.id);
        const revision = pin ? `reporting repository ${pin.location} declares ${pin.revision}; dependency snapshot SHA ${version.commitSha?.startsWith(pin.revision) ? "matches" : "differs from"} that revision. This is source manifest evidence, not deployment verification` : "name match only";
        await addStructure([...originCalls], true, "candidate definitions of calls observed in the reporting handler; " + revision);
        if (pin && version.commitSha?.startsWith(pin.revision)) {
          for (const term of new Set(telemetryTerms)) {
            await addStructure([term], false, `anchor telemetry term ${term}; corroborate against handler calls, not every matching emitter was executed; ${revision}`);
          }
        }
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
    const late = logs.slice(index).find((entry) => object(entry).originProjectId === version.projectId && !completionLog(entry) && collector.errorEntries.has(entry));
    if (late) {
      evidenceIncomplete = true;
      version.errorCode ??= "REPOSITORY_LATE_DIAGNOSTIC";
      diagnostics.push(`${version.projectPath}: 代码快照读取后收到诊断日志 ${evidenceIdOf(late)}，未核对其代码位置。`);
    }
  }
  if (versions.some((v) => v.errorCode === "REPOSITORY_BUDGET_EXCEEDED")) diagnostics.push("关联仓调查达到仓库数量或时间上限，证据不完整。");
  if (!leads.size) diagnostics.push("未发现指向其他已保存仓库的调用或同请求证据。");
  logs.unshift({ contextDiagnostics: diagnostics, ...await collector.finishBilling(), logCollection: collector.collection, sampledRequests: collector.sampledRequests, note: "关联关系只说明调查路径，根因仍需代码与错误日志共同支持。" });
  return { ...job, relatedLogs: logs as InvestigationJob["relatedLogs"], repositoryVersions: versions, codeEvidence: [...structureEvidence, ...codeEvidence], evidenceIncomplete: evidenceIncomplete || collector.incomplete };
}
