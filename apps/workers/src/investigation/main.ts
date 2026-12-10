import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { createInvestigationRuntime } from "@qolmesgpt/control-plane";
import { HttpHolmesClient } from "./client.js";
import { runInvestigationOnce } from "./worker.js";

const baseUrl = process.env.HOLMESGPT_URL;
if (!baseUrl) throw new Error("HOLMESGPT_URL is required");
const taskId = process.env.QOLMESGPT_INVESTIGATION_TASK_ID;
if (taskId !== undefined && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(taskId)) {
  throw new Error("QOLMESGPT_INVESTIGATION_TASK_ID must be a UUID");
}
const runtime = await createInvestigationRuntime(taskId);
const client = new HttpHolmesClient(baseUrl, process.env.HOLMESGPT_API_KEY, fetch, runtime.toolsFor, process.env.QOLMESGPT_EVIDENCE_LOOP === "1");
const owner = `investigator-${hostname()}-${randomUUID()}`;
const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
process.once("SIGTERM", () => controller.abort());

try {
  while (!controller.signal.aborted) {
    const claimed = await runInvestigationOnce(runtime.store, client, owner, runtime.prepare);
    if (!claimed) await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
} finally {
  await runtime.close();
}
