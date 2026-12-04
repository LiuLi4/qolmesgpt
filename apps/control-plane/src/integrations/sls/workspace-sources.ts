import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { serializeEncryptedSecret, type SecretCipher } from "../gitlab/types.js";
import { slsDirectoryFactory, type SlsDirectoryFactory } from "./client.js";
import { slsProjectSettings, validLogstore } from "./config.js";
import { lockWorkspace, uuid, SlsRequestError, workspaceScope } from "./scope.js";

import { defaultSlsErrorRules, parseSlsErrorRules } from "./classifier.js";

type Database = PrismaClient | Prisma.TransactionClient;
type Input = Record<string, unknown>;
interface Credentials { accessKeyId: string; accessKeySecret: string; securityToken?: string }
type Directory = ReturnType<SlsDirectoryFactory["create"]>;
const connectionSelect = { id: true, endpoint: true, project: true } as const;
const sourceSelect = { id: true, status: true, configJson: true } as const;
type Source = Prisma.DataSourceConnectionGetPayload<{ select: typeof sourceSelect }>;

function object(value: unknown): Input {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Input : {};
}

function sourceSummary(source: Source) {
  const config = object(source.configJson);
  return { id: source.id, endpoint: String(config.endpoint ?? ""), project: String(config.project ?? ""), logstore: String(config.logstore ?? ""), errorRules: config.errorRules ?? defaultSlsErrorRules, status: source.status };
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

async function projectStreams(db: Database, workspaceId: string, project: string, names: string[]) {
  return db.dataSourceConnection.findMany({
    where: { workspaceId, type: "ALIYUN_SLS", streamKey: { in: names.map(name => `${project}/${name}`) } },
    select: sourceSelect,
  });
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

export class WorkspaceLogSources {
  constructor(private readonly db: PrismaClient, private readonly cipher: SecretCipher, private readonly keyVersion: string, private readonly factory: SlsDirectoryFactory = slsDirectoryFactory) {}

  private credentials(ciphertext: string) {
    try { return slsCredentials(object(JSON.parse(this.cipher.decrypt(ciphertext)))); }
    catch { throw new SlsRequestError(503, "无法解密已保存的 SLS 凭据"); }
  }

  private matchesForRenewal(ciphertext: string, submitted: Credentials) {
    // An explicit renewal verifies the replacement against every configured source even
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
    await workspaceScope(this.db, userId, workspaceId);
    const [connections, sources] = await Promise.all([
      this.db.slsProjectConnection.findMany({ where: { workspaceId }, select: connectionSelect, orderBy: { project: "asc" } }),
      this.db.dataSourceConnection.findMany({ where: { workspaceId, type: "ALIYUN_SLS", streamKey: { not: null } }, select: sourceSelect, orderBy: { streamKey: "asc" } }),
    ]);
    return { connections, sources: sources.map(sourceSummary) };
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

    // Migrated sources may still use their original credentials.
    const changed = !previous || !this.matchesForRenewal(previous.credentialsCiphertext, credentials);
    const candidates = {
      workspaceId, type: "ALIYUN_SLS" as const, streamKey: { not: null }, configJson: { path: ["project"], equals: settings.project },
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
      const newSource = await tx.dataSourceConnection.findFirst({ where: { ...candidates, id: { notIn: verifiedIds } }, select: { id: true } });
      if (newSource) throw new SlsRequestError(409, "验证期间新增了 Logstore，请重新提交凭据");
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
    const configured = new Set(sources.map(source => sourceSummary(source).logstore));
    return { items: names.map(name => ({ name, configured: configured.has(name) })), nextOffset };
  }

  async configure(userId: string, workspaceId: string, input: Input) {
    workspaceId = uuid(workspaceId);
    await workspaceScope(this.db, userId, workspaceId, true);
    const connectionId = uuid(input.connectionId);
    const { logstores } = input;
    if (!Array.isArray(logstores) || !logstores.length || logstores.length > 100 || !logstores.every(validLogstore) || new Set(logstores).size !== logstores.length) {
      throw new SlsRequestError(400, "请选择 1 至 100 个有效且不重复的 Logstore");
    }
    const conn = await this.connection(workspaceId, connectionId);
    const credentials = this.credentials(conn.credentialsCiphertext);
    const client = this.factory.create({ ...slsProjectSettings(conn.endpoint, conn.project), ...credentials });
    const before = new Set((await projectStreams(this.db, workspaceId, conn.project, logstores)).map(source => sourceSummary(source).logstore));
    for (const name of logstores) {
      if (!before.has(name)) await verifyReadable(client, conn.project, name);
    }
    return this.db.$transaction(async tx => {
      await lockWorkspace(tx, userId, workspaceId);
      const current = await tx.slsProjectConnection.findFirst({ where: { id: connectionId, workspaceId }, select: { credentialsCiphertext: true } });
      if (current?.credentialsCiphertext !== conn.credentialsCiphertext) throw new SlsRequestError(409, "连接凭据已更新，请重新验证 Logstore");
      const existing = new Map((await projectStreams(tx, workspaceId, conn.project, logstores)).map(source => [sourceSummary(source).logstore, source]));
      const sources = [];
      for (const logstore of logstores) {
        let source = existing.get(logstore);
        if (!source) {
          if (before.has(logstore)) throw new SlsRequestError(409, "验证期间日志源已删除，请刷新后重试");
          const now = new Date();
          source = await tx.dataSourceConnection.create({ data: {
            workspaceId, slsConnectionId: connectionId, streamKey: `${conn.project}/${logstore}`, type: "ALIYUN_SLS",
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

  async setErrorRules(userId: string, workspaceId: string, id: string, input: unknown) {
    workspaceId = uuid(workspaceId);
    id = uuid(id);
    const rules = parseSlsErrorRules(input);
    return this.db.$transaction(async tx => {
      await lockWorkspace(tx, userId, workspaceId);
      const source = await tx.dataSourceConnection.findFirst({
        where: { id, workspaceId, type: "ALIYUN_SLS", streamKey: { not: null } }, select: { configJson: true },
      });
      if (!source) throw new SlsRequestError(404, "当前 Workspace 中没有此共享日志源");
      const config = source.configJson as Prisma.JsonObject;
      await tx.dataSourceConnection.update({ where: { id }, data: { configJson: { ...config, errorRules: rules } } });
      return { errorRules: rules };
    });
  }

  async remove(userId: string, workspaceId: string, id: string) {
    workspaceId = uuid(workspaceId);
    id = uuid(id);
    return this.db.$transaction(async tx => {
      await lockWorkspace(tx, userId, workspaceId);
      const where = { id, workspaceId, type: "ALIYUN_SLS" as const };
      const source = await tx.dataSourceConnection.findFirst({ where, select: { streamKey: true } });
      if (!source) throw new SlsRequestError(404, "当前 Workspace 中没有此共享日志源");
      if (source.streamKey !== null) {
        // Keep the source ID for historical events and replay deduplication.
        await tx.dataSourceConnection.update({ where: { id }, data: { streamKey: null, status: "PAUSED" } });
        await tx.sLSConsumerState.updateMany({ where: { connectionId: id }, data: {
          status: "STOPPED", workerId: null, leaseExpiresAt: null, shardAssignments: [],
        } });
      }
      return { id };
    });
  }

  async enable(userId: string, workspaceId: string, id: string) {
    workspaceId = uuid(workspaceId);
    id = uuid(id);
    await workspaceScope(this.db, userId, workspaceId, true);
    const where = { id, workspaceId, type: "ALIYUN_SLS" as const, streamKey: { not: null } };
    const source = await this.db.dataSourceConnection.findFirst({ where });
    if (!source) throw new SlsRequestError(404, "当前 Workspace 中没有此共享日志源");
    if (source.status === "ENABLED") return sourceSummary(source);

    const { endpoint, project, logstore } = sourceSummary(source);
    const settings = slsProjectSettings(endpoint, project);
    if (!validLogstore(logstore)) throw new SlsRequestError(400, "日志源的 Logstore 名称无效");
    const client = this.factory.create({ ...settings, ...this.credentials(source.credentialsCiphertext) });
    await verifyReadable(client, project, logstore);
    return this.db.$transaction(async tx => {
      await lockWorkspace(tx, userId, workspaceId);
      const current = await tx.dataSourceConnection.findFirst({ where });
      if (!current) throw new SlsRequestError(404, "当前 Workspace 中没有此共享日志源");
      if (current.status === "ENABLED") return sourceSummary(current);
      const now = new Date();
      const updated = await tx.dataSourceConnection.updateMany({
        where: { ...where, updatedAt: source.updatedAt, credentialsCiphertext: source.credentialsCiphertext },
        data: { status: "ENABLED", enabledAt: source.enabledAt ?? now, updatedAt: now },
      });
      if (!updated.count) throw new SlsRequestError(409, "日志源已更改，请刷新后重试");
      await tx.dataSourceVerification.createMany({ data: [
        { connectionId: id, kind: "CONNECTION", status: "PASSED", testedAt: now },
        { connectionId: id, kind: "READ", status: "PASSED", testedAt: now },
      ] });
      return sourceSummary({ ...source, status: "ENABLED" });
    });
  }
}
