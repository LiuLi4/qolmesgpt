/** Match only saved projects. A short name shared by two groups cannot identify a repository. */
export function repositoryAliases(projects: readonly { id: string; projectPath: string }[]) {
  const counts = new Map<string, number>();
  for (const project of projects) {
    const name = project.projectPath.split("/").at(-1)!;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const aliases = new Map<string, string>();
  for (const project of projects) {
    const path = project.projectPath;
    if (!/^[\w.-]+(?:\/[\w.-]+)+$/.test(path) || path.length > 255) continue;
    aliases.set(path, project.id);
    const name = path.split("/").at(-1)!;
    if (counts.get(name) === 1 && name.length >= 3) aliases.set(name, project.id);
  }
  return aliases;
}

export function referencedProjects(text: string, aliases: ReadonlyMap<string, string>): Set<string> {
  const found = new Set<string>();
  // Normalize conventional Git URLs and service URLs locally. No URLs are fetched.
  for (const match of text.matchAll(/[\w.-]+(?:\/[\w.-]+)*/g)) {
    const token = match[0].replace(/\.git$/, "").replace(/[.]$/, "");
    const [host, ...path] = token.split("/");
    const isUrl = /(?:https?|grpc|ssh):\/\/$/i.test(text.slice(Math.max(0, match.index - 9), match.index));
    const fullPath = path.join("/");
    // A filename or variable named "api" is common. Accept a simple name in a structured field,
    // service URL, or explicit dependency declaration; accept full GitLab project paths directly.
    const explicit = text.trim() === token || /(?:upstream|downstream|depend(?:ency|s on)|calls?|service|host|endpoint|上游|下游|调用|依赖)\s*["']?\s*[:=]?\s*["']?\s*$/i.test(text.slice(Math.max(0, match.index - 80), match.index));
    let project: string | undefined;
    if (token.includes("/") || explicit || isUrl || token.includes("-")) project = aliases.get(token);
    if (!project && isUrl && fullPath.includes("/")) project = aliases.get(fullPath);
    if (!project && isUrl) project = aliases.get(host!.split(".")[0]!);
    if (project) found.add(project);
  }
  return found;
}

/** Recognize runtime relationship candidates only in call sites and explicit configuration. */
export function serviceReferenceKind(text: string): "http" | "grpc" | "mq" | undefined {
  if (/^\s*(?:\/\/|#|\*|<!--)/.test(text)) return;
  if (/\b(?:grpc\.Dial(?:Context)?|grpc\.NewClient)\s*\(|\bgrpc:\/\//i.test(text)) return "grpc";
  if (/\b(?:\w*topic\w*|consumer[_-]?group)\s*["']?\s*[:=]|\b(?:publish|subscribe|produce)\s*\(/i.test(text)) return "mq";
  if (/(?:@FeignClient\s*\(|\b(?:fetch|axios\.create|SetBaseURL|NewRequest(?:WithContext)?)\s*\(|\b[\w.-]*(?:upstream|downstream|endpoint|service[_-]?url|base[_-]?url|target[_-]?host)[\w.-]*\s*["']?\s*[:=])/i.test(text)) return "http";
}

/** A Go pseudo-version identifies a revision. Other version forms do not establish a commit. */
export function goModulePins(manifest: string, host: string, aliases: ReadonlyMap<string, string>) {
  const pins = new Map<string, { revision: string; location: string }>();
  const lines = manifest.split(/\r?\n/).map(line => line.replace(/\s*\/\/.*$/, "").trim());
  // Replacements can select local code or even a different module at build time.
  if (lines.some(line => /^replace\b/.test(line))) return pins;
  let required = false;
  for (const [i, line] of lines.entries()) {
    if (/^require\s*\($/.test(line)) { required = true; continue; }
    if (line === ")") { required = false; continue; }
    if (!required && !/^require\s/.test(line)) continue;
    const [path, version] = line.replace(/^require\s+/, "").split(/\s+/);
    if (!path?.startsWith(host + "/") || !version) continue;
    const sha = /^v\d+\.\d+\.\d+-[\w.+-]*\d{14}-([a-f0-9]{12})(?:\+incompatible)?$/.exec(version)?.[1];
    const repoPath = path.slice(host.length + 1).replace(/\/v(?:[2-9]|[1-9]\d+)$/, "").replace(/\.git$/, "");
    const project = repoPath.includes("/") && aliases.get(repoPath);
    if (sha && project && pins.size < 30) pins.set(project, { revision: sha, location: `go.mod:${i + 1}` });
  }
  return pins;
}
