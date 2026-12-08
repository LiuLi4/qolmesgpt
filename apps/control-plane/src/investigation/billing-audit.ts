import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "../generated/prisma/client.js";
import type { BillScope } from "./billing-followup.js";

/** The operator binds a dedicated read-only ledger account to one workspace and reporting repository. */
export async function billAudit(workspaceId: string | null | undefined, scope: BillScope, env = process.env) {
  const runs = [...scope.runs].slice(0, 20);
  const base = { merchant: scope.merchant, date: scope.date, runs, omittedRuns: scope.runs.size - runs.length };
  if (!workspaceId || workspaceId !== env.QOLMES_BILL_AUDIT_WORKSPACE || scope.projectId !== env.QOLMES_BILL_AUDIT_PROJECT ||
      !env.QOLMES_BILL_AUDIT_URL || !env.QOLMES_BILL_EXECUTION_ENV)
    return { ...base, status: "not_configured" };
  if (!runs.length) return { ...base, status: "no_run_id" };
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.QOLMES_BILL_AUDIT_URL,
    connectionTimeoutMillis: 2000, statement_timeout: 3000, max: 1, options: "-c default_transaction_read_only=on" }) });
  try {
    const records = await db.$queryRaw<Record<string, Prisma.JsonValue>[]>`
      SELECT a.run_id, r.run_status, a.stage, a.error_code, a.retryable, a.next_retry_at::text, c.check_status,
        c.details->'expected_payment_count' AS expected_payments, c.details->'observed_payment_count' AS observed_payments,
        c.details->'expected_refund_count' AS expected_refunds, c.details->'observed_refund_count' AS observed_refunds,
        c.details->'observed_set_complete' AS observed_complete, c.details->'expected_set_complete' AS expected_complete,
        b.batch_id, b.source_revision::text, b.declared_rows::text, b.parsed_rows::text,
        b.declared_rows = b.parsed_rows AS declared_matches_parsed,
        b.original_storage, o.content_hash = b.content_hash AS archive_hash_matches_batch,
        CASE WHEN o.size_bytes BETWEEN 1 AND 8388608 THEN encode(sha256(o.content),'hex') = b.content_hash END AS original_bytes_match_batch,
        ARRAY(SELECT left(encode(sha256(convert_to(issue->>'reference','UTF8')),'hex'),24)
          FROM jsonb_array_elements(c.details->'issues') AS issue
          WHERE issue->>'code'='EXPECTED_REFUND_MISSING' AND issue->>'reference' <> '' LIMIT 10) AS missing_refund_reference_hashes
      FROM right_bill_sync_attempt a
      JOIN right_bill_sync_run r ON r.run_id=a.run_id AND r.tenant_id=a.tenant_id
      LEFT JOIN right_bill_delivery_check c ON c.tenant_id=a.tenant_id AND c.run_id=a.run_id AND c.bill_date=a.bill_date
      LEFT JOIN right_bill_batch b ON b.tenant_id=a.tenant_id AND b.batch_id=a.batch_id AND b.account_id=a.account_id
        AND b.execution_environment=r.execution_environment AND b.source_environment=a.source_environment
        AND b.merchant_id=a.merchant_id AND b.bill_date=a.bill_date AND b.channel=a.channel AND b.bill_type=a.bill_type
      LEFT JOIN right_bill_original_object o ON b.original_storage='pg' AND o.tenant_id=b.tenant_id
        AND o.execution_environment=b.execution_environment AND o.source_environment=b.source_environment AND o.object_key=b.object_key
      WHERE a.tenant_id=${scope.tenant} AND a.merchant_id=${scope.merchant} AND a.bill_date=${scope.date}::date
        AND r.execution_environment=${env.QOLMES_BILL_EXECUTION_ENV} AND r.source_environment=${scope.environment}
        AND a.source_environment=r.source_environment AND a.channel='alipay' AND a.bill_type='trade'
        AND a.run_id IN (${Prisma.join(runs)})
      ORDER BY a.started_at, a.attempt_id LIMIT 21`;
    return { ...base, status: records.length ? "read" : "no_records", records: records.slice(0, 20), truncated: records.length > 20 };
  } catch {
    return { ...base, status: "read_failed" };
  } finally { await db.$disconnect(); }
}
