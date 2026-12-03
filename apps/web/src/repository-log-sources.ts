import type { IncomingMessage, ServerResponse } from "node:http";
import { slsCredentials, SlsRequestError } from "@qolmesgpt/control-plane";
import { getWebRuntime } from "./control-plane.js";

type Body = Record<string, unknown>;
type Reader = (req: IncomingMessage) => Promise<Body>;
type Sender = (res: ServerResponse, status: number, payload: unknown) => void;

export function connectionCredentials(body: Body, env = process.env): ReturnType<typeof slsCredentials> {
  if (["accessKeyId", "accessKeySecret", "securityToken"].some(key => Object.hasOwn(body, key))) return slsCredentials(body);
  if (env.ALIBABA_CLOUD_ACCESS_KEY_ID || env.ALIBABA_CLOUD_ACCESS_KEY_SECRET) {
    return slsCredentials({ accessKeyId: env.ALIBABA_CLOUD_ACCESS_KEY_ID, accessKeySecret: env.ALIBABA_CLOUD_ACCESS_KEY_SECRET, securityToken: env.ALIBABA_CLOUD_SECURITY_TOKEN || undefined });
  }
  return slsCredentials({ accessKeyId: env.SLS_ACCESS_KEY_ID, accessKeySecret: env.SLS_ACCESS_KEY_SECRET, securityToken: env.SLS_SECURITY_TOKEN || undefined });
}

export async function handleRepositoryLogSources(req: IncomingMessage, res: ServerResponse, url: URL, read: Reader, send: Sender) {
  const match = /^\/api\/workspaces\/([^/]+)\/(log-sources|sls-connections|log-source-bindings)(?:\/([^/]+)\/(adopt|enable|logstores))?$/.exec(url.pathname);
  if (!match) return false;
  if (req.method === "POST" && req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    throw new SlsRequestError(415, "日志源请求必须使用 application/json");
  const [, workspaceId, resource, id, action] = match;
  const { userId, repositorySources: service } = await getWebRuntime();
  if (resource === "log-sources" && !id && req.method === "GET") {
    send(res, 200, await service.overview(userId, workspaceId));
  } else if (resource === "sls-connections" && !id && req.method === "POST") {
    const body = await read(req);
    send(res, 200, await service.connect(userId, workspaceId, { endpoint: body.endpoint, project: body.project, ...connectionCredentials(body) }));
  } else if (resource === "sls-connections" && id && action === "logstores" && req.method === "GET") {
    const offset = url.searchParams.get("offset") ?? "0";
    const limit = url.searchParams.get("limit") ?? "25";
    if (![offset, limit].every(value => /^\d+$/.test(value))) throw new SlsRequestError(400, "无效的分页参数");
    send(res, 200, await service.directory(userId, workspaceId, id, url.searchParams.get("search") ?? "", Number(offset), Number(limit)));
  } else if (resource === "log-source-bindings" && !id && req.method === "POST") {
    send(res, 200, await service.bind(userId, workspaceId, await read(req)));
  } else if (resource === "log-sources" && id && (action === "adopt" || action === "enable") && req.method === "POST") {
    send(res, 200, await service[action](userId, workspaceId, id, (await read(req)).projectId));
  } else {
    send(res, 405, { message: "不支持的日志源操作" });
  }
  return true;
}
