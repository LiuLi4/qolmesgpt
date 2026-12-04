import {
  ApprovalRoutes,
  WorkspaceLogSources,
  FetchGitLabOAuthClient,
  GitLabService,
  GitRepositoryCheckout,
  GroupWorkspaceService,
  PrismaApprovalStore,
  PrismaClient,
  PrismaGitLabConnectionStore,
  PrismaOAuthStateStore,
  PrismaPg,
  PrismaSlsDetectionStore,
  gitBeakerApiFactory,
} from "@qolmesgpt/control-plane";
import { decryptSecret, encryptSecret, loadCredentialKey } from "@qolmesgpt/security";
import { join } from "node:path";

export interface WebRuntime {
  readonly prisma: InstanceType<typeof PrismaClient>;
  readonly userId: string;
  readonly workspaceSources: WorkspaceLogSources;
  readonly detection: PrismaSlsDetectionStore;
  readonly gitlab: GitLabService;
  readonly checkout: GitRepositoryCheckout;
  readonly workspaces: GroupWorkspaceService;
  readonly approvals: ApprovalRoutes;
  readonly close: () => Promise<void>;
}

let runtime: WebRuntime | undefined;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for the real control-plane connection`);
  return value;
}

async function createRuntime(): Promise<WebRuntime> {
  const connectionString = required("DATABASE_URL");
  const { keyVersion, keys } = await loadCredentialKey();
  const cipher = {
    encrypt: (value: string) => encryptSecret(value, keyVersion, keys),
    decrypt: (value: string) => decryptSecret(JSON.parse(value), keys),
  };
  const schema = new URL(connectionString).searchParams.get("schema") ?? undefined;
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }, { schema }) });
  const subject = process.env.QOLMESGPT_WEB_AUTH_SUBJECT ?? "local-web-user";
  const user = await prisma.user.upsert({ where: { authSubject: subject }, create: { authSubject: subject }, update: {} });
  const gitlab = new GitLabService({
    connections: new PrismaGitLabConnectionStore(prisma),
    oauthStates: new PrismaOAuthStateStore(prisma),
    apiFactory: gitBeakerApiFactory,
    oauthClient: new FetchGitLabOAuthClient(),
    oauthConfig: {
      clientId: process.env.GITLAB_OAUTH_CLIENT_ID ?? "",
      clientSecret: process.env.GITLAB_OAUTH_CLIENT_SECRET,
      redirectUri: process.env.GITLAB_OAUTH_REDIRECT_URI ?? "http://127.0.0.1:5050/api/gitlab/oauth/callback",
      scopes: ["api", "read_user"],
    },
    cipher,
    keyVersion,
  });
  const root = process.env.QOLMESGPT_WORKSPACE_ROOT ?? join(process.cwd(), ".qolmesgpt-workspaces");
  const checkout = new GitRepositoryCheckout(root);
  const workspaces = new GroupWorkspaceService(prisma, gitlab, root, checkout);
  const approvals = new ApprovalRoutes(new PrismaApprovalStore(prisma), gitlab);
  return { prisma, userId: user.id, workspaceSources: new WorkspaceLogSources(prisma, cipher, keyVersion), detection: new PrismaSlsDetectionStore(prisma, keys), gitlab, checkout, workspaces, approvals, close: () => prisma.$disconnect() };
}

export async function getWebRuntime(): Promise<WebRuntime> {
  if (!runtime) runtime = await createRuntime();
  return runtime;
}

export async function closeWebRuntime(): Promise<void> {
  if (runtime) {
    await runtime.close();
    runtime = undefined;
  }
}
