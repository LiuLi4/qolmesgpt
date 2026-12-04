import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { devNull } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { safeWorkspacePath } from "../workspace/group.js";
import { inspectSource, type SourceFact } from "./source-structure.js";
import { goModulePins, referencedProjects } from "./repository-leads.js";
import { validBranch } from "../workspace/repositories.js";

const exec = promisify(execFile);
export interface RepositoryVersion {
  projectId: string; projectPath: string; branch: string; commitSha: string | null;
  reason?: string;
  diagnosticMatches?: { evidenceId: string; locations: string[]; externalResult?: boolean }[];
  readAt: string; status: "READ" | "FAILED"; errorCode?: string;
}
export interface RepositorySnapshot {
  version: RepositoryVersion;
  search(terms: readonly string[]): Promise<string[]>;
  dependencyPins?(aliases: ReadonlyMap<string, string>): Promise<ReturnType<typeof goModulePins>>;
  structure?(terms: readonly string[], definitions: boolean): Promise<(SourceFact & { file: string })[]>;
  references?(aliases: ReadonlyMap<string, string>, onPartial?: () => void): Promise<{ projectId: string; location: string }[]>;
  close(): Promise<void>;
}

/** A per-investigation bare repository: neither developer edits nor repair checkouts are touched. */
export async function snapshotRepository(root: string, input: { projectId: string; projectPath: string; branch: string; remoteUrl: string; instanceUrl: string; token: string; deadline?: number }): Promise<RepositorySnapshot> {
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
    await run(["fetch", "--quiet", "--depth=1", "--no-tags", input.remoteUrl, `refs/heads/${input.branch}`]);
    const commitSha = (await run(["rev-parse", "--verify", "FETCH_HEAD^{commit}"])).trim();
    if (!/^[a-f0-9]{40,64}$/.test(commitSha)) throw new Error("INVALID_REPOSITORY_COMMIT");
    return {
      version: { projectId: input.projectId, projectPath: input.projectPath, branch: input.branch, commitSha, readAt: new Date().toISOString(), status: "READ" },
      search: async (terms) => {
        if (!terms.length) return [];
        const args = ["grep", "-n", "-I", "-F", ...terms.slice(0, 6).flatMap((t) => ["-e", t]), commitSha, "--", "*.ts", "*.tsx", "*.js", "*.py", "*.go", "*.java", ":(exclude)*test*", ":(exclude)*lock*", ":(exclude)*config*", ":(exclude)*secret*"];
        let output = "";
        try { output = await run(args); } catch (error) { if ((error as { code?: number }).code !== 1) throw new Error("REPOSITORY_SEARCH_FAILED"); }
        return [...new Set(output.split("\n").flatMap((line) => { const m = /^[a-f0-9]+:([^:]+):(\d+):/.exec(line); return m ? [`${m[1]}:${m[2]}`] : []; }))].slice(0, 60);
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
          if (!files.has(file) && files.size < 8) files.set(file, []);
          const hits = files.get(file);
          if (hits && hits.length < 40) hits.push({ line: Number(match[2]), term: match[3]! });
        }
        const facts: (SourceFact & { file: string })[] = [];
        for (const [file, hits] of files) {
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
        const found = new Map<string, string>();
        for (const line of output.split("\n")) {
          const match = /^[a-f0-9]+:([^:]+):(\d+):(.*)$/.exec(line);
          if (!match) continue;
          for (const projectId of referencedProjects(match[3]!, aliases)) {
            if (!found.has(projectId)) found.set(projectId, `${match[1]}:${match[2]}`);
          }
        }
        return [...found].map(([projectId, location]) => ({ projectId, location }));
      },
      close: () => rm(path, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(path, { recursive: true, force: true });
    if (error instanceof Error && ["REPOSITORY_SNAPSHOT_TIMEOUT", "INVALID_REPOSITORY_COMMIT"].includes(error.message)) throw error;
    throw new Error("REPOSITORY_FETCH_FAILED");
  }
}
