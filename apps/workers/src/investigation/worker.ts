import type { InvestigationJob, InvestigationResult, HolmesClient } from "./client.js";

type Store = {
  canContinueInvestigation?(taskId: string): Promise<boolean>;
  defer?(outboxId: string, owner: string): Promise<void>;
  claim(owner: string): Promise<InvestigationJob | null>;
  complete(outboxId: string, owner: string, result: InvestigationResult, evidenceVersion: number, repositoryConfigVersion?: number): Promise<void>;
  fail(outboxId: string, owner: string, error: { code: string; message: string }, retryAt: Date | null): Promise<void>;
};

const RETRY_DELAYS_MS = [30_000, 120_000];

export async function runInvestigationOnce(store: Store, client: HolmesClient, owner: string, prepare?: (job: InvestigationJob, owner: string) => Promise<InvestigationJob | null>): Promise<boolean> {
  const job = await store.claim(owner);
  if (!job) return false;
  const controller = new AbortController();
  let checking = false;
  const check = async () => {
    if (!store.canContinueInvestigation || checking) return;
    checking = true;
    try { if (!(await store.canContinueInvestigation(job.taskId))) controller.abort(new Error("HOLMES_INVESTIGATION_INELIGIBLE")); }
    catch { controller.abort(new Error("HOLMES_INVESTIGATION_ELIGIBILITY_UNAVAILABLE")); }
    finally { checking = false; }
  };
  await check();
  const timer = store.canContinueInvestigation ? setInterval(() => { void check(); }, 1000) : undefined;
  try {
    controller.signal.throwIfAborted();
    const prepared = prepare ? await prepare(job, owner) : job;
    if (!prepared) return true;
    if (prepared.workspaceId && (!prepare || !prepared.originProjectId)) throw new Error("HOLMES_WORKLOAD_IDENTIFICATION_REQUIRED");
    await check();
    controller.signal.throwIfAborted();
    const result = await client.investigate(prepared, controller.signal);
    await check();
    controller.signal.throwIfAborted();
    await store.complete(job.outboxId, owner, result, job.evidenceVersion, job.repositoryConfigVersion);
  } catch (error) {
    if (controller.signal.aborted && store.defer) {
      await store.defer(job.outboxId, owner);
      return true;
    }
    const message = error instanceof Error ? error.message : "HOLMES_INVESTIGATION_FAILED";
    if (message === "Investigation outbox lease lost") return true;
    const retryDelay = RETRY_DELAYS_MS[job.attempts - 1];
    try {
      await store.fail(job.outboxId, owner, { code: message.startsWith("HOLMES_") ? message : "HOLMES_INVESTIGATION_FAILED", message: message.startsWith("HOLMES_") ? message : "HolmesGPT investigation failed" }, retryDelay ? new Date(Date.now() + retryDelay) : null);
    } catch (failure) {
      // Another worker may acquire the claim between the model failure and this write.
      if (!(failure instanceof Error) || failure.message !== "Investigation outbox lease lost") throw failure;
    }
  } finally {
    if (timer) clearInterval(timer);
  }
  return true;
}
