import { businessFields, identifier, logFields } from "../detection/aggregation.js";
import { evidence, type PrismaSlsDetectionStore } from "../detection/prisma.js";
import { AliyunSlsAdapter } from "../integrations/sls/adapter.js";
import { queryAlipayBills } from "./alipay-bill-tool.js";
import { billScopes } from "./billing-followup.js";
import { evidenceFields, evidenceIdOf, prioritizeEvidence } from "./evidence.js";
import type { InvestigationJob } from "./prisma.js";

type Entry = Record<string, unknown>;
export interface QueryOption { id: string; description: string; evidenceId?: string }
export interface ToolOutput { facts: Record<string, unknown>; logs?: Entry[] }
export interface InvestigationTools {
  options(): QueryOption[];
  execute(id: string, signal: AbortSignal): Promise<ToolOutput>;
}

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

export function createInvestigationTools(job: InvestigationJob, sources: Pick<PrismaSlsDetectionStore, "listEnabled" | "cachedOrigin">,
  adapter = new AliyunSlsAdapter()): InvestigationTools {
  const { workspaceId, originProjectId } = job;
  const actions = new Map<string, { option: QueryOption; run: (signal: AbortSignal) => Promise<ToolOutput> }>();
  const options = () => [...actions.values()].map(a => a.option);
  const seen = new Set<string>();
  let sequence = 0;
  async function sourceFor(id: string) {
    const rows = await sources.listEnabled(id, job);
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
          return { facts: { status: read.status, sourceId, key, value, from: range.from.toISOString(), to: range.to.toISOString(),
            returned: read.records.length, matched: logs.length, limit: 30, error: read.errorCode ?? null }, logs };
        } });
      }
    }
  }

  const scopes = billScopes(job.relatedLogs).filter(s => workspaceId && s.projectId === originProjectId);
  if (scopes.length) {
    const option = { id: "alipay_bill_lookup", description: "查支付宝账单交付状态、后续运行、商户日校验与原件核对" };
    actions.set(option.id, { option, run: async signal => {
      const { facts, anchors } = await queryAlipayBills(workspaceId!, scopes, sourceFor, sources, adapter, signal);
      registerLogs(anchors);
      return { facts };
    } });
  }
  registerLogs(prioritizeEvidence(job.relatedLogs));
  return { options, async execute(id, signal) {
    signal.throwIfAborted();
    const action = actions.get(id);
    if (!action) return { facts: { status: "invalid_or_repeated_option" } };
    actions.delete(id);
    return action.run(signal);
  } };
}
