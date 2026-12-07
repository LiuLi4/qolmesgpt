CREATE INDEX "ErrorEvent_taskId_createdAt_id_idx" ON "ErrorEvent"("taskId", "createdAt", "id");
CREATE INDEX "InvestigationTask_updatedAt_id_idx" ON "InvestigationTask"("updatedAt", "id");
CREATE INDEX "InvestigationTask_mergedIntoTaskId_idx" ON "InvestigationTask"("mergedIntoTaskId");
