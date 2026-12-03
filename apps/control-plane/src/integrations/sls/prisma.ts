import { lockWorkspace, SlsRequestError } from "./scope.js";
import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import type { SecretCipher } from "../gitlab/types.js";
import type { SlsConfig } from "./types.js";
import { serializeEncryptedSecret } from "../gitlab/types.js";
import type { DataSourceConnectionTestResult, DataSourceReadTestResult } from "@qolmesgpt/contracts";

export class PrismaSlsDataSourceWriter {
  constructor(private readonly prisma: PrismaClient, private readonly cipher: SecretCipher, private readonly keyVersion: string) {}

  async create(projectId: string, config: SlsConfig, userId: string): Promise<{ id: string; status: "CONFIGURED" }> {
    const owner = await this.prisma.project.findFirst({ where: { id: projectId, createdByUserId: userId, connection: { userId, status: "ACTIVE" } }, select: { id: true } });
    if (!owner) throw new SlsRequestError(404, "Project not found");
    return this.store(this.prisma, { projectId }, config);
  }

  async createForWorkspace(workspaceId: string, userId: string, config: SlsConfig, sourceId?: string): Promise<{ id: string; status: "CONFIGURED" }> {
    return this.prisma.$transaction(async tx => {
      await lockWorkspace(tx, userId, workspaceId);
      if (sourceId) {
        const existing = await tx.dataSourceConnection.findFirst({ where: { id: sourceId, workspaceId, type: "ALIYUN_SLS" }, select: { boundProjectId: true, id: true } });
        if (!existing) throw new SlsRequestError(404, "Data source not found in this workspace");
        if (existing.boundProjectId) throw new SlsRequestError(409, "请使用仓库数据源配置管理已绑定的 Logstore");
      }
      const duplicate = await tx.dataSourceConnection.findFirst({ where: {
        workspaceId, type: "ALIYUN_SLS", ...(sourceId ? { id: { not: sourceId } } : {}),
        AND: [{ configJson: { path: ["project"], equals: config.project } }, { configJson: { path: ["logstore"], equals: config.logstore } }],
      }, select: { id: true } });
      if (duplicate) throw new SlsRequestError(409, "此日志流已存在，请使用已有数据源");
      return this.store(tx, { workspaceId }, config, sourceId);
    });
  }

  private async store(db: Prisma.TransactionClient, scope: { projectId: string; workspaceId?: never } | { workspaceId: string; projectId?: never }, config: SlsConfig, sourceId?: string): Promise<{ id: string; status: "CONFIGURED" }> {
    const id = scope.workspaceId ? sourceId ?? crypto.randomUUID() : undefined;
    const stored = await db.dataSourceConnection.upsert({
      where: scope.workspaceId ? { id } : { projectId_type: { projectId: scope.projectId!, type: "ALIYUN_SLS" } },
      create: {
        ...scope,
        type: "ALIYUN_SLS",
        configJson: { endpoint: config.endpoint, project: config.project, logstore: config.logstore, consumerGroup: config.consumerGroup },
        credentialsCiphertext: serializeEncryptedSecret(this.cipher.encrypt(JSON.stringify({ accessKeyId: config.accessKeyId, accessKeySecret: config.accessKeySecret, securityToken: config.securityToken }))),
        credentialKeyVersion: this.keyVersion,
        status: "CONFIGURED",
      },
      update: {
        configJson: { endpoint: config.endpoint, project: config.project, logstore: config.logstore, consumerGroup: config.consumerGroup },
        credentialsCiphertext: serializeEncryptedSecret(this.cipher.encrypt(JSON.stringify({ accessKeyId: config.accessKeyId, accessKeySecret: config.accessKeySecret, securityToken: config.securityToken }))),
        credentialKeyVersion: this.keyVersion,
        status: "CONFIGURED",
        enabledAt: null,
      },
      select: { id: true, status: true },
    });
    return { id: stored.id, status: "CONFIGURED" };
  }
}

export class PrismaSlsVerificationStore {
  constructor(private readonly prisma: PrismaClient, private readonly cipher: SecretCipher) {}

  async matchesConfig(connectionId: string, config: SlsConfig): Promise<boolean> {
    const saved = await this.prisma.dataSourceConnection.findUnique({
      where: { id: connectionId },
      select: { type: true, configJson: true, credentialsCiphertext: true },
    });
    if (!saved || saved.type !== "ALIYUN_SLS") return false;
    try {
      const settings = saved.configJson as Record<string, unknown>;
      const credentials = JSON.parse(this.cipher.decrypt(saved.credentialsCiphertext)) as Record<string, unknown>;
      return settings.endpoint === config.endpoint && settings.project === config.project && settings.logstore === config.logstore && (settings.consumerGroup ?? undefined) === (config.consumerGroup ?? undefined)
        && credentials.accessKeyId === config.accessKeyId && credentials.accessKeySecret === config.accessKeySecret
        && (credentials.securityToken ?? undefined) === (config.securityToken ?? undefined);
    } catch {
      return false;
    }
  }

  async recordConnection(connectionId: string, result: DataSourceConnectionTestResult): Promise<void> {
    await this.prisma.dataSourceVerification.create({
      data: { connectionId, kind: "CONNECTION", status: result.status === "passed" ? "PASSED" : "FAILED", safeSummary: result.safeSummary, errorCode: result.errorCode },
    });
  }

  async recordRead(connectionId: string, result: DataSourceReadTestResult): Promise<void> {
    await this.prisma.dataSourceVerification.create({
      data: { connectionId, kind: "READ", status: result.status === "failed" ? "FAILED" : "PASSED", safeSummary: result.safeSummary, errorCode: result.errorCode },
    });
  }

  async canEnable(connectionId: string): Promise<boolean> {
    const [source, connection, read] = await Promise.all([
      this.prisma.dataSourceConnection.findUnique({ where: { id: connectionId }, select: { updatedAt: true } }),
      this.prisma.dataSourceVerification.findFirst({ where: { connectionId, kind: "CONNECTION" }, orderBy: { testedAt: "desc" } }),
      this.prisma.dataSourceVerification.findFirst({ where: { connectionId, kind: "READ" }, orderBy: { testedAt: "desc" } }),
    ]);
    return Boolean(source && connection?.status === "PASSED" && read?.status === "PASSED"
      && connection.testedAt >= source.updatedAt && read.testedAt >= source.updatedAt);
  }

  async enable(connectionId: string): Promise<{ status: "ENABLED" }> {
    const source = await this.prisma.dataSourceConnection.findUnique({ where: { id: connectionId }, select: { updatedAt: true } });
    if (!source || !(await this.canEnable(connectionId))) throw new Error("SLS connection and read verification must both pass before enabling");
    const updated = await this.prisma.dataSourceConnection.updateMany({
      where: { id: connectionId, updatedAt: source.updatedAt },
      data: { status: "ENABLED", enabledAt: new Date() },
    });
    if (updated.count !== 1) throw new Error("SLS configuration changed during enablement");
    return { status: "ENABLED" };
  }
}
