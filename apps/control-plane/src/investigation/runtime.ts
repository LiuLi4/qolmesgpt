import type { GitLabApi } from "../integrations/gitlab/types.js";
import { snapshotRepository, type RepositoryVersion } from "./repositories.js";
import { gitBeakerApiFactory } from "../integrations/gitlab/gitbeaker.js";
import { parseEncryptedSecret } from "../integrations/gitlab/types.js";
import { fileURLToPath } from "node:url";
import { decryptSecret, loadCredentialKey } from "@qolmesgpt/security";
import { PrismaSlsDetectionStore } from "../detection/prisma.js";
import { resolveWorkloadOrigin } from "./workload-origin.js";
import { createInvestigationTools } from "./agent-tools.js";
import { prepareInvestigation } from "./context.js";
import type { InvestigationJob } from "./prisma.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { PrismaInvestigationStore } from "./prisma.js";

/** Bound SDK rate-limit/backoff waits as well as its underlying request timeout. */
export async function readInvestigationProject(api: GitLabApi, projectId: string, timeoutMs = 10_000) {
  return withinRepositoryBudget(api.getProject!(projectId), timeoutMs);
}

async function withinRepositoryBudget<T>(work: Promise<T>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("REPOSITORY_API_TIMEOUT")), timeoutMs); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

export async function createInvestigationRuntime(claimTaskId?: string) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const schema = new URL(connectionString).searchParams.get("schema") ?? undefined;
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }, { schema }) });
  const { keys } = await loadCredentialKey();
  const sources = new PrismaSlsDetectionStore(prisma, keys);
  const root = process.env.QOLMESGPT_WORKSPACE_ROOT ?? fileURLToPath(new URL("../../../web/.qolmesgpt-workspaces/", import.meta.url));
  const openSnapshot = (job: InvestigationJob) => async (repo: NonNullable<InvestigationJob["repositories"]>[number], jobDeadline = Infinity, revision?: string) => {
    const deadline = Math.min(jobDeadline, Date.now() + 20_000);
    if (!job.workspaceId || !repo.branch) throw new Error("REPOSITORY_CONFIGURATION_MISSING");
    const link = await prisma.workspaceRepository.findFirst({ where: { workspaceId: job.workspaceId, projectId: repo.id, active: true }, include: { project: { include: { connection: true } }, workspace: { include: { group: true } } } });
    if (!link || link.project.connectionId !== link.workspace.group.connectionId || link.project.connection.status !== "ACTIVE" || (link.project.connection.expiresAt && link.project.connection.expiresAt <= new Date())) throw new Error("REPOSITORY_ACCESS_UNAVAILABLE");
    if (link.investigationBranch !== repo.branch) throw new Error("REPOSITORY_CONFIGURATION_MISSING");
    const token = decryptSecret(parseEncryptedSecret(link.project.connection.accessTokenCiphertext), keys);
    const api = gitBeakerApiFactory.create(link.project.connection.instanceUrl, token, { queryTimeout: 10_000 });
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("REPOSITORY_BUDGET_EXCEEDED");
    const project = await readInvestigationProject(api, link.project.externalProjectId, Math.min(10_000, remaining));
    if (project.pathWithNamespace !== repo.projectPath) throw new Error("REPOSITORY_IDENTITY_CHANGED");
    let resolvedRevision: string | undefined;
    const resolutionBudget = Math.min(3_000, deadline - Date.now());
    if (revision && revision.length < 40 && api.getCommitSha && resolutionBudget > 0) {
      try { resolvedRevision = await withinRepositoryBudget(api.getCommitSha(link.project.externalProjectId, revision), resolutionBudget); }
      catch { /* The snapshot records the actual branch SHA if the declared pin cannot be read. */ }
    }
    return snapshotRepository(root, { projectId: repo.id, projectPath: repo.projectPath, branch: repo.branch, remoteUrl: project.remoteUrl ?? `${project.webUrl}.git`, instanceUrl: link.project.connection.instanceUrl, token, deadline, revision, resolvedRevision });
  };
  const store = new PrismaInvestigationStore(prisma, claimTaskId);
  async function prepare(job: InvestigationJob, owner: string) {
    if (job.workspaceId) {
      if (!job.triggerSourceId) throw new Error("Workspace investigation source missing");
      let reason: string | undefined;
      const projectId = await resolveWorkloadOrigin(prisma, keys, job.workspaceId, job.triggerSourceId, job.errorEvidence, code => { reason = code; });
      const identified = await store.recordOrigin(job, owner, projectId, reason);
      if (!identified) return null;
      job = identified;
    }
    return prepareInvestigation(job, sources, root, undefined, job.workspaceId ? openSnapshot(job) : undefined);
  }
  function toolsFor(job: InvestigationJob & { repositoryVersions?: readonly RepositoryVersion[] }) {
    return createInvestigationTools(job, sources, undefined, async (projectId, marker, signal) => {
      const repo = job.repositories?.find(item => item.id === projectId);
      const expected = job.repositoryVersions?.find(item => item.projectId === projectId && item.status === "READ")?.commitSha;
      if (!repo || !expected) return { status: "code_unavailable", projectId, marker };
      signal.throwIfAborted();
      const snapshot = await openSnapshot(job)(repo, Date.now() + 8_000, expected);
      try {
        signal.throwIfAborted();
        if (snapshot.version.commitSha !== expected) return { status: "recorded_commit_unavailable", projectId, marker, commitSha: expected };
        const locations = (await snapshot.search([marker])).slice(0, 24);
        const conditions = [];
        let remaining = 8_000;
        for (const condition of await snapshot.structure?.([marker], false) ?? []) {
          const length = JSON.stringify(condition).length;
          if (length > remaining) continue;
          conditions.push(condition);
          remaining -= length;
        }
        signal.throwIfAborted();
        return { status: locations.length ? "matched" : "no_match", projectId, marker, commitSha: expected, locations, conditions };
      } finally { await snapshot.close(); }
    });
  }
  return { prepare, store, toolsFor, close: () => prisma.$disconnect() };
}
