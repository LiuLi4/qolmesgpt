import { workloadConflict, workloadPrefix } from "@qolmesgpt/contracts";
import { createHash } from "node:crypto";
import { decryptSecret, type KeyProvider } from "@qolmesgpt/security";
import { parseAllDocuments } from "yaml";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { normalizeGitLabUrl } from "../integrations/gitlab/crypto.js";
import { parseEncryptedSecret } from "../integrations/gitlab/types.js";
import { validBranch } from "../workspace/repositories.js";

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

interface Workload {
  cluster: string; namespace: string; deployment: string; container: string; image: string;
}

function imageRepository(value: string) {
  const image = value.replace(/^(?:docker-pullable|docker|containerd):\/\//, "");
  if (/^sha256:[0-9a-f]{64}$/.test(image)) return image;
  if (!/^(?:[a-z0-9.-]+(?::\d+)?\/)*[a-z0-9][a-z0-9._-]*(?::[\w.-]+)?(?:@sha256:[a-f0-9]{64})?$/.test(image)) return "";
  return image.split("@")[0]!.replace(/:[^/]+$/, "");
}

const envelopeFields = new Set(["log", "logEvidenceJson", "eventId", "evidenceId", "sourceId", "originProjectId", "timestamp", "correlationKey", "traceId", "requestId"]);

function workload(record: unknown): Workload | null {
  const outer = object(record);
  // Only unwrap investigation envelopes. Raw SLS rows often have a "log" or "content"
  // payload of their own; their outer collector tags are the runtime provenance.
  const inner = outer.logEvidenceJson ?? outer.log;
  const envelope = typeof outer.eventId === "string" || typeof outer.evidenceId === "string";
  const f = inner && envelope && Object.keys(outer).every(key => envelopeFields.has(key)) ? object(inner) : outer;
  if (f[workloadConflict]) return null;
  const k8s = object(f.kubernetes);
  function field(tag: string, otel: string, nested: string) {
    const raw = f[workloadPrefix + "LogTags." + tag] ?? f[workloadPrefix + "Contents." + tag] ?? f[`__tag__:_${tag}_`] ?? f[`_${tag}_`] ?? f[otel] ?? k8s[nested] ?? f[tag];
    return typeof raw === "string" && raw.length <= 255 ? raw : "";
  }
  const name = (value: string) => /^[a-z0-9][a-z0-9._-]{0,252}$/.test(value) ? value : "";
  const cluster = name(field("cluster_id", "k8s.cluster.name", "cluster_name"));
  const namespace = name(field("namespace", "k8s.namespace.name", "namespace_name"));
  const pod = name(field("pod_name", "k8s.pod.name", "pod_name"));
  const deployment = name(field("deployment_name", "k8s.deployment.name", "deployment_name")) ||
    pod.replace(/-[a-f0-9]{8,10}-[a-z0-9]{5}$/, "");
  const container = name(field("container_name", "k8s.container.name", "container_name"));
  const image = imageRepository(field("image_name", "container.image.name", "container_image"));
  // A short container, service or component name can occur in many pods on a shared stream.
  if (!(deployment && (container || image)) && !(image && !image.startsWith("sha256:") && image.includes("/"))) return null;
  if (!cluster && !namespace && !deployment.includes("-") && !image.includes("/")) return null;
  return { cluster, namespace, deployment, container, image };
}

/** The database scopes this key to the Workspace and SLS source. Never use application messages as identity. */
export function workloadIdentity(record: unknown): string | null {
  const data = workload(record);
  return data && createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

type CacheDb = Pick<Prisma.TransactionClient, "workloadRepositoryMap">;
// Older scans did not inspect Go module declarations or Kubernetes List manifests.
const matcherVersion = 2;
const cacheLifetimeMs = 24 * 60 * 60_000;
export async function cachedWorkloadOrigin(db: CacheDb, workspaceId: string, sourceId: string, record: unknown): Promise<string | null> {
  const workloadKey = workloadIdentity(record);
  if (!workloadKey) return null;
  const mapping = await db.workloadRepositoryMap.findFirst({
    where: { workspaceId, sourceId, workloadKey, evidence: { path: ["matcherVersion"], equals: matcherVersion }, verifiedAt: { gt: new Date(Date.now() - cacheLifetimeMs) },
      source: { workspaceId }, repository: { active: true, project: { connection: { status: "ACTIVE", OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } } } },
    select: { projectId: true, branch: true, repositoryConfigVersion: true, repository: { select: {
      investigationBranch: true, workspace: { select: { repositoryConfigVersion: true, group: { select: { connectionId: true } } } },
      project: { select: { connectionId: true } },
    } } },
  });
  if (!mapping || mapping.repository.investigationBranch !== mapping.branch ||
      mapping.repositoryConfigVersion !== mapping.repository.workspace.repositoryConfigVersion ||
      mapping.repository.workspace.group.connectionId !== mapping.repository.project.connectionId) return null;
  return mapping.projectId;
}

interface Candidate { projectId: string; investigationBranch: string; project: { externalProjectId: string; pathWithNamespace: string; connectionId: string } }
interface Proof { file: string; rule: "package-and-image" | "package-and-pod" | "deployment-and-container" | "go-module-and-image" | "go-module-and-pod"; commit: string }
const directories = /^(?:k8s|kubernetes|deploy|deployment|deployments|manifests)$/i;
const maxRepos = 30;

function namedImage(image: string) { return image.startsWith("sha256:") ? "" : image.split("/").at(-1) ?? ""; }

function podMatches(data: Workload, slug: string) {
  const container = data.container;
  // A sidecar shares its application's pod. Require the container to agree with the repository.
  return !!container && (slug === container || slug.endsWith("-" + container)) &&
    (data.deployment === slug || data.deployment.startsWith(slug + "-"));
}

function manifestMatches(source: string, data: Workload, file: string): boolean {
  if (!data.container || !data.deployment) return false;
  const documents: unknown[] = file.endsWith(".json") ? [JSON.parse(source)] : parseAllDocuments(source, { schema: "core" }).map(doc => {
    if (doc.errors.length) throw new Error("MANIFEST_UNREADABLE");
    return doc.toJS({ maxAliasCount: 16 });
  });
  const manifests = documents.flatMap(value => {
    const doc = object(value);
    return doc.kind === "List" && doc.apiVersion === "v1" && Array.isArray(doc.items) ? doc.items.map(object) : [doc];
  });
  for (const manifest of manifests) {
    const isWorkload = manifest.apiVersion === "apps/v1" && ["Deployment", "StatefulSet", "DaemonSet"].includes(String(manifest.kind));
    if (!isWorkload && !(manifest.apiVersion === "batch/v1" && manifest.kind === "Job")) continue;
    const meta = object(manifest.metadata);
    if (meta.name !== data.deployment || (meta.namespace && meta.namespace !== data.namespace)) continue;
    const containers = object(object(object(manifest.spec).template).spec).containers;
    if (Array.isArray(containers) && containers.some((c: unknown) => {
      const entry = object(c);
      if (entry.name !== data.container || typeof entry.image !== "string") return false;
      const declaredImage = imageRepository(entry.image);
      if (!declaredImage) return false;
      if (!data.image || data.image.startsWith("sha256:")) return true;
      return declaredImage === data.image;
    })) return true;
  }
  return false;
}

type ReadApi = (endpoint: string) => Promise<{ text: string; nextPage: boolean }>;

/** A single scan pins every allowed file in a project to its selected branch's commit. */
async function inspectCandidate(candidate: Candidate, data: Workload, read: ReadApi, gitlabHost: string): Promise<Proof | null> {
  const project = candidate.project;
  if (!validBranch(candidate.investigationBranch)) throw new Error("INVALID_BRANCH");
  const base = "/projects/" + encodeURIComponent(project.externalProjectId);
  const metadata = JSON.parse((await read(base)).text);
  if (String(metadata.id) !== project.externalProjectId || metadata.path_with_namespace !== project.pathWithNamespace) throw new Error("PROJECT_IDENTITY_CHANGED");
  const branch = JSON.parse((await read(base + "/repository/branches/" + encodeURIComponent(candidate.investigationBranch))).text);
  const commit = branch.commit?.id;
  if (branch.name !== candidate.investigationBranch || typeof commit !== "string" || !/^[a-f0-9]{40,64}$/.test(commit)) throw new Error("BRANCH_UNAVAILABLE");
  const slug = project.pathWithNamespace.split("/").at(-1)!;
  const imageMatch = namedImage(data.image) === slug;
  const podMatch = podMatches(data, slug) && (!namedImage(data.image) || imageMatch);
  const queue = [""];
  let fileCount = 0;
  for (const directory of queue) {
    const listing = await read(base + "/repository/tree?" + new URLSearchParams({ ref: commit, path: directory, per_page: "100" }));
    const entries: unknown = JSON.parse(listing.text);
    if (!Array.isArray(entries) || listing.nextPage || entries.length >= 100) throw new Error("TREE_LIMIT");
    for (const entry of entries) {
      const { type, name, path, mode } = object(entry);
      if (typeof name !== "string" || typeof path !== "string" || path !== (directory ? directory + "/" : "") + name ||
          !/^[\w.-]+$/.test(name) || name === "." || name === "..") continue;
      if (type === "tree" && ((!directory && directories.test(name)) || (directory && directory.split("/").length < 3))) {
        if (queue.length >= 8) throw new Error("TREE_LIMIT");
        queue.push(path);
        continue;
      }
      if (type !== "blob" || mode === "120000") continue;
      const pkg = path === "package.json" && (imageMatch || podMatch);
      const goModule = path === "go.mod" && (imageMatch || podMatch);
      const manifest = (directory || /deploy|statefulset|daemonset|worker|manifest/i.test(name)) && /\.ya?ml$|\.json$/i.test(name) && !/secret|configmap|lock/i.test(name);
      if (!pkg && !goModule && !manifest) continue;
      if (++fileCount > 16) throw new Error("FILE_LIMIT");
      const raw = await read(base + "/repository/files/" + encodeURIComponent(path) + "/raw?ref=" + commit);
      if (pkg) {
        const declared = JSON.parse(raw.text).name;
        const scoped = typeof declared === "string" && /^@([\w.-]+)\/([\w.-]+)$/.exec(declared);
        if (declared === slug || (scoped && (scoped[2] === slug || scoped[1] + "-" + scoped[2] === slug))) {
          return { file: path, rule: imageMatch ? "package-and-image" : "package-and-pod", commit };
        }
      } else if (goModule) {
        const module = /^module[ \t]+["`]?([^"\s`]+)["`]?[ \t]*(?:\/\/[^\n]*)?$/m.exec(raw.text)?.[1]?.replace(/\.git$/, "");
        if (module === gitlabHost + "/" + project.pathWithNamespace)
          return { file: path, rule: imageMatch ? "go-module-and-image" : "go-module-and-pod", commit };
      } else if (manifestMatches(raw.text, data, path)) {
        return { file: path, rule: "deployment-and-container", commit };
      }
    }
  }
  return null;
}

function repositoryReader(instanceUrl: string, headers: HeadersInit, signal: AbortSignal): ReadApi {
  const base = normalizeGitLabUrl(instanceUrl) + "/api/v4";
  let remaining = 200;
  return async (endpoint) => {
    if (--remaining < 0) throw new Error("READ_LIMIT");
    const response = await fetch(base + endpoint, { headers, redirect: "error", signal });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error("GITLAB_UNAVAILABLE");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > 512 * 1024) { await reader.cancel(); throw new Error("RESPONSE_LIMIT"); }
      chunks.push(chunk.value);
    }
    return { text: Buffer.concat(chunks).toString("utf8"), nextPage: Boolean(response.headers.get("x-next-page")) };
  };
}

export async function resolveWorkloadOrigin(prisma: PrismaClient, keys: KeyProvider, workspaceId: string, sourceId: string, record: unknown, onUnresolved?: (reason: string) => void): Promise<string | null> {
  const unresolved = (reason: string) => { onUnresolved?.(reason); return null; };
  const data = workload(record);
  const workloadKey = workloadIdentity(record);
  if (!data || !workloadKey) return unresolved(object(record)[workloadConflict] ? "METADATA_CONFLICT" : "METADATA_MISSING");
  const existing = await cachedWorkloadOrigin(prisma, workspaceId, sourceId, record);
  if (existing) return existing;
  const source = await prisma.dataSourceConnection.findFirst({
    where: { id: sourceId, workspaceId },
    select: { workspace: { select: { repositoryConfigVersion: true, group: { select: { connection: true } }, repositories: {
      where: { active: true }, take: maxRepos + 1, select: { projectId: true, investigationBranch: true, project: {
        select: { externalProjectId: true, pathWithNamespace: true, connectionId: true },
      } },
    } } } },
  });
  const workspace = source?.workspace;
  if (!workspace || !workspace.repositories.length || workspace.repositories.length > maxRepos) return unresolved("REPOSITORY_SCOPE_UNAVAILABLE");
  const connection = workspace.group.connection;
  if (connection.status !== "ACTIVE" || (connection.expiresAt && connection.expiresAt <= new Date()) ||
      workspace.repositories.some(r => r.project.connectionId !== connection.id)) return unresolved("CONNECTION_UNAVAILABLE");
  const matches: { candidate: Candidate; proof: Proof }[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const token = decryptSecret(parseEncryptedSecret(connection.accessTokenCiphertext), keys);
    const headers: HeadersInit = connection.authType === "PAT" ? { "PRIVATE-TOKEN": token } : { Authorization: "Bearer " + token };
    const read = repositoryReader(connection.instanceUrl, headers, controller.signal);
    const gitlabHost = new URL(connection.instanceUrl).host;
    for (let i = 0; i < workspace.repositories.length; i += 4) {
      await Promise.all(workspace.repositories.slice(i, i + 4).map(async candidate => {
        const proof = await inspectCandidate(candidate, data, read, gitlabHost);
        if (proof) matches.push({ candidate, proof });
      }));
      if (matches.length > 1) return unresolved("MULTIPLE_MATCHES");
    }
  } catch (error) {
    // An inaccessible or incomplete candidate might have contained conflicting evidence.
    const code = error instanceof Error ? error.message : "";
    return unresolved(["TREE_LIMIT", "FILE_LIMIT", "READ_LIMIT", "RESPONSE_LIMIT", "MANIFEST_UNREADABLE", "GITLAB_UNAVAILABLE"].includes(code) ? code : "REPOSITORY_SCAN_INCOMPLETE");
  } finally { clearTimeout(timer); controller.abort(); }
  if (matches.length !== 1) return unresolved("NO_REPOSITORY_PROOF");
  const { candidate, proof } = matches[0]!;
  const otherClaim = workspace.repositories.some(r => {
    const slug = r.project.pathWithNamespace.split("/").at(-1)!;
    return r.projectId !== candidate.projectId && (slug === namedImage(data.image) || podMatches(data, slug));
  });
  if (otherClaim) return unresolved("MULTIPLE_MATCHES");
  const key = { workspaceId, sourceId, workloadKey };
  const values = { projectId: candidate.projectId, branch: candidate.investigationBranch, repositoryConfigVersion: workspace.repositoryConfigVersion,
    verifiedAt: new Date(), evidence: { matcherVersion, ...proof, workload: { ...data } } };
  return prisma.$transaction(async tx => {
    // Configuration writes lock this same row before changing membership. An older scan
    // must never replace evidence already verified against a newer candidate set.
    const [current] = await tx.$queryRaw<{ repositoryConfigVersion: number }[]>
      `SELECT "repositoryConfigVersion" FROM "GroupWorkspace" WHERE id = ${workspaceId}::uuid FOR SHARE`;
    if (current?.repositoryConfigVersion !== workspace.repositoryConfigVersion) return null;
    await tx.workloadRepositoryMap.upsert({ where: { workspaceId_sourceId_workloadKey: key }, create: { ...key, ...values }, update: values });
    return cachedWorkloadOrigin(tx, workspaceId, sourceId, record);
  });
}
