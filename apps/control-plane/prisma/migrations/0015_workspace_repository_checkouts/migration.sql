ALTER TABLE "WorkspaceRepository"
  ADD COLUMN "checkoutPath" TEXT,
  ADD COLUMN "checkoutStatus" "WorkspaceStatus",
  ADD COLUMN "checkoutHeadSha" TEXT;

UPDATE "WorkspaceRepository" AS member
SET "checkoutPath" = checkout."relativePath",
    "checkoutStatus" = checkout.status,
    "checkoutHeadSha" = checkout."headSha"
FROM "GroupWorkspace" AS workspace, "ProjectWorkspace" AS checkout
WHERE workspace.id = member."workspaceId"
  AND checkout."projectId" = member."projectId"
  AND checkout.branch = member."investigationBranch"
  AND checkout."relativePath" = workspace."relativePath" || '/repositories/' || member."projectId"::text;
