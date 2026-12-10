import { businessFields, identifier, logFields } from "../detection/aggregation.js";
import { evidence, type PrismaSlsDetectionStore } from "../detection/prisma.js";
import { AliyunSlsAdapter } from "../integrations/sls/adapter.js";
import { queryAlipayBills } from "./alipay-bill-tool.js";
import { billScopes } from "./billing-followup.js";
import { evidenceFields, evidenceIdOf, prioritizeEvidence } from "./evidence.js";
import type { InvestigationJob } from "./prisma.js";
import { repositoryAliases, referencedProjects } from "./repository-leads.js";
import type { RepositoryVersion } from "./repositories.js";

type Entry = Record<string, unknown>;
export interface QueryOption { id: string; description: string; evidenceId?: string }
export interface ToolOutput { facts: Record<string, unknown>; logs?: Entry[] }
export interface InvestigationTools {
  options(): QueryOption[];
  execute(id: string, signal: AbortSignal): Promise<ToolOutput>;
  budget?(): { queries: number };
}
type AgentJob = InvestigationJob & { repositoryVersions?: readonly RepositoryVersion[] };
type InspectCode = (projectId: string, marker: string, signal: AbortSignal) => Promise<Entry>;
const record = (value: unknown): Entry => value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {};

function correlationFields(fields: Entry) {
  const values = new Map<string, string>();
  function add(key: string, value: unknown) {
    const businessKey = /^[a-z][a-z0-9_]{1,62}(?:id|no|number)$/i.test(key);
    const diagnosticKey = /^(?:error_?code|operation|event)$/i.test(key);
    if ((!businessKey && !diagnosticKey) || /auth|access|secret|token|password|credential|tenant|merchant_id|merchantId$|user_?id|account_?id|app_?id/i.test(key)) return;
    const id = identifier(typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value);
    if (id && id.length >= 3 && !values.has(key)) values.set(key, id);
  }
  for (const [key, value] of Object.entries(fields)) add(key, value);
  const msg = fields.msg ?? fields.message;
  if (typeof msg === "string") for (const m of msg.slice(0, 8192).matchAll(/(?:^|\s)(\w+)=(?:"([^"]*)"|([^\s]*))/g)) add(m[1]!, m[2] ?? m[3]);
  return values;
}

export function createInvestigationTools(job: AgentJob, sources: Pick<PrismaSlsDetectionStore, "listEnabled" | "cachedOrigin">,
  adapter = new AliyunSlsAdapter(), inspectCode?: InspectCode): InvestigationTools {
  const { workspaceId, originProjectId } = job;
  const actions = new Map<string, { option: QueryOption; run: (signal: AbortSignal) => Promise<ToolOutput> }>();
  const options = () => [...actions.values()].map(a => a.option);
  const seen = new Set<string>();
  const codeMarkers = new Set<string>();
  const discoveredProjects = new Set<string>();
  const aliases = repositoryAliases(job.repositories ?? []);
  const selected = job.relatedLogs.map(record).find(entry => entry.logCollection);
  const initialQueries = Number(record(selected?.logCollection).queries ?? 0);
  let queries = Math.max(0, 60 - initialQueries);
  const budget = () => ({ queries });
  function takeQuery() {
    if (queries < 1) return false;
    queries--;
    return true;
  }
  let sequence = 0;
  async function sourceFor(id: string, projectId?: string) {
    const rows = await sources.listEnabled(id, job, projectId ? [projectId] : []);
    return rows.find(source => source.id === id && source.workspaceId === workspaceId);
  }
  function registerLogs(entries: readonly unknown[]) {
    if (!workspaceId || !originProjectId) return;
    for (const item of entries) {
      const entry = item as Entry | null;
      if (!entry || entry.originProjectId !== originProjectId || typeof entry.sourceId !== "string") continue;
      const at = Date.parse(String(entry.timestamp)), sourceId = entry.sourceId;
      if (!Number.isFinite(at)) continue;
      const fields = evidenceFields(entry), scope = businessFields(fields);
      registerCode(originProjectId, scope.code, entry);
      for (const [key, value] of correlationFields(fields)) {
        const identity = JSON.stringify([sourceId, key, value, scope.service, scope.tenant, scope.environment, scope.merchant, Math.floor(at / 900000)]);
        if (seen.has(identity) || actions.size >= 30) continue;
        seen.add(identity);
        const option = { id: "logs_" + ++sequence, description: `查同仓日志 ${key}=${value}，起点 ${new Date(at).toISOString()} 前后各 7 分钟`, evidenceId: evidenceIdOf(entry) };
        actions.set(option.id, { option, run: async signal => {
          const source = await sourceFor(sourceId);
          if (!source) return { facts: { status: "source_unavailable", sourceId } };
          signal.throwIfAborted();
          const range = { from: new Date(at - 420000), to: new Date(at + 420000) };
          if (!takeQuery()) return { facts: { status: "BUDGET_EXHAUSTED", sourceId, key, value } };
          const read = await adapter.search(source, `"${value}"`, range, 30, 4000);
          const logs: Entry[] = [];
          for (const row of read.records) {
            signal.throwIfAborted();
            const f = logFields(row), b = businessFields(f);
            if (correlationFields(f).get(key) !== value || b.service !== scope.service || b.tenant !== scope.tenant || b.environment !== scope.environment || b.merchant !== scope.merchant) continue;
            const ms = Number(row.__time__) * 1000;
            if (!Number.isFinite(ms) || ms < +range.from || ms >= +range.to || await sources.cachedOrigin(workspaceId, sourceId, row) !== originProjectId) continue;
            logs.push({ provenance: "sls-context", sourceId, originProjectId, timestamp: new Date(ms).toISOString(), log: evidence(row, [source.accessKeyId, source.accessKeySecret, source.securityToken ?? ""]) });
          }
          registerLogs(logs);
          registerDiscovery(logs);
          return { facts: { status: read.status, sourceId, key, value, from: range.from.toISOString(), to: range.to.toISOString(),
            returned: read.records.length, matched: logs.length, limit: 30, error: read.errorCode ?? null }, logs };
        } });
      }
    }
  }

  function registerCode(projectId: string, marker: string, entry: Entry) {
    if (!inspectCode || !/^[A-Za-z][\w.:-]{3,99}$/.test(marker) || codeMarkers.size >= 8 || actions.size >= 30) return;
    const version = job.repositoryVersions?.find(item => item.projectId === projectId && item.status === "READ" && item.commitSha);
    const key = JSON.stringify([projectId, marker]);
    if (!version || codeMarkers.has(key)) return;
    codeMarkers.add(key);
    const option = { id: "code_" + ++sequence, description: `核对 ${version.projectPath} 中 ${marker} 的源码位置、判定条件和引用，固定已记录的提交`, evidenceId: evidenceIdOf(entry) };
    actions.set(option.id, { option, run: async signal => {
      try { return { facts: await inspectCode(projectId, marker, signal) }; }
      catch {
        signal.throwIfAborted();
        return { facts: { status: "code_unavailable", projectId, marker, commitSha: version.commitSha } };
      }
    } });
  }

  function registerDiscovery(entries: readonly unknown[]) {
    if (!workspaceId || !originProjectId || !aliases.size) return;
    const edges = new Map<string, Entry>();
    const sourceVersion = job.repositoryVersions?.find(version => version.projectId === originProjectId);
    for (const ref of sourceVersion?.serviceReferences ?? []) {
      if (ref.kind && !discoveredProjects.has(ref.projectId)) edges.set(ref.projectId, {
        projectId: ref.projectId, kind: ref.kind, location: ref.location, commitSha: sourceVersion?.commitSha,
        direction: ref.kind === "mq" ? "unknown" : "upstream", confidence: "medium",
      });
    }
    const anchors = entries.map(record).filter(entry => entry.originProjectId === originProjectId && typeof entry.timestamp === "string");
    for (const entry of anchors) {
      const fields = evidenceFields(entry);
      const signals = [
        ["upstream", fields.upstream ?? fields.upstreamService],
        ["downstream", fields.downstream ?? fields.downstreamService],
        ["unknown", fields["peer.service"] ?? record(fields.peer).service ?? fields.targetService],
      ] as const;
      for (const [direction, value] of signals) {
        if (typeof value !== "string") continue;
        for (const projectId of referencedProjects(value.slice(0, 300), aliases)) {
          if (projectId === originProjectId || discoveredProjects.has(projectId)) continue;
          const previous = edges.get(projectId);
          const observed = direction === "unknown" ? previous?.direction ?? direction : direction;
          const consistent = !previous?.direction || previous.direction === "unknown" || previous.direction === observed;
          edges.set(projectId, { ...previous, projectId, direction: consistent ? observed : "unknown", evidenceId: evidenceIdOf(entry), confidence: "medium" });
        }
      }
    }
    if (!edges.size || actions.size >= 30) return;
    const ids = [...edges.keys()].slice(0, 20);
    const option = { id: discoveredProjects.size ? "related_repositories_" + ++sequence : "related_repositories",
      description: "列出已保存的上下游候选仓和该 Workspace 可查询的日志源，并生成按业务键跨仓核对的选项" };
    ids.forEach(id => discoveredProjects.add(id));
    actions.set(option.id, { option, run: async signal => {
      const eligible = await sources.listEnabled(undefined, { ...job, triggerSourceId: undefined, localOwnerIds: ids }, ids);
      signal.throwIfAborted();
      const available = eligible.filter(source => source.workspaceId === workspaceId).flatMap(source =>
        (source.mappedProjectIds ?? []).filter(id => ids.includes(id)).map(projectId => ({ sourceId: source.id, projectId, logstore: source.logstore })));
      for (const { sourceId, projectId } of available) {
        for (const entry of anchors.slice(0, 12)) registerCrossSource(sourceId, projectId, entry);
      }
      return { facts: { edges: ids.map(id => edges.get(id)), sources: available, note: "候选关系仅用于取证。业务键匹配不能证明调用方向或根因。" } };
    } });
  }

  function registerCrossSource(sourceId: string, projectId: string, entry: Entry) {
    const scope = businessFields(evidenceFields(entry));
    const at = Date.parse(String(entry.timestamp));
    const date = /^\d{4}-\d{2}-\d{2}$/.test(scope.date) ? scope.date : "";
    const phrase = scope.run ?? scope.businessId ?? (identifier(scope.merchant) && date ? date : "");
    const dimensions = [scope.run, scope.businessId, date, scope.merchant, scope.tenant].filter(Boolean);
    const key = JSON.stringify([sourceId, projectId, phrase, dimensions, scope.environment, Math.floor(at / 43_200_000)]);
    if (!phrase || dimensions.length < 2 || !Number.isFinite(at) || actions.size >= 30 || seen.has(key)) return;
    seen.add(key);
    const range = { from: new Date(at - 43_200_000), to: new Date(at + 43_200_000) };
    const option = { id: "cross_logs_" + ++sequence, description: `查候选仓 ${projectId} 的源 ${sourceId} 中关联业务键 ${phrase}（24 小时内至少两个维度一致）`, evidenceId: evidenceIdOf(entry) };
    actions.set(option.id, { option, run: async signal => {
      const phrases = phrase === date && identifier(scope.merchant) ? [phrase, scope.merchant] : [phrase];
      const search = { correlation: "business_key", projectId, sourceId, query: phrases.map(value => `"${value}"`).join(" AND "), from: range.from.toISOString(), to: range.to.toISOString(), limit: 30 };
      const source = await sourceFor(sourceId, projectId);
      signal.throwIfAborted();
      if (!source?.mappedProjectIds?.includes(projectId)) return { facts: { ...search, status: "source_unavailable" } };
      if (!takeQuery()) return { facts: { ...search, status: "BUDGET_EXHAUSTED" } };
      const result = await adapter.businessContext(source, phrases, range, search.limit, 4000);
      const logs: Entry[] = [];
      for (const row of result.records) {
        signal.throwIfAborted();
        const b = businessFields(logFields(row));
        const ms = Number(row.__time__) * 1000;
        if (!Number.isFinite(ms) || ms < +range.from || ms >= +range.to || b.environment !== scope.environment) continue;
        const keys = ["run", "businessId", "date", "merchant", "tenant"] as const;
        if (keys.some(k => scope[k] && b[k] && scope[k] !== b[k])) continue;
        if (keys.filter(k => scope[k] && scope[k] === b[k]).length < 2 || !phrases.every(value => keys.some(k => scope[k] === value && b[k] === value))) continue;
        if (await sources.cachedOrigin(workspaceId!, sourceId, row) !== projectId) continue;
        const item = { provenance: "sls-business-context", sourceId, originProjectId: projectId, timestamp: new Date(ms).toISOString(),
          log: evidence(row, [source.accessKeyId, source.accessKeySecret, source.securityToken ?? ""]) };
        logs.push(item);
        registerCode(projectId, b.code, item);
      }
      return { facts: { ...search, status: result.status, returned: result.records.length, matched: logs.length, error: result.errorCode ?? null }, logs };
    } });
  }

  const scopes = billScopes(job.relatedLogs).filter(s => workspaceId && s.projectId === originProjectId);
  if (scopes.length) {
    const option = { id: "alipay_bill_lookup", description: "查支付宝账单交付状态、后续运行、商户日校验与原件核对" };
    actions.set(option.id, { option, run: async signal => {
      const { facts, anchors } = await queryAlipayBills(workspaceId!, scopes, sourceFor, sources, adapter, signal, takeQuery);
      registerLogs(anchors);
      return { facts };
    } });
  }
  const initial = prioritizeEvidence(job.relatedLogs);
  registerDiscovery(initial);
  registerLogs(initial);
  return { options, budget, async execute(id, signal) {
    signal.throwIfAborted();
    const action = actions.get(id);
    if (!action) return { facts: { status: "invalid_or_repeated_option" } };
    actions.delete(id);
    const output = await action.run(signal);
    return { ...output, facts: { ...output.facts, budget: budget() } };
  } };
}
