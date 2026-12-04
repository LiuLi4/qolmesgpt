ALTER TYPE "InvestigationTaskStatus" ADD VALUE 'PENDING_IDENTIFICATION';
ALTER TABLE "ErrorEvent" ADD COLUMN "workloadKey" TEXT, ADD COLUMN "legacySourceOriginProjectId" UUID;
-- Preserve old source-level attribution for audit. Event-level attribution now requires runtime evidence.
UPDATE "ErrorEvent" e SET "legacySourceOriginProjectId" = e."originProjectId", "originProjectId" = NULL
FROM "DataSourceConnection" s WHERE e."dataSourceConnectionId" = s.id AND s."workspaceId" IS NOT NULL AND e."originProjectId" IS NOT NULL;
CREATE INDEX "ErrorEvent_dataSourceConnectionId_workloadKey_idx" ON "ErrorEvent" ("dataSourceConnectionId", "workloadKey");
