export function controlPlaneStatus(): { adapter: string } {
  return { adapter: "aliyun-sls" };
}

export { PrismaSlsDetectionStore } from "./detection/prisma.js";
export type { EnabledSlsSource, DetectionLog } from "./detection/prisma.js";
export { classifySlsError, defaultSlsErrorRules } from "./integrations/sls/classifier.js";
export { billingDetails, aggregationIdentity, normalizeErrorMessage, logFields, REQUEST_WINDOW_MS } from "./detection/aggregation.js";
export { investigationRetentionDays, retentionBatchSize } from "./detection/retention.js";
export { createSlsDetectionRuntime } from "./detection/runtime.js";
export { PrismaInvestigationStore } from "./investigation/prisma.js";
export type { InvestigationJob, InvestigationResult } from "./investigation/prisma.js";
export { createInvestigationRuntime } from "./investigation/runtime.js";
export { ApprovalRoutes } from "./routes/approvals.js";
export type { ApprovalRecord, ApprovalStore, ApprovalTask } from "./routes/approvals.js";
export { PrismaApprovalStore } from "./approvals/prisma.js";
export { PrismaRepairStore } from "./approvals/repair-prisma.js";
export type { RepairAuthorization, RepairStore } from "./approvals/repair-types.js";
export { PrismaWorkspaceLeaseManager } from "./approvals/workspace-lease.js";
export { createRepairRuntime } from "./approvals/runtime.js";
export { PrismaClient } from "./generated/prisma/client.js";
export { PrismaPg } from "@prisma/adapter-pg";
export { PrismaGitLabConnectionStore, PrismaOAuthStateStore } from "./integrations/gitlab/prisma.js";
export { GitLabService } from "./integrations/gitlab/service.js";
export { FetchGitLabOAuthClient } from "./integrations/gitlab/oauth.js";
export { gitBeakerApiFactory } from "./integrations/gitlab/gitbeaker.js";

export { GitRepositoryCheckout, GroupWorkspaceService } from "./workspace/group.js";

export { WorkspaceAutomationService } from "./workspace/automation.js";

export { packInvestigationEvidence, prioritizeEvidence, evidenceIdOf, evidenceFields } from "./investigation/evidence.js";
export { businessFields } from "./detection/aggregation.js";
export type { EvidenceSummary } from "./investigation/evidence.js";

export { WorkspaceRepositoryService } from "./workspace/repositories.js";

export type { RepositoryVersion } from "./investigation/repositories.js";

export { WorkspaceLogSources, slsCredentials } from "./integrations/sls/workspace-sources.js";
export { SlsRequestError } from "./integrations/sls/scope.js";

export type { InvestigationTools, QueryOption } from "./investigation/agent-tools.js";
