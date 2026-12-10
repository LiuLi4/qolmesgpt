import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { devNull } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { safeWorkspacePath } from "../workspace/group.js";
import { inspectSource, type SourceFact } from "./source-structure.js";
import { goModulePins, referencedProjects, serviceReferenceKind } from "./repository-leads.js";
import { validBranch } from "../workspace/repositories.js";

const exec = promisify(execFile);
export interface RepositoryVersion {
  projectId: string; projectPath: string; branch: string; commitSha: string | null;
  reason?: string;
  diagnosticMatches?: { evidenceId: string; locations: string[]; externalResult?: boolean }[];
  serviceReferences?: ServiceReference[];
  declaredRevision?: string;
  revisionStatus?: "matched" | "branch_fallback";
  readAt: string; status: "READ" | "FAILED"; errorCode?: string;
}
type ServiceReference = { projectId: string; location: string; kind?: ReturnType<typeof serviceReferenceKind> };
const NON_SOURCE_DIR = /(?:^|\/)(?:ci|scripts?|docs?|testdata|vendor|node_modules|\.github|\.gitlab|deploy|helm|charts|migrations?)\//i;
const NON_SOURCE_EXT = /\.(?:md|rst|adoc|ya?ml|json|lock|sum|toml|mod|txt|xml|properties|conf|ini|cfg)$/i;
const NON_SOURCE_NAME = /^(?:Dockerfile|Makefile|Jenkinsfile)$/i;
const SOURCE_ROOT = /^(?:internal|src|lib|app|apps|pkg|service|services|handlers?|domain|core|server|api)\//i;

/** A literal error code is far stronger evidence than a service name that also appears in build files. */
function termWeight(term: string): number {
  if (/^[A-Z][A-Z0-9_.:-]{3,}$/.test(term)) return 40;
  if (!/\s/.test(term) && /^[A-Za-z][A-Za-z0-9_.:-]*[._:][A-Za-z0-9_.:-]*$/.test(term)) return 30;
  if (/^[A-Za-z][A-Za-z0-9_:-]{5,}$/.test(term) && /[A-Z0-9_]/.test(term.slice(1))) return 20;
  return 0;
}

function pathWeight(file: string): number {
  if (SOURCE_ROOT.test(file)) return 12;
  if (/^cmd\//i.test(file)) return 6;
  return 0;
}

function isSourcePath(file: string): boolean {
  const name = file.split("/").at(-1) ?? "";
  return !NON_SOURCE_DIR.test(file) && !NON_SOURCE_EXT.test(name) && !NON_SOURCE_NAME.test(name);
}

/** Rank and dedupe grep hits so the most diagnostic locations survive the bounded evidence pack. */
export function rankSearchLocations(output: string, terms: readonly string[], limit = 60): string[] {
  const weighted = terms.map((term) => ({ term, score: termWeight(term) }));
  const rows: { location: string; score: number; specific: boolean }[] = [];
  for (const line of output.split("\n")) {
    const match = /^[a-f0-9]+:([^:]+):(\d+):(.*)$/.exec(line);
    if (!match) continue;
    const file = match[1]!;
    if (!isSourcePath(file)) continue;
    const content = match[3]!;
    const matched = weighted.filter((entry) => content.includes(entry.term));
    rows.push({
      location: `${file}:${Number(match[2])}`,
      score: pathWeight(file) + matched.reduce((sum, entry) => sum + entry.score, 0),
      specific: matched.some((entry) => entry.score >= 20),
    });
  }
  // Only prefer specific-term hits when they exist in this repository; a dependency may name the error
  // in its logs without containing the literal, and its generic-term matches are still the best lead.
  const hasSpecific = rows.some((row) => row.specific);
  const best = new Map<string, number>();
  for (const row of rows) {
    if (hasSpecific && !row.specific) continue;
    if (!best.has(row.location) || row.score > best.get(row.location)!) best.set(row.location, row.score);
  }
  return [...best].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, Math.max(0, limit)).map(([location]) => location);
}

export interface RepositorySnapshot {
  version: RepositoryVersion;
  search(terms: readonly string[]): Promise<string[]>;
  dependencyPins?(aliases: ReadonlyMap<string, string>): Promise<ReturnType<typeof goModulePins>>;
  structure?(terms: readonly string[], definitions: boolean): Promise<(SourceFact & { file: string })[]>;
  references?(aliases: ReadonlyMap<string, string>, onPartial?: () => void): Promise<ServiceReference[]>;
  close(): Promise<void>;
}

/** A per-investigation bare repository: neither developer edits nor repair checkouts are touched. */
export async function snapshotRepository(root: string, input: { projectId: string; projectPath: string; branch: string; remoteUrl: string; instanceUrl: string; token: string; deadline?: number; revision?: string; resolvedRevision?: string }): Promise<RepositorySnapshot> {
  const deadline = input.deadline ?? Date.now() + 20_000;
  if (!validBranch(input.branch)) throw new Error("INVALID_INVESTIGATION_BRANCH");
  const url = new URL(input.remoteUrl); const origin = new URL(input.instanceUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.origin !== origin.origin || url.username || url.password || url.search || url.hash) throw new Error("INVALID_REPOSITORY_ORIGIN");
  const base = await safeWorkspacePath(root, ".investigation-snapshots");
  await mkdir(base, { recursive: true });
  const path = await mkdtemp(resolve(base, "snapshot-"));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_SYSTEM: devNull, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_COUNT: "4", GIT_CONFIG_KEY_0: `http.${url.origin}/.extraHeader`, GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`oauth2:${input.token}`).toString("base64")}`, GIT_CONFIG_KEY_1: "http.followRedirects", GIT_CONFIG_VALUE_1: "false", GIT_CONFIG_KEY_2: "core.hooksPath", GIT_CONFIG_VALUE_2: devNull, GIT_CONFIG_KEY_3: "protocol.file.allow", GIT_CONFIG_VALUE_3: "never" };
  const run = async (args: string[]) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("REPOSITORY_SNAPSHOT_TIMEOUT");
    return (await exec("git", args, { cwd: path, env, timeout: Math.min(20_000, remaining), maxBuffer: 256_000 })).stdout;
  };
  try {
    await run(["init", "--bare", "--quiet"]);
    const fetchRef = async (ref: string) => {
      await run(["fetch", "--quiet", "--depth=1", "--no-tags", input.remoteUrl, ref]);
      return (await run(["rev-parse", "--verify", "FETCH_HEAD^{commit}"])).trim();
    };
    const revision = input.revision && /^[a-f0-9]{12,64}$/.test(input.revision) ? input.revision : undefined;
    let pinnedCommit: string | undefined;
    const commitRef = input.resolvedRevision ?? revision;
    if (revision && commitRef?.startsWith(revision) && /^[a-f0-9]{40,64}$/.test(commitRef)) {
      try {
        const fetched = await fetchRef(commitRef);
        if (fetched === commitRef) pinnedCommit = fetched;
      } catch { /* The server may require a full advertised object ID. */ }
    }
    const commitSha = pinnedCommit ?? await fetchRef(`refs/heads/${input.branch}`);
    if (!/^[a-f0-9]{40,64}$/.test(commitSha)) throw new Error("INVALID_REPOSITORY_COMMIT");
    return {
      version: { projectId: input.projectId, projectPath: input.projectPath, branch: input.branch, commitSha, readAt: new Date().toISOString(), status: "READ",
        ...(revision ? { declaredRevision: revision, revisionStatus: commitSha.startsWith(revision) ? "matched" : "branch_fallback" } : {}) },
      search: async (terms) => {
        if (!terms.length) return [];
        const args = ["grep", "-n", "-I", "-F", ...terms.slice(0, 6).flatMap((t) => ["-e", t]), commitSha, "--", "*.ts", "*.tsx", "*.js", "*.py", "*.go", "*.java", ":(exclude)*test*", ":(exclude)*lock*", ":(exclude)*config*", ":(exclude)*secret*"];
        let output = "";
        try { output = await run(args); } catch (error) { if ((error as { code?: number }).code !== 1) throw new Error("REPOSITORY_SEARCH_FAILED"); }
        return rankSearchLocations(output, terms.slice(0, 6), 60);
      },
      dependencyPins: async aliases => {
        const files = (await run(["ls-tree", "--name-only", commitSha, "--", "go.mod", "go.work"])).trim().split("\n");
        if (!files.includes("go.mod") || files.includes("go.work") || Number(await run(["cat-file", "-s", commitSha + ":go.mod"])) > 100_000) return new Map();
        return goModulePins(await run(["cat-file", "blob", commitSha + ":go.mod"]), origin.host, aliases);
      },
      structure: async (terms, definitions) => {
        const needles = [...new Set(terms)].filter(term => term.length >= 4 && term.length <= 100 && !/[\r\n\0]/.test(term)).slice(0, 12);
        if (!needles.length) return [];
        const paths = ["*.ts", "*.tsx", "*.js", "*.py", "*.go", "*.java", ":(exclude,icase)*config*", ":(exclude,icase)*secret*", ":(exclude)*lock*", ":(exclude)*vendor/*", ":(exclude)*node_modules/*"];
        if (definitions) paths.push(":(exclude,icase)*test*", ":(exclude)*.spec.*");
        let output: string;
        try { output = await run(["grep", "-n", "-I", "-o", "-F", ...needles.flatMap(term => ["-e", term]), commitSha, "--", ...paths]); }
        catch (error) {
          if ((error as { code?: number }).code === 1) return [];
          throw new Error("REPOSITORY_SEARCH_FAILED");
        }
        const files = new Map<string, { line: number; term: string }[]>();
        for (const row of output.split("\n")) {
          const match = /^[a-f0-9]+:([\w./-]+):(\d+):(.+)$/.exec(row);
          if (!match || !needles.includes(match[3]!)) continue;
          const file = match[1]!;
          if (!files.has(file) && isSourcePath(file)) files.set(file, []);
          const hits = files.get(file);
          if (hits && hits.length < 40) hits.push({ line: Number(match[2]), term: match[3]! });
        }
        const facts: (SourceFact & { file: string })[] = [];
        const ranked = [...files].sort(([file, hits], [other, otherHits]) =>
          pathWeight(other) + Math.max(...otherHits.map(hit => termWeight(hit.term))) -
          pathWeight(file) - Math.max(...hits.map(hit => termWeight(hit.term)))).slice(0, 8);
        for (const [file, hits] of ranked) {
          if (Date.now() >= deadline) throw new Error("REPOSITORY_SNAPSHOT_TIMEOUT");
          const blob = commitSha + ":" + file;
          if (Number(await run(["cat-file", "-s", blob])) > 240_000) continue;
          const source = await run(["cat-file", "blob", blob]);
          const found = await inspectSource(file, source, hits, definitions, Math.min(deadline, Date.now() + 700));
          for (const fact of found) if (facts.length < 16) facts.push({ file, ...fact });
        }
        return facts;
      },
      references: async (aliases, onPartial) => {
        if (!aliases.size) return [];
        const paths = ["*.ts", "*.tsx", "*.js", "*.py", "*.go", "*.java", "*.md", "*.rst", "*.adoc", "README*", "*.yaml", "*.yml", "*.toml", "*.json", "*.conf", "*.properties", "*.env.example", ":(exclude)*secret*", ":(exclude)*lock*", ":(exclude)*vendor/*", ":(exclude)*node_modules/*"];
        let output: string;
        try { output = await run(["grep", "-n", "-I", "-F", ...[...aliases.keys()].flatMap((name) => ["-e", name]), commitSha, "--", ...paths]); }
        catch (error) {
          const failure = error as { code?: number | string; stdout?: string };
          if (failure.code === 1) return [];
          if (failure.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || typeof failure.stdout !== "string") throw new Error("REPOSITORY_SEARCH_FAILED");
          // Consume only complete lines from the capped stdout. Never return source text.
          onPartial?.();
          output = failure.stdout.slice(0, Math.max(0, failure.stdout.lastIndexOf("\n")));
        }
        const found = new Map<string, ServiceReference>();
        for (const line of output.split("\n")) {
          const match = /^[a-f0-9]+:([^:]+):(\d+):(.*)$/.exec(line);
          if (!match) continue;
          const file = match[1]!;
          const kind = /\.(?:md|rst|adoc)$|(?:^|\/)README/i.test(file) ? undefined : serviceReferenceKind(match[3]!);
          for (const projectId of referencedProjects(match[3]!, aliases)) {
            if (!found.has(projectId) || (kind && !found.get(projectId)?.kind))
              found.set(projectId, { projectId, location: `${file}:${match[2]}`, ...(kind ? { kind } : {}) });
          }
        }
        return [...found.values()];
      },
      close: () => rm(path, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(path, { recursive: true, force: true });
    if (error instanceof Error && ["REPOSITORY_SNAPSHOT_TIMEOUT", "INVALID_REPOSITORY_COMMIT"].includes(error.message)) throw error;
    throw new Error("REPOSITORY_FETCH_FAILED");
  }
}
