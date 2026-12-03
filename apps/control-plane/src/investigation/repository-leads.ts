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
