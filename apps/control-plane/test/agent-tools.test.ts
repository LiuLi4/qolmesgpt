import assert from "node:assert/strict";
import test from "node:test";
import { createInvestigationTools } from "../dist/investigation/agent-tools.js";
import { AliyunSlsAdapter } from "../dist/integrations/sls/adapter.js";
import type { InvestigationJob } from "../dist/investigation/prisma.js";

const source = { id: "s", workspaceId: "w", projectId: null, revision: 1, enabledAt: new Date(), consumerGroup: "g",
  project: "p", logstore: "l", endpoint: "https://sls.test", accessKeyId: "access", accessKeySecret: "superSecret" };
const at = Date.parse("2026-12-01T00:00:00Z");
const order = { service: "orders", tenant_id: "t1", msg: "order_no=O-001" };
const entry = { originProjectId: "r", sourceId: "s", eventId: "e", timestamp: new Date(at).toISOString(), log: order };
const job: InvestigationJob = { workspaceId: "w", originProjectId: "r", projectId: null, relatedLogs: [entry], errorEvidence: order,
  errorEventId: "e", taskId: "task", outboxId: "msg", projectPath: "g/p", workspacePath: null, attempts: 1, evidenceVersion: 1 };
const signal = new AbortController().signal;
test("a scoped query discovers another business identifier, excluding other tenants and repositories", async () => {
  const queries: string[] = [];
  const adapter = new AliyunSlsAdapter({ create: () => ({ getProject: async () => ({}), getLogStore: async () => ({}),
    async getLogs(_p, _l, _from, _to, q) {
      queries.push(String(q.query));
      const row = { ...order, __time__: at / 1000, refundId: "REF-12", msg: "order_no=O-001", password: "superSecret" };
      return [row, { ...row, tenant_id: "unrelated", refundId: "foreign-tenant" }, { ...row, foreign: true, refundId: "foreign-repo" }];
    } }) });
  const session = createInvestigationTools(job, { listEnabled: async () => [source], cachedOrigin: async (_w, _s, row) => (row as {foreign?:boolean}).foreign ? "other" : "r" }, adapter);
  const [first] = session.options();
  const result = await session.execute(first!.id, signal);
  assert.equal(result.logs?.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /superSecret|foreign-tenant|foreign-repo/);
  assert.equal((await session.execute(first!.id, signal)).facts.status, "invalid_or_repeated_option");
  const next = session.options().find(o => o.description.includes("REF-12"));
  assert.ok(next);
  await session.execute(next.id, signal);
  assert.deepEqual(queries, ['"O-001"', '"REF-12"']);
  assert.equal(createInvestigationTools({ ...job, workspaceId: null }, {listEnabled: async () => [], cachedOrigin: async () => null}).options().length, 0);
});

test("Alipay lookup returns verified merchant/day evidence and offers a lookup for the newly observed run", async () => {
  const bill = { service: "billing", event: "alipay_automatic_delivery", run_id: "run-001", trigger: "scheduled", merchant_id: "m123",
    source_environment: "production", bill_date: "2026-11-30", check_status: "FAIL", error_code: "MISSING" };
  const adapter = new AliyunSlsAdapter({ create: () => ({ getProject: async () => ({}), getLogStore: async () => ({}),
    getLogs: async () => [{ ...bill, run_id: "run-002", __time__: at / 1000 + 600, check_status: "PASS" }] }) });
  const session = createInvestigationTools({ ...job, relatedLogs: [{ ...entry, log: bill }] },
    { listEnabled: async () => [source], cachedOrigin: async () => "r" }, adapter);
  const output = await session.execute("alipay_bill_lookup", signal);
  assert.match(JSON.stringify(output.facts.billingFollowups), /observed_pass/);
  assert.match(JSON.stringify(output.facts.billingAudits), /not_configured/);
  assert.ok(session.options().some(o => o.description.includes("run-002")));
  assert.ok(!session.options().some(o => o.id === "alipay_bill_lookup"));
});
