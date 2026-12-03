import type { SlsConfig } from "./types.js";

export interface SlsConfigInput {
  readonly endpoint: string;
  readonly project: string;
  readonly logstore: string;
  readonly consumerGroup?: string;
  readonly accessKeyId: string;
  readonly accessKeySecret: string;
  readonly securityToken?: string;
}

export interface SafeSlsConfig {
  readonly endpoint: string;
  readonly project: string;
  readonly logstore: string;
  readonly consumerGroup?: string;
  readonly credentialsConfigured: true;
}

export function slsProjectSettings(endpointValue: unknown, project: unknown): { endpoint: string; project: string } {
  // The SDK prefixes the endpoint with the project before sending signed requests.
  if (typeof endpointValue !== "string" || !/^https:\/\/[a-z0-9-]+\.log\.aliyuncs\.com\/?$/.test(endpointValue))
    throw new Error("Invalid regional HTTPS SLS endpoint");
  if (typeof project !== "string" || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(project))
    throw new Error("Invalid SLS project name");
  return { endpoint: endpointValue.replace(/\/$/, ""), project };
}

export function validLogstore(name: unknown): name is string {
  return typeof name === "string" && /^[a-z0-9_][a-z0-9_-]{0,62}$/.test(name);
}

export function normalizeSlsConfig(input: SlsConfigInput): SlsConfig {
  const settings = slsProjectSettings(input.endpoint, input.project);
  if (!validLogstore(input.logstore)) throw new Error("Invalid SLS logstore");
  if (!input.accessKeyId.trim() || !input.accessKeySecret.trim()) throw new Error("SLS access key ID and secret are required");
  return {
    ...settings,
    logstore: input.logstore,
    ...(input.consumerGroup?.trim() ? { consumerGroup: input.consumerGroup.trim() } : {}),
    accessKeyId: input.accessKeyId,
    accessKeySecret: input.accessKeySecret,
    ...(input.securityToken?.trim() ? { securityToken: input.securityToken } : {}),
  };
}

export function safeSlsConfig(config: SlsConfig): SafeSlsConfig {
  return { endpoint: config.endpoint, project: config.project, logstore: config.logstore, ...(config.consumerGroup ? { consumerGroup: config.consumerGroup } : {}), credentialsConfigured: true };
}
