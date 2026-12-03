import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { serializeEncryptedSecret, type SecretCipher } from "../gitlab/types.js";
import { slsDirectoryFactory, type SlsDirectoryFactory } from "./client.js";
import { slsProjectSettings, validLogstore } from "./config.js";
import { lockWorkspace, uuid, SlsRequestError, workspaceScope } from "./scope.js";

type Database = PrismaClient | Prisma.TransactionClient;
type Input = Record<string, unknown>;
interface Credentials { accessKeyId: string; accessKeySecret: string; securityToken?: string }
type Directory = ReturnType<SlsDirectoryFactory["create"]>;
const connectionSelect = { id: true, endpoint: true, project: true } as const;
const sourceSelect = { id: true, boundProjectId: true, status: true, configJson: true } as const;
type Source = Prisma.DataSourceConnectionGetPayload<{ select: typeof sourceSelect }>;

function object(value: unknown): Input {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Input : {};
}

function sourceSummary(source: Source) {
  const config = object(source.configJson);
  return { id: source.id, endpoint: String(config.endpoint ?? ""), project: String(config.project ?? ""), logstore: String(config.logstore ?? ""), status: source.status };
}

export function slsCredentials(input: Input): Credentials {
  const { accessKeyId, accessKeySecret, securityToken } = input;
  if (typeof accessKeyId !== "string" || !accessKeyId.trim() || accessKeyId.length > 512 ||
      typeof accessKeySecret !== "string" || !accessKeySecret.trim() || accessKeySecret.length > 2048 ||
      (securityToken !== undefined && (typeof securityToken !== "string" || !securityToken.trim() || securityToken.length > 16384))) {
    throw new SlsRequestError(400, "请提供完整的 SLS 凭据，或在服务端配置访问密钥");
  }
  return { accessKeyId, accessKeySecret, ...(securityToken ? { securityToken } : {}) };
}

function sameCredentials(a: Credentials, b: Credentials) {
  return a.accessKeyId === b.accessKeyId && a.accessKeySecret === b.accessKeySecret && a.securityToken === b.securityToken;
}

async function repoScope(db: Database, workspaceId: string, connectionId: string, projectId: string) {
  const member = await db.workspaceRepository.findFirst({ where: { workspaceId, projectId, active: true, project: { connectionId } }, select: { projectId: true } });
  if (!member) throw new SlsRequestError(404, "当前 Workspace 未保存此仓库");
}

async function projectStreams(db: Database, workspaceId: string, project: string, names: string[]) {
  if (!names.length) return [];
  return db.dataSourceConnection.findMany({
    where: { workspaceId, type: "ALIYUN_SLS", AND: [
      { configJson: { path: ["project"], equals: project } },
      { OR: names.map(name => ({ configJson: { path: ["logstore"], equals: name } })) },
    ] }, select: sourceSelect,
  });
}

function existingBindings(sources: Source[], projectId: string) {
  const bindings = new Map<string, Source>();
  const unclaimed = new Set<string>();
  for (const source of sources) {
    if (!source.boundProjectId) {
      unclaimed.add(sourceSummary(source).logstore);
      continue;
    }
    if (source.boundProjectId !== projectId) throw new SlsRequestError(409, "此日志流已绑定其他仓库");
    bindings.set(sourceSummary(source).logstore, source);
  }
  for (const name of unclaimed) {
    if (!bindings.has(name)) throw new SlsRequestError(409, "此日志流已存在，请在历史数据源中认领");
  }
  return bindings;
}

async function listPage(client: Directory, project: string, search: string, offset: number, size: number) {
  try {
    const page = object(await client.listLogStore(project, { logstoreName: search, offset, size }));
    if (!Array.isArray(page.logstores) || page.logstores.length > size || !page.logstores.every(validLogstore) ||
        typeof page.total !== "number" || !Number.isSafeInteger(page.total) || page.total < 0) throw new Error();
    const names: string[] = page.logstores;
    const next = offset + names.length;
    return { names, nextOffset: names.length && next < page.total ? next : null };
  } catch {
    throw new SlsRequestError(502, "无法获取 SLS Logstore 目录，请检查连接凭据及列举权限");
  }
}

async function verifyReadable(client: Directory, project: string, name: string) {
  try {
    const store = object(await client.getLogStore(project, name));
    if (store.logstoreName !== name) throw new Error();
    const to = new Date();
    const sample = await client.getLogs(project, name, new Date(to.getTime() - 300_000), to, { query: "*", line: 1, offset: 0, reverse: true });
    if (!Array.isArray(sample) && !Array.isArray(object(sample).logs)) throw new Error();
  } catch {
    throw new SlsRequestError(422, `无法读取 Logstore ${name}，请检查其是否存在及读取权限`);
  }
}

export class RepositoryLogSources {
  constructor(private readonly db: PrismaClient, private readonly cipher: SecretCipher, private readonly keyVersion: string, private readonly factory: SlsDirectoryFactory = slsDirectoryFactory) {}

  private credentials(ciphertext: string) {
    try { return slsCredentials(object(JSON.parse(this.cipher.decrypt(ciphertext)))); }
    catch { throw new SlsRequestError(503, "无法解密已保存的 SLS 凭据"); }
  }

  private matchesForRenewal(ciphertext: string, submitted: Credentials) {
    // An explicit renewal verifies the replacement against every bound source even
    // when the old encryption key is no longer available to the service.
    try { return sameCredentials(this.credentials(ciphertext), submitted); }
    catch { return false; }
  }

  private async connection(workspaceId: string, id: string) {
    id = uuid(id);
    const connection = await this.db.slsProjectConnection.findFirst({ where: { id, workspaceId } });
    if (!connection) throw new SlsRequestError(404, "当前 Workspace 中没有此 SLS 连接");
    return connection;
  }

  async overview(userId: string, workspaceId: string) {
    workspaceId = uuid(workspaceId);
    const scope = await workspaceScope(this.db, userId, workspaceId);
    const [connections, repositories, sources] = await Promise.all([
      this.db.slsProjectConnection.findMany({ where: { workspaceId }, select: connectionSelect, orderBy: { project: "asc" } }),
      this.db.workspaceRepository.findMany({ where: { workspaceId, active: true, project: { connectionId: scope.group.connectionId } }, select: { projectId: true, investigationBranch: true, project: { select: { pathWithNamespace: true } } }, orderBy: { project: { pathWithNamespace: "asc" } } }),
      this.db.dataSourceConnection.findMany({ where: { workspaceId, type: "ALIYUN_SLS" }, select: sourceSelect, orderBy: { createdAt: "asc" } }),
    ]);
    const byRepo = new Map<string | null, ReturnType<typeof sourceSummary>[]>();
    const streamOwners = new Map<string, string>();
    for (const source of sources) {
      const summary = sourceSummary(source);
      if (source.boundProjectId) streamOwners.set(`${summary.project}/${summary.logstore}`, source.boundProjectId);
      const bucket = byRepo.get(source.boundProjectId) ?? [];
      bucket.push(summary);
      byRepo.set(source.boundProjectId, bucket);
    }
    return { connections, repositories: repositories.map(r => ({ projectId: r.projectId, pathWithNamespace: r.project.pathWithNamespace, investigationBranch: r.investigationBranch, sources: byRepo.get(r.projectId) ?? [] })), legacySources: (byRepo.get(null) ?? []).map(source => ({ ...source, ownedByProjectId: streamOwners.get(`${source.project}/${source.logstore}`) })) };
  }

  async connect(userId: string, workspaceId: string, input: Input) {
    workspaceId = uuid(workspaceId);
    await workspaceScope(this.db, userId, workspaceId, true);
    const settings = slsProjectSettings(input.endpoint, input.project);
    const credentials = slsCredentials(input);
    const client = this.factory.create({ ...settings, ...credentials });
    await listPage(client, settings.project, "", 0, 1);
    const key = { workspaceId_project: { workspaceId, project: settings.project } };
    const previous = await this.db.slsProjectConnection.findUnique({ where: key });
    if (previous && previous.endpoint !== settings.endpoint) throw new SlsRequestError(409, "请使用已保存的 SLS Project 端点续期凭据");

    // Adoption may precede the first project connection. Verify these sources with
    // the submitted credentials before attaching them to the shared connection.
    const changed = !previous || !this.matchesForRenewal(previous.credentialsCiphertext, credentials);
    const candidates = {
      workspaceId, type: "ALIYUN_SLS" as const, boundProjectId: { not: null }, configJson: { path: ["project"], equals: settings.project },
      ...(changed ? {} : { slsConnectionId: null }),
    };
    const verified = await this.db.dataSourceConnection.findMany({ where: candidates, select: sourceSelect });
    for (const source of verified) {
      const stream = sourceSummary(source);
      const target = slsProjectSettings(stream.endpoint, stream.project);
      await verifyReadable(this.factory.create({ ...target, ...credentials }), stream.project, stream.logstore);
    }

    return this.db.$transaction(async tx => {
      await lockWorkspace(tx, userId, workspaceId);
      const current = await tx.slsProjectConnection.findUnique({ where: key });
      if (current?.credentialsCiphertext !== previous?.credentialsCiphertext) {
        // Concurrent retries with identical settings can return the committed connection.
        if (current && current.endpoint === settings.endpoint) {
          if (this.matchesForRenewal(current.credentialsCiphertext, credentials))
            return { id: current.id, endpoint: current.endpoint, project: current.project };
        }
        throw new SlsRequestError(409, "连接凭据已更新，请刷新后重试");
      }
      const verifiedIds = verified.map(source => source.id);
      const newBinding = await tx.dataSourceConnection.findFirst({ where: { ...candidates, id: { notIn: verifiedIds } }, select: { id: true } });
      if (newBinding) throw new SlsRequestError(409, "验证期间新增了 Logstore 绑定，请重新提交凭据");
      const encrypted = changed
        ? { credentialsCiphertext: serializeEncryptedSecret(this.cipher.encrypt(JSON.stringify(credentials))), credentialKeyVersion: this.keyVersion }
        : { credentialsCiphertext: current!.credentialsCiphertext, credentialKeyVersion: current!.credentialKeyVersion };
      const connection = current ?? await tx.slsProjectConnection.create({ data: { workspaceId, ...settings, ...encrypted }, select: connectionSelect });
      if (current && changed) await tx.slsProjectConnection.update({ where: { id: current.id }, data: encrypted });
      if (verifiedIds.length) {
        // Source revisions restart consumers with their existing groups and checkpoints.
        await tx.dataSourceConnection.updateMany({ where: { workspaceId, id: { in: verifiedIds } }, data: { slsConnectionId: connection.id, ...encrypted } });
      }
      return { id: connection.id, endpoint: connection.endpoint, project: connection.project };
    });
  }

  async directory(userId: string, workspaceId: string, id: string, search: string, offset: number, limit: number) {
    workspaceId = uuid(workspaceId);
    await workspaceScope(this.db, userId, workspaceId);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2_147_483_647 || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !/^[a-z0-9_-]{0,63}$/.test(search)) throw new SlsRequestError(400, "无效的 Logstore 搜索条件或分页参数");
    const conn = await this.connection(workspaceId, id);
    const client = this.factory.create({ ...slsProjectSettings(conn.endpoint, conn.project), ...this.credentials(conn.credentialsCiphertext) });
    const { names, nextOffset } = await listPage(client, conn.project, search, offset, limit);
    const sources = await projectStreams(this.db, workspaceId, conn.project, names);
    return { items: names.map(name => {
      const matches = sources.filter(s => sourceSummary(s).logstore === name);
      const boundProjectId = matches.find(s => s.boundProjectId)?.boundProjectId ?? null;
      return { name, boundProjectId, legacySourceId: boundProjectId ? null : matches[0]?.id ?? null };
    }), nextOffset };
  }

  async bind(userId: string, workspaceId: string, input: Input) {
    workspaceId = uuid(workspaceId);
    const scope = await workspaceScope(this.db, userId, workspaceId, true);
    const projectId = uuid(input.projectId);
    const connectionId = uuid(input.connectionId);
    const { logstores } = input;
    if (!Array.isArray(logstores) || !logstores.length || logstores.length > 100 || !logstores.every(validLogstore) || new Set(logstores).size !== logstores.length) {
      throw new SlsRequestError(400, "请选择 1 至 100 个有效且不重复的 Logstore");
    }
    await repoScope(this.db, workspaceId, scope.group.connectionId, projectId);
    const conn = await this.connection(workspaceId, connectionId);
    const credentials = this.credentials(conn.credentialsCiphertext);
    const client = this.factory.create({ ...slsProjectSettings(conn.endpoint, conn.project), ...credentials });
    const before = existingBindings(await projectStreams(this.db, workspaceId, conn.project, logstores), projectId);
    for (const name of logstores) {
      if (!before.has(name)) await verifyReadable(client, conn.project, name);
    }
    return this.db.$transaction(async tx => {
      const locked = await lockWorkspace(tx, userId, workspaceId);
      await repoScope(tx, workspaceId, locked.group.connectionId, projectId);
      const current = await tx.slsProjectConnection.findFirst({ where: { id: connectionId, workspaceId }, select: { credentialsCiphertext: true } });
      if (current?.credentialsCiphertext !== conn.credentialsCiphertext) throw new SlsRequestError(409, "连接凭据已更新，请重新验证 Logstore");
      const existing = existingBindings(await projectStreams(tx, workspaceId, conn.project, logstores), projectId);
      const sources = [];
      for (const logstore of logstores) {
        let source = existing.get(logstore);
        if (!source) {
          const now = new Date();
          source = await tx.dataSourceConnection.create({ data: {
            workspaceId, boundProjectId: projectId, boundAt: now, slsConnectionId: connectionId, streamKey: `${conn.project}/${logstore}`, type: "ALIYUN_SLS",
            configJson: { endpoint: conn.endpoint, project: conn.project, logstore },
            credentialsCiphertext: conn.credentialsCiphertext, credentialKeyVersion: conn.credentialKeyVersion,
            status: "ENABLED", enabledAt: now, updatedAt: now,
            verifications: { create: [{ kind: "CONNECTION", status: "PASSED", testedAt: now }, { kind: "READ", status: "PASSED", testedAt: now }] },
          }, select: sourceSelect });
        }
        sources.push(sourceSummary(source));
      }
      return { sources };
    }, { timeout: 30_000 });
  }

  async adopt(userId: string, workspaceId: string, id: string, projectId: unknown) {
    return this.verifySource(userId, uuid(workspaceId), uuid(id), uuid(projectId), "adopt");
  }

  async enable(userId: string, workspaceId: string, id: string, projectId: unknown) {
    return this.verifySource(userId, uuid(workspaceId), uuid(id), uuid(projectId), "enable");
  }

  private async verifySource(userId: string, workspaceId: string, id: string, projectId: string, action: "adopt" | "enable") {
    const scope = await workspaceScope(this.db, userId, workspaceId, true);
    await repoScope(this.db, workspaceId, scope.group.connectionId, projectId);
    const source = await this.db.dataSourceConnection.findFirst({ where: { id, workspaceId, type: "ALIYUN_SLS" } });
    if (!source) throw new SlsRequestError(404, "当前 Workspace 中没有此日志源");
    if (source.boundProjectId && source.boundProjectId !== projectId) throw new SlsRequestError(409, "此日志流已绑定其他仓库");
    if (action === "enable" && !source.boundProjectId) throw new SlsRequestError(409, "请先认领此日志源");
    if (source.boundProjectId === projectId && (action === "adopt" || source.status === "ENABLED")) return sourceSummary(source);

    const { endpoint, project, logstore } = sourceSummary(source);
    const settings = slsProjectSettings(endpoint, project);
    if (!validLogstore(logstore)) throw new SlsRequestError(400, "历史数据源的 Logstore 名称无效");
    const streamKey = `${project}/${logstore}`;
    const owner = await this.db.dataSourceConnection.findUnique({ where: { workspaceId_streamKey: { workspaceId, streamKey } }, select: { id: true } });
    if (owner && owner.id !== id) throw new SlsRequestError(409, "此日志流已由其他历史数据源认领");
    const key = { workspaceId_project: { workspaceId, project } };
    const shared = await this.db.slsProjectConnection.findUnique({ where: key });
    const credentials = this.credentials(shared?.credentialsCiphertext ?? source.credentialsCiphertext);
    await verifyReadable(this.factory.create({ ...settings, ...credentials }), project, logstore);

    return this.db.$transaction(async tx => {
      const locked = await lockWorkspace(tx, userId, workspaceId);
      await repoScope(tx, workspaceId, locked.group.connectionId, projectId);
      const matches = await projectStreams(tx, workspaceId, project, [logstore]);
      const siblings = matches.filter(s => s.id !== id);
      if (siblings.some(s => s.boundProjectId)) throw new SlsRequestError(409, "此日志流已由其他历史数据源认领");
      const current = matches.find(s => s.id === id);
      if (current?.boundProjectId === projectId && (action === "adopt" || current.status === "ENABLED")) return sourceSummary(current);
      const currentShared = await tx.slsProjectConnection.findUnique({ where: key, select: { credentialsCiphertext: true } });
      if (shared?.credentialsCiphertext !== currentShared?.credentialsCiphertext) throw new SlsRequestError(409, "连接凭据已更新，请重新验证 Logstore");

      const now = new Date();
      const enable = source.status !== "PAUSED" || action === "enable";
      const updated = await tx.dataSourceConnection.updateMany({
        where: { id, workspaceId, updatedAt: source.updatedAt, boundProjectId: source.boundProjectId },
        data: {
          updatedAt: now,
          ...(action === "adopt" ? { boundProjectId: projectId, boundAt: now, streamKey } : {}),
          ...(shared ? { slsConnectionId: shared.id, credentialsCiphertext: shared.credentialsCiphertext, credentialKeyVersion: shared.credentialKeyVersion } : {}),
          ...(enable ? { status: "ENABLED", enabledAt: source.enabledAt ?? (source.status === "ENABLED" ? source.updatedAt : now) } : {}),
        },
      });
      if (!updated.count) throw new SlsRequestError(409, "日志源已更改，请刷新后重试");
      if (siblings.length) {
        const duplicateIds = siblings.map(s => s.id);
        await tx.dataSourceConnection.updateMany({ where: { id: { in: duplicateIds }, workspaceId, boundProjectId: null }, data: { status: "PAUSED" } });
        await tx.sLSConsumerState.updateMany({ where: { connectionId: { in: duplicateIds } }, data: { status: "STOPPED", workerId: null, leaseExpiresAt: null, shardAssignments: [] } });
      }
      await tx.dataSourceVerification.createMany({ data: [
        { connectionId: id, kind: "CONNECTION", status: "PASSED", testedAt: now },
        { connectionId: id, kind: "READ", status: "PASSED", testedAt: now },
      ] });
      return sourceSummary({ ...source, status: enable ? "ENABLED" : source.status });
    });
  }
}
