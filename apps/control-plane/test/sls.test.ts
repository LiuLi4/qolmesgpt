import assert from "node:assert/strict";
import test from "node:test";
import { AliyunSlsAdapter } from "../dist/integrations/sls/adapter.js";
import { classifySlsError } from "../dist/integrations/sls/classifier.js";
import type { SlsClient, SlsClientFactory, SlsConfig } from "../dist/integrations/sls/types.js";

const config: SlsConfig = {
  endpoint: "https://cn-shanghai.log.aliyuncs.com",
  project: "pyxis-telemetry-log",
  logstore: "pyxis-trace-staging",
  accessKeyId: "access-key",
  accessKeySecret: "secret",
};

class FakeSlsClient implements SlsClient {
  mode: "ok" | "empty" | "fail" = "ok";
  readonly calls: Array<{ project: string; logstore: string; query: Record<string, string | number | boolean> }> = [];

  async getProject() {
    if (this.mode === "fail") throw Object.assign(new Error("project not found"), { code: "ProjectNotFound" });
    return { name: "pyxis-telemetry-log" };
  }

  async getLogStore() {
    if (this.mode === "fail") throw Object.assign(new Error("logstore not found"), { code: "LogStoreNotFound" });
    return { name: "pyxis-trace-staging" };
  }

  async getLogs(project: string, logstore: string, _from: Date, _to: Date, query: Record<string, string | number | boolean>) {
    this.calls.push({ project, logstore, query });
    if (this.mode === "fail") throw Object.assign(new Error("unauthorized"), { code: "Unauthorized" });
    return this.mode === "empty" ? { logs: [] } : { logs: [{ level: 50, msg: "database error" }] };
  }
}

function factory(client: FakeSlsClient): SlsClientFactory {
  return { create: () => client };
}

test("default SLS classifier handles structured error signals", () => {
  assert.deepEqual(classifySlsError({ level: 50 }), { isError: true, reason: "level" });
  assert.deepEqual(classifySlsError({ status: 503 }), { isError: true, reason: "status" });
  assert.deepEqual(classifySlsError({ msg: "request failed" }), { isError: true, reason: "keyword" });
  assert.deepEqual(classifySlsError({ msg: "request timeout" }), { isError: true, reason: "keyword" });
  assert.deepEqual(classifySlsError({ content: '{"level":50,"msg":"bad request"}' }), { isError: true, reason: "level" });
  assert.deepEqual(classifySlsError({ content: '{"status":503,"msg":"request completed"}' }), { isError: true, reason: "status" });
  assert.deepEqual(classifySlsError({ content: '{"level":30,"status":200,"msg":"request completed","error":false}' }), { isError: false, reason: "none" });
  assert.deepEqual(classifySlsError({ content: '{"level":30,"detail":{"message":"database timeout"}}' }), { isError: true, reason: "keyword" });
  assert.deepEqual(classifySlsError({ level: 30, status: 200, msg: "request completed", content: "ok" }), { isError: false, reason: "none" });
});

test("SLS adapter validates staging config and distinguishes data from no-data and failures", async () => {
  const client = new FakeSlsClient();
  const adapter = new AliyunSlsAdapter(factory(client));
  const range = { from: new Date("2026-11-16T08:30:00Z"), to: new Date("2026-11-16T08:35:00Z") };
  const connection = await adapter.validate(config);
  assert.equal(connection.status, "passed");
  const read = await adapter.readSample(config, range, 20);
  assert.equal(read.status, "passed");
  assert.equal(read.records.length, 1);
  assert.deepEqual(client.calls[0]!.query, { query: "*", line: 20, offset: 0, reverse: true });

  client.mode = "empty";
  assert.equal((await adapter.readSample(config, range, 20)).status, "no_data");
  client.mode = "fail";
  const failed = await adapter.readSample(config, range, 20);
  assert.equal(failed.status, "failed");
  assert.equal(failed.errorCode, "Unauthorized");
  assert.doesNotMatch(JSON.stringify(failed), /access-key|secret/);
});

test("SLS verification failures never expose credentials echoed by the provider", async () => {
  const adapter = new AliyunSlsAdapter({
    create: () => ({
      getProject: async () => { throw Object.assign(new Error(`request rejected: ${config.accessKeySecret}`), { code: "Unauthorized" }); },
      getLogStore: async () => ({}),
      getLogs: async () => { throw Object.assign(new Error(`request rejected: ${config.accessKeySecret}`), { code: "Unauthorized" }); },
    }),
  });
  const connection = await adapter.validate(config);
  const read = await adapter.readSample(config, { from: new Date("2026-11-16T08:30:00Z"), to: new Date("2026-11-16T08:35:00Z") }, 10);
  assert.equal(connection.errorCode, "Unauthorized");
  assert.doesNotMatch(JSON.stringify([connection, read]), /secret/);
});

test("SLS adapter rejects unbounded reads and invalid endpoints", async () => {
  const client = new FakeSlsClient();
  const adapter = new AliyunSlsAdapter(factory(client));
  const invalid = await adapter.validate({ ...config, endpoint: "http://sls.example" });
  assert.equal(invalid.status, "failed");
  assert.equal(invalid.errorCode, "SLS_REQUEST_FAILED");
  const result = await adapter.readSample(config, { from: new Date(0), to: new Date(20 * 60_000) }, 101);
  assert.equal(result.status, "failed");
});

test("billing success and scheduler rollups remain searchable context, failed merchant checks trigger", () => {
  const log = (msg: string) => ({ content: JSON.stringify({ level: "error", msg }) });
  assert.equal(classifySlsError(log("event=alipay_automatic_delivery check_status=PASS error_code=")).isError, false);
  assert.equal(classifySlsError(log("event=alipay_schedule status=failed error_code=AUTOMATIC_DELIVERY_INCOMPLETE")).isError, false);
  assert.equal(classifySlsError(log("event=alipay_automatic_delivery check_status=FAIL error_code=EMPTY")).isError, true);
});
