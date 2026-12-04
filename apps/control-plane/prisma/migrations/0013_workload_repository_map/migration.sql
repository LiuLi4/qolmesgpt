CREATE TABLE "WorkloadRepositoryMap" (
  "workspaceId" UUID NOT NULL,
  "sourceId" UUID NOT NULL,
  "workloadKey" TEXT NOT NULL,
  "projectId" UUID NOT NULL,
  "branch" TEXT NOT NULL,
  "repositoryConfigVersion" INTEGER NOT NULL,
  "evidence" JSONB NOT NULL,
  "verifiedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WorkloadRepositoryMap_pkey" PRIMARY KEY ("workspaceId", "sourceId", "workloadKey"),
  CONSTRAINT "WorkloadRepositoryMap_workspaceId_projectId_fkey" FOREIGN KEY ("workspaceId", "projectId") REFERENCES "WorkspaceRepository"("workspaceId", "projectId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "WorkloadRepositoryMap_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "DataSourceConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
