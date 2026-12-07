import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { createSlsDetectionRuntime, investigationRetentionDays } from "@qolmesgpt/control-plane";
import { runSlsWorker } from "./worker.js";
import { runRetention } from "./retention.js";

const retentionDays = investigationRetentionDays();
const runtime = await createSlsDetectionRuntime();
const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
process.once("SIGTERM", () => controller.abort());

try {
  await Promise.all([
    runSlsWorker(runtime.store, `${hostname()}-${randomUUID()}`, controller.signal),
    runRetention(runtime.pruneHistory, retentionDays, controller.signal),
  ]);
} finally {
  controller.abort();
  await runtime.close();
}
