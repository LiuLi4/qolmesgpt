import { setTimeout as delay } from "node:timers/promises";
import { retentionBatchSize } from "@qolmesgpt/control-plane";

type Prune = (cutoff: Date) => Promise<{ tasks: number; events: number }>;

export async function runRetention(prune: Prune, days: number, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    let interval = 60 * 60_000;
    try {
      const cutoff = new Date(Date.now() - days * 86_400_000);
      const { tasks, events } = await prune(cutoff);
      console.info("Investigation retention", { days, tasks, events });
      if (tasks === retentionBatchSize || events === retentionBatchSize) interval = 1_000;
    } catch {
      console.error("Investigation retention failed. Retrying in one minute.");
      interval = 60_000;
    }
    try { await delay(interval, undefined, { signal }); }
    catch (error) { if (!signal.aborted) throw error; }
  }
}
