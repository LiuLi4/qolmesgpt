BEGIN;
ALTER TABLE "DataSourceConnection" DROP CONSTRAINT "DataSourceConnection_binding_check";

-- Keep the previously configured stream, even when an operator paused it.
-- For older duplicates prefer an enabled consumer with saved progress.
WITH ranked AS (
  SELECT s.id, s."configJson"->>'project' || '/' || (s."configJson"->>'logstore') AS key,
         row_number() OVER (
           PARTITION BY s."workspaceId", s."configJson"->>'project', s."configJson"->>'logstore'
           ORDER BY (s."streamKey" IS NOT NULL) DESC, (s.status = 'ENABLED') DESC,
                    (c."checkpointSummary" IS NOT NULL) DESC, s."createdAt", s.id
         ) AS priority
  FROM "DataSourceConnection" s LEFT JOIN "SLSConsumerState" c ON c."connectionId" = s.id
  WHERE s."workspaceId" IS NOT NULL AND s.type = 'ALIYUN_SLS'
)
UPDATE "DataSourceConnection" s
SET "streamKey" = CASE WHEN r.priority = 1 THEN r.key END,
    "enabledAt" = CASE WHEN r.priority = 1 AND s.status = 'ENABLED' THEN COALESCE(s."enabledAt", s."updatedAt") ELSE s."enabledAt" END,
    status = CASE WHEN r.priority > 1 OR (r.key IS NULL AND s.status = 'ENABLED') THEN 'PAUSED' ELSE s.status END
FROM ranked r WHERE s.id = r.id;

-- Project-only subscriptions may point at a live Workspace stream. Keep their
-- original scope and evidence, and retire their independent consumer leases.
UPDATE "DataSourceConnection" SET status = 'PAUSED'
WHERE "projectId" IS NOT NULL AND type = 'ALIYUN_SLS' AND status = 'ENABLED';
UPDATE "SLSConsumerState" c
SET status = 'STOPPED', "workerId" = NULL, "leaseExpiresAt" = NULL, "shardAssignments" = '[]'::jsonb
FROM "DataSourceConnection" s
WHERE c."connectionId" = s.id AND s.type = 'ALIYUN_SLS' AND s."streamKey" IS NULL;

ALTER TABLE "DataSourceConnection" DROP COLUMN "boundProjectId", DROP COLUMN "boundAt",
  ADD CONSTRAINT "DataSourceConnection_shared_stream_check" CHECK (
    type <> 'ALIYUN_SLS' OR
    ("workspaceId" IS NULL AND status <> 'ENABLED' AND "streamKey" IS NULL AND "slsConnectionId" IS NULL) OR
    ("workspaceId" IS NOT NULL AND (
      ("streamKey" IS NULL AND status <> 'ENABLED') OR
      ("streamKey" IS NOT NULL AND "streamKey" IS NOT DISTINCT FROM
        ("configJson"->>'project' || '/' || ("configJson"->>'logstore')))
    ))
  );
COMMIT;
