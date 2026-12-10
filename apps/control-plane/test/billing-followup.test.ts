import assert from "node:assert/strict";
import test from "node:test";
import { billScopes, followBill } from "../dist/investigation/billing-followup.js";
import { billAudit } from "../dist/investigation/billing-audit.js";
import { AliyunSlsAdapter } from "../dist/integrations/sls/adapter.js";
import { isolatedDatabase } from "./database-fixture.ts";

const time = Date.parse("2026-12-05T02:30:00Z");
const now = time + 86_400_000;
const bill = { event: "alipay_automatic_delivery", trigger: "scheduled", merchant_id: "m1", source_environment: "production",
  bill_date: "2026-12-04", service: "svc", check_status: "FAIL", error_code: "MISSING", run_id: "r1" };
const source = { id: "s", revision: 1, enabledAt: new Date(time), projectId: null, consumerGroup: "test", project: "p", logstore: "logs", endpoint: "https://sls.test", accessKeyId: "id", accessKeySecret: "test" };
const [scope] = billScopes([{ log: bill, timestamp: new Date(time).toISOString(), eventId: "e1", sourceId: "s", originProjectId: "repo" }]);
const readOwner = async (r: Record<string, unknown>) => r.foreign ? null : "repo";
function row(run_id: string, after: number, extra: Record<string, unknown> = {}) {
  return { ...bill, __time__: (time + after) / 1000, run_id, ...extra };
}

test("follow later runs with the same owner, service, merchant, tenant, environment and bill date; cite the first PASS", async () => {
  const calls: unknown[] = [];
  const adapter = new AliyunSlsAdapter({ create: () => ({ getProject: async () => ({}), getLogStore: async () => ({}),
    async getLogs(_p, _s, from, to, params) {
      calls.push([from.getTime(), to.getTime(), params]);
      if (!params.offset) return Array.from({ length: 100 }, () => row("unrelated", 1000, { merchant_id: "m2", check_status: "PASS" }));
      return [row("same-date", 2000, { tenant_id: "other", check_status: "PASS" }), row("other-repo", 3000, { foreign: true, check_status: "PASS" }),
        row("later", 900_000), row("recovery", 3_600_000, { check_status: "PASS" }), row("another", 4_000_000)];
    } }) });
  const result = await followBill(scope!, source, adapter, readOwner, () => 5000, now);
  assert.equal(result.stop, "observed_pass");
  assert.equal(result.last.run, "recovery");
  assert.equal(result.correlated, 2);
  assert.ok(scope!.runs.has("recovery"));
  assert.deepEqual(calls[1], [time, now, { query: '"m1" AND "2026-12-04" AND "alipay_automatic_delivery"', offset: 100, line: 100, reverse: false }]);
});

test("a FAIL even at deadline remains last observed; missing access or exhausted budgets cannot claim a final outcome", async () => {
  const adapter = { billingHistory: async () => ({ status: "passed" as const, safeSummary: {}, records: [row("retry", 1000, { phase: "deadline" })] }) };
  const result = await followBill(scope!, source, adapter, readOwner, () => 10, now);
  assert.equal(result.stop, "window_end");
  assert.equal(result.last.check, "FAIL");
  assert.equal((await followBill(scope!, source, adapter, readOwner, () => 0, now)).stop, "budget");
  assert.equal((await billAudit("other", scope!, {})).status, "not_configured");
});

test("read-only ledger evidence compares the exact run's batch, declared totals and archived hash", { skip: !process.env.DATABASE_URL }, async () => {
  const db = await isolatedDatabase(process.env.DATABASE_URL!);
  try {
    for (const sql of [
      "CREATE TABLE right_bill_sync_attempt (tenant_id text, merchant_id text, bill_date date, run_id text, stage text, error_code text, retryable boolean, next_retry_at timestamptz, account_id text, source_environment text, channel text, bill_type text, batch_id text, started_at timestamptz, attempt_id text)",
      "CREATE TABLE right_bill_sync_run (tenant_id text, run_id text, execution_environment text, source_environment text, run_status text)",
      "CREATE TABLE right_bill_delivery_check (tenant_id text, run_id text, bill_date date, check_status text, details jsonb)",
      "CREATE TABLE right_bill_batch (tenant_id text, batch_id text, account_id text, merchant_id text, bill_date date, channel text, bill_type text, execution_environment text, source_environment text, source_revision int, declared_rows int, parsed_rows int, original_storage text, object_key text, content_hash text)",
      "CREATE TABLE right_bill_original_object (tenant_id text, execution_environment text, source_environment text, object_key text, content_hash text, size_bytes bigint, content bytea)",
      "INSERT INTO right_bill_sync_run VALUES ('','r1','prod','production','FAILED')",
      "INSERT INTO right_bill_sync_attempt VALUES ('','m1','2026-12-04','r1','POSTCHECK','MISSING',true,null,'acc','production','alipay','trade','b',now(),'a')",
      "INSERT INTO right_bill_delivery_check VALUES ('','r1','2026-12-04','FAIL','{\"expected_refund_count\":2,\"observed_refund_count\":1}')",
      "INSERT INTO right_bill_batch VALUES ('','b','acc','m1','2026-12-04','alipay','trade','prod','production',2,3,2,'pg','key','hash')",
      "INSERT INTO right_bill_original_object VALUES ('','prod','production','key','hash',3,'abc'::bytea)",
    ]) await db.prisma.$executeRawUnsafe(sql);
    const env = { QOLMES_BILL_AUDIT_URL: db.connectionString, QOLMES_BILL_AUDIT_WORKSPACE: "w", QOLMES_BILL_AUDIT_PROJECT: "repo", QOLMES_BILL_EXECUTION_ENV: "prod" };
    const result = await billAudit("w", scope!, env);
    assert.equal(result.status, "read");
    assert.equal(result.records![0]!.declared_matches_parsed, false);
    assert.equal(result.records![0]!.archive_hash_matches_batch, true);
    assert.equal(result.records![0]!.original_bytes_match_batch, false);
    assert.equal(result.records![0]!.expected_refunds, 2);
    assert.equal((await billAudit("w", { ...scope!, merchant: "other" }, env)).status, "no_records");
  } finally { await db.close(); }
});
