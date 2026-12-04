ALTER TABLE "DataSourceConnection" ADD COLUMN "boundAt" TIMESTAMPTZ(6);
-- Existing bindings have no historical timestamp. Use the earliest time we can prove ownership.
UPDATE "DataSourceConnection" SET "boundAt" = CURRENT_TIMESTAMP WHERE "boundProjectId" IS NOT NULL;
