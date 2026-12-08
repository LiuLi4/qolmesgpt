import type { GitLabApi } from "../integrations/gitlab/types.js";
import { snapshotRepository } from "./repositories.js";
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
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      api.getProject!(projectId),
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
  const openSnapshot = (job: InvestigationJob) => async (repo: NonNullable<InvestigationJob["repositories"]>[number], jobDeadline = Infinity) => {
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
    return snapshotRepository(root, { projectId: repo.id, projectPath: repo.projectPath, branch: repo.branch, remoteUrl: project.remoteUrl ?? `${project.webUrl}.git`, instanceUrl: link.project.connection.instanceUrl, token, deadline });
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
  return { prepare, store, toolsFor: (job: InvestigationJob) => createInvestigationTools(job, sources), close: () => prisma.$disconnect() };
}
