import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { HttpHolmesClient } from "../dist/investigation/client.js";
import { gatherFrontendEvidence } from "../dist/investigation/frontend-loop.js";
import type { InvestigationJob } from "../dist/investigation/client.js";

const fixture = JSON.parse(await readFile(new URL("./fixtures/investigation/4e126853.json", import.meta.url), "utf8"));
const anchor = fixture.events[0];
const job: InvestigationJob = {
  taskId: fixture.case, outboxId: "replay", projectId: null, workspaceId: "replay-workspace",
  originProjectId: anchor.originProjectId, projectPath: "replay/billing", workspacePath: null,
  errorEventId: anchor.eventId, errorEvidence: anchor.log, evidenceVersion: 1, attempts: 1,
  relatedLogs: [{ contextDiagnostics: [], logCollection: fixture.baseline.logCollection }, ...fixture.events, ...fixture.context],
};
const signal = new AbortController().signal;
const report = {
  summary: "账单处理后置校验失败，置信度中等。上游交付结果和原件核验缺失。",
  rootCause: "已确认事实：调度已运行。尚未确定：billing_audit_not_configured、upstream_delivery_result_missing。",
  proposedFix: "核对同商户同账期的交付结果与原件。",
  codeContext: fixture.events.map((entry: { eventId: string }) => entry.eventId),
  confidence: "medium",
};

function pause(tool: string, args: Record<string, unknown>, round: number) {
  const data = JSON.stringify({
    conversation_history: [{ role: "assistant", content: String(round) }],
    pending_frontend_tool_calls: [{ tool_call_id: "call-" + round, tool_name: tool, arguments: args }],
    pending_approvals: [],
  });
  const bytes = new TextEncoder().encode(`event: ai_message\r\ndata: {}\r\n\r\nevent: approval_required\r\ndata: ${data}\r\n\r\n`);
  return new Response(new ReadableStream({
    start(controller) {
      for (let index = 0; index < bytes.length; index += 7) controller.enqueue(bytes.slice(index, index + 7));
      controller.close();
    },
  }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

test("4e126853 replays the actual case and delivers multi-round evidence and explicit gaps to the report", async () => {
  const options = ["alipay_bill_lookup", "scheduler", "delivery", "history"];
  const executed: string[] = [];
  let round = 0;
  const client = new HttpHolmesClient("http://holmes", undefined, async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    if (body.stream) {
      round++;
      assert.ok(body.frontend_tools.some((tool: { name: string }) => tool.name === "finish_investigation"));
      if (round === 1) {
        assert.match(body.ask, /EXPECTED_REFUND_MISSING/);
        assert.match(body.ask, /YESTERDAY_PAYMENT_ROWS_EMPTY/);
      } else {
        assert.equal(body.ask, "");
        assert.deepEqual(body.conversation_history, [{ role: "assistant", content: String(round - 1) }]);
        const output = body.frontend_tool_results[0];
        assert.equal(output.tool_call_id, "call-" + (round - 1));
        assert.equal(JSON.parse(output.result).facts.observation, options[round - 2]);
      }
      if (round <= options.length) return pause("query_investigation", { optionId: options[round - 1] }, round);
      return pause("finish_investigation", {
        explainedEvidenceIds: [], decisiveEvidenceIds: [], repositoriesChecked: [], codeConditions: [],
        unresolved: [
          "EXPECTED_REFUND_MISSING: upstream_delivery_result_missing",
          "YESTERDAY_PAYMENT_ROWS_EMPTY: billing_audit_not_configured",
        ],
      }, round);
    }
    assert.match(body.ask, /"agentStop":"agent_finished"/);
    assert.match(body.ask, /"agentEvidenceIncomplete":true/);
    assert.match(body.ask, /"queries":13/);
    assert.match(body.ask, /upstream_delivery_result_missing/);
    assert.match(body.ask, /billing_audit_not_configured/);
    return Response.json({ analysis: report });
  }, () => ({
    options: () => options.slice(executed.length, executed.length + 1).map(id => ({ id, description: id })),
    execute: async id => {
      executed.push(id);
      // The mock service surfaces bounded observations; it never fabricates missing upstream evidence.
      return { facts: { observation: id, ...(id === "alipay_bill_lookup" ? { billingAudits: [{ status: "not_configured" }] } : {}) },
        logs: [{ evidenceId: "replay-" + id, log: { msg: `replayed observation ${id}` } }] };
    },
  }), true);
  const result = await client.investigate(job);
  const stored = result.evidence!.relatedLogs.filter(row => (row as { provenance?: string }).provenance === "stored-event");
  assert.equal(stored.length, fixture.baseline.requestCount);
  assert.deepEqual([...new Set(fixture.events.map((entry: typeof anchor) => entry.log.error_code))].sort(), fixture.expected.errorCodes);
  assert.ok(stored.every(row => !(row as { traceId?: string }).traceId));
  assert.ok(fixture.context.some((entry: typeof anchor) => entry.log.event === "alipay_schedule"));
  assert.deepEqual(executed, options);
  assert.equal(round, 5);
  assert.equal(result.confidence, fixture.expected.confidenceMax);
  assert.equal(result.rootRepository, null);
  assert.ok(result.summary.length <= 300);
  for (const gap of fixture.expected.missingEvidence) assert.ok(result.rootCause.includes(gap));
});

test("invented evidence does not close coverage and repeated requests stop without progress", async () => {
  let calls = 0;
  const result = await gatherFrontendEvidence(job, {
    options: () => [{ id: "valid", description: "lookup" }],
    execute: async () => assert.fail("an unknown option cannot read data"),
  }, async () => {
    calls++;
    if (calls === 1) return pause("finish_investigation", {
      explainedEvidenceIds: ["invented"], decisiveEvidenceIds: ["invented"], repositoriesChecked: [], codeConditions: [], unresolved: [],
    }, calls);
    return pause("query_investigation", { optionId: "unsupplied" }, calls);
  }, signal);
  assert.equal(result.stop, "no_progress");
  assert.equal(result.complete, false);
  assert.equal(result.coverage, undefined);
  assert.equal(calls, 2);
});

test("an ordinary answer ends collection without claiming explicit coverage", async () => {
  const result = await gatherFrontendEvidence(job, {
    options: () => [{ id: "valid", description: "lookup" }],
    execute: async () => assert.fail("ordinary answer does not execute a lookup"),
  }, async () => new Response("event: ai_answer_end\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } }), signal);
  assert.equal(result.stop, "model_answered");
  assert.equal(result.complete, false);
});

const liveUrl = process.env.QOLMESGPT_REPLAY_HOLMES_URL;
test("4e126853 produces an evidence-grounded report against a configured Holmes model", { skip: !liveUrl, timeout: 300_000 }, async () => {
  const executed = new Set<string>();
  const options = [
    { id: "alipay_bill_lookup", description: "核对账单原件审计是否已配置，以及是否已观测到上游交付结果" },
    { id: "scheduler", description: "从已存快照复核调度运行和失败摘要" },
  ];
  const apiKey = process.env.HOLMESGPT_API_KEY;
  const baseline = await new HttpHolmesClient(liveUrl!, apiKey).investigate(job);
  const client = new HttpHolmesClient(liveUrl!, apiKey, fetch, () => ({
    options: () => options.filter(option => !executed.has(option.id)),
    async execute(id) {
      executed.add(id);
      if (id === "alipay_bill_lookup") return { facts: {
        billingAudits: [{ status: "not_configured" }],
        upstreamDelivery: { status: "missing_from_snapshot" },
      } };
      return { facts: { status: "matched" }, logs: fixture.context.filter((entry: typeof anchor) => entry.log.event === "alipay_schedule") };
    },
  }), true);
  const result = await client.investigate({ ...job, relatedLogs: job.relatedLogs.filter(entry => {
    const log = (entry as { log?: { event?: string } }).log;
    return log?.event !== "alipay_schedule";
  }) });
  const diagnostics = result.evidence?.selection?.diagnostics[0] as { agentStop: string; agentQueries: { selectedBy: string }[] };
  const cited = (value: typeof result) => fixture.events.filter((entry: typeof anchor) => [value.rootCause, ...value.codeContext].join(" ").includes(entry.eventId)).length;
  console.log(JSON.stringify({ case: fixture.case, baseline: { confidence: baseline.confidence, citedFailures: cited(baseline), summaryCharacters: baseline.summary.length },
    loop: { stop: diagnostics.agentStop, queries: diagnostics.agentQueries.length, confidence: result.confidence, citedFailures: cited(result), summaryCharacters: result.summary.length } }));
  assert.ok(diagnostics.agentQueries.some(query => query.selectedBy === "agent"), "at least one frontend lookup must be selected by the model");
  assert.ok(executed.has("alipay_bill_lookup"));
  assert.equal(result.rootRepository, null);
  assert.notEqual(result.confidence, "high");
  assert.match(result.rootCause + result.proposedFix, /原始账单|原件|审计|audit/);
  assert.match(result.rootCause + result.proposedFix, /上游|交付结果|upstream/);
  assert.ok(cited(result) >= 2);
  assert.ok(result.summary.length <= 300);
});
