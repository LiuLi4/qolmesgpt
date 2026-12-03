CREATE TABLE "SlsProjectConnection" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL REFERENCES "GroupWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "endpoint" TEXT NOT NULL,
  "project" TEXT NOT NULL,
  "credentialsCiphertext" TEXT NOT NULL,
  "credentialKeyVersion" TEXT NOT NULL,
  CONSTRAINT "SlsProjectConnection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SlsProjectConnection_workspaceId_project_key" ON "SlsProjectConnection"("workspaceId", "project");
ALTER TABLE "DataSourceConnection"
  ADD COLUMN "boundProjectId" UUID,
  ADD COLUMN "slsConnectionId" UUID,
  ADD COLUMN "streamKey" TEXT,
  ADD CONSTRAINT "DataSourceConnection_workspaceId_boundProjectId_fkey" FOREIGN KEY ("workspaceId", "boundProjectId") REFERENCES "WorkspaceRepository"("workspaceId", "projectId") ON UPDATE CASCADE ON DELETE RESTRICT,
  ADD CONSTRAINT "DataSourceConnection_slsConnectionId_fkey" FOREIGN KEY ("slsConnectionId") REFERENCES "SlsProjectConnection"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  ADD CONSTRAINT "DataSourceConnection_binding_check" CHECK (
    ("boundProjectId" IS NULL AND "streamKey" IS NULL AND "slsConnectionId" IS NULL)
    OR ("workspaceId" IS NOT NULL AND "boundProjectId" IS NOT NULL AND "streamKey" IS NOT NULL)
  );
CREATE UNIQUE INDEX "DataSourceConnection_workspaceId_streamKey_key" ON "DataSourceConnection"("workspaceId", "streamKey");
ALTER TABLE "ErrorEvent"
  ADD COLUMN "originProjectId" UUID,
  ADD CONSTRAINT "ErrorEvent_originProjectId_fkey" FOREIGN KEY ("originProjectId") REFERENCES "Project"("id") ON UPDATE CASCADE ON DELETE SET NULL;
