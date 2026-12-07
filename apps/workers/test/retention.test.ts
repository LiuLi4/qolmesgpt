import assert from "node:assert/strict";
import test from "node:test";
import { runRetention } from "../dist/sls-consumer/retention.js";

test("the worker checks retention immediately and exits on shutdown without waiting an hour", async () => {
  const controller = new AbortController();
  const start = Date.now();
  const cutoffs: number[] = [];
  await runRetention(async cutoff => {
    cutoffs.push(cutoff.getTime());
    controller.abort();
    return { tasks: 0, events: 0 };
  }, 30, controller.signal);
  const span = 30 * 86_400_000;
  assert.equal(cutoffs.length, 1);
  assert.ok(cutoffs[0]! >= start - span && cutoffs[0]! <= Date.now() - span);
});
