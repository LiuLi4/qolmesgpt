BEGIN;

CREATE TABLE "InvestigationErrorTask" (
  id UUID PRIMARY KEY,
  "taskId" UUID NOT NULL REFERENCES "InvestigationTask"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "groupKey" TEXT NOT NULL,
  title VARCHAR(200) NOT NULL
);
CREATE UNIQUE INDEX "InvestigationErrorTask_taskId_groupKey_key" ON "InvestigationErrorTask"("taskId","groupKey");
ALTER TABLE "ErrorEvent" ADD COLUMN "errorTaskId" UUID REFERENCES "InvestigationErrorTask"(id) ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "ErrorEvent_errorTaskId_sourceTimestamp_idx" ON "ErrorEvent"("errorTaskId","sourceTimestamp");

-- Rebuild membership from all retained events, including records outside the UI preview.
CREATE TEMP TABLE history_error_task_codes ON COMMIT DROP AS
WITH fields AS (
  SELECT id, "taskId", fingerprint, (CASE WHEN jsonb_typeof("logEvidenceJson"->'content') = 'object' THEN "logEvidenceJson"->'content' ELSE '{}'::jsonb END || "logEvidenceJson") AS f
  FROM "ErrorEvent" WHERE "taskId" IS NOT NULL
), messages AS (
  SELECT *, coalesce(f->>'msg', f->>'message', f->>'content', '') AS message FROM fields
), extracted AS (
  SELECT *, coalesce(f->>'error_code', f->>'errorCode', snake[1], snake[2], camel[1], camel[2]) AS code FROM messages
  LEFT JOIN LATERAL regexp_match(message, '(?:^|\s)error_code=(?:"([^"]*)"|([^\s]*))') AS snake ON true
  LEFT JOIN LATERAL regexp_match(message, '(?:^|\s)errorCode=(?:"([^"]*)"|([^\s]*))') AS camel ON true
)
SELECT id, "taskId", CASE WHEN length(code) BETWEEN 1 AND 200 THEN 'code:' || code ELSE 'fingerprint:' || fingerprint END AS key,
  CASE WHEN length(code) BETWEEN 1 AND 200 THEN code ELSE left(coalesce(nullif(f#>>'{err,message}', ''), nullif(message,''), '未编码错误'), 200) END AS title
FROM extracted;

INSERT INTO "InvestigationErrorTask"(id, "taskId", "groupKey", title)
SELECT gen_random_uuid(), "taskId", key, min(title) FROM history_error_task_codes GROUP BY "taskId", key;
UPDATE "ErrorEvent" e SET "errorTaskId" = t.id FROM history_error_task_codes h
JOIN "InvestigationErrorTask" t ON t."taskId" = h."taskId" AND t."groupKey" = h.key WHERE e.id = h.id;
COMMIT;
