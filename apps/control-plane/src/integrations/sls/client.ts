import { createRequire } from "node:module";
import type { SlsClientFactory, SlsConfig } from "./types.js";

type SdkClient = new (config: Record<string, unknown>) => {
  listLogStore(project: string, query: LogstoreQuery, options: { timeout: number }): Promise<unknown>;
  getProject(project: string): Promise<unknown>;
  getLogStore(project: string, logstore: string, options?: { timeout: number }): Promise<unknown>;
  getLogs(project: string, logstore: string, from: Date, to: Date, query: Record<string, unknown>, options?: Record<string, unknown>): Promise<unknown>;
};

const require = createRequire(import.meta.url);
const AliyunLogClient = require("@alicloud/log") as SdkClient;

interface LogstoreQuery { logstoreName: string; offset: number; size: number }

type Credentials = Pick<SlsConfig, "endpoint" | "accessKeyId" | "accessKeySecret" | "securityToken">;

function createClient(config: Credentials) {
  const client = new AliyunLogClient({
    endpoint: config.endpoint,
    accessKeyId: config.accessKeyId,
    accessKeySecret: config.accessKeySecret,
    ...(config.securityToken ? { securityToken: config.securityToken } : {}),
  });
  const options = { timeout: 5_000 };
  return {
    listLogStore: (project: string, query: LogstoreQuery) => client.listLogStore(project, query, options),
    getProject: (project: string) => client.getProject(project),
    getLogStore: (project: string, logstore: string) => client.getLogStore(project, logstore, options),
    getLogs: (project: string, logstore: string, from: Date, to: Date, query: Record<string, string | number | boolean>, timeoutMs = options.timeout) => client.getLogs(project, logstore, from, to, query, { timeout: Math.min(options.timeout, timeoutMs) }),
  };
}

export type SlsDirectoryFactory = { create(config: Credentials): Pick<ReturnType<typeof createClient>, "listLogStore" | "getLogStore" | "getLogs"> };
export const slsDirectoryFactory: SlsDirectoryFactory = { create: createClient };
export const aliyunSlsClientFactory: SlsClientFactory = { create: createClient };
