-- Money attribution + token recording (Dec 11 repair, track D; plan items 11 and 14).
-- Every reservation now says what it was for: the project, the job, the stage, the call kind,
-- the provider/model/price row that served it, and — when the provider reported usage — the
-- token counts that usage was settled from. All columns are nullable and additive: cap
-- mechanics, reserve/settle amounts and every policy (busy-rung full-reserve settling,
-- cached-token pricing, the flat search charge, orphaned-reservation expiry) are unchanged.
--
-- usage_source says how the settled amount was arrived at, so a figure is never presented as
-- metered when it wasn't: 'provider' (settled from reported usage), 'flat' (the search
-- charge), 'no_usage' (sent, no usage reported, settled at the reserve — or, in the gateway,
-- at a zero meter), 'error_reserve' (sent and errored, settled at the full reserve),
-- 'unsent_zero' (provably never sent, settled at 0). NULL means the row predates this
-- migration or is still pending: token counts for it are unavailable, never estimated.
--
-- No foreign keys on project_id/job_id on purpose: reservations are the ledger's record and
-- must outlive a deleted project or job (the person cap already relies on that). Attribution
-- is a label on the money, not a reason to cascade-delete it.
--
-- Backfill: job linkage, project, call kind and stage are recovered from the idempotency key
-- ('job:<jobId>:...', gateway 'job:<runId>:gw:...' where the run id is the job id) joined to
-- jobs, and the debrief's project from its 'debrief:<projectId>' key. Token columns stay NULL
-- for history: that usage was computed and discarded before this migration, so it is
-- unavailable, honestly. A moderation call inside a build job backfills as the host job's kind
-- (the sequence that told them apart was never stored); new rows record call_kind exactly.

ALTER TABLE reservations ADD COLUMN project_id uuid;
ALTER TABLE reservations ADD COLUMN job_id uuid;
ALTER TABLE reservations ADD COLUMN stage text;
ALTER TABLE reservations ADD COLUMN call_kind text;
ALTER TABLE reservations ADD COLUMN provider text;
ALTER TABLE reservations ADD COLUMN model text;
ALTER TABLE reservations ADD COLUMN price_name text;
ALTER TABLE reservations ADD COLUMN input_tokens bigint;
ALTER TABLE reservations ADD COLUMN cached_tokens bigint;
ALTER TABLE reservations ADD COLUMN output_tokens bigint;
ALTER TABLE reservations ADD COLUMN thought_tokens bigint;
ALTER TABLE reservations ADD COLUMN usage_source text;

CREATE INDEX reservations_job ON reservations (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX reservations_project_stage ON reservations (project_id, stage) WHERE project_id IS NOT NULL;

UPDATE reservations r SET
  job_id = j.id,
  project_id = j.project_id,
  call_kind = CASE WHEN r.idempotency_key LIKE 'job:%:gw:%' THEN 'agent_build' ELSE j.kind END,
  -- Stage from the job kind alone, never jobs.stage: this migration must apply whether or not
  -- a sibling branch's stages migration is present. Search rows keep a NULL stage here and
  -- the spend queries derive it from jobs.stage when that column exists.
  stage = CASE
    WHEN j.kind IN ('see_assist', 'import_assess', 'import_vision', 'quest_coach', 'quest_extract') THEN 'see'
    WHEN j.kind IN ('spec_turn', 'spec_revise') THEN 'spec'
    WHEN j.kind IN ('build', 'fix', 'agent_build', 'recheck') THEN 'send'
    ELSE NULL
  END
FROM jobs j
WHERE r.idempotency_key LIKE 'job:%' AND split_part(r.idempotency_key, ':', 2) = j.id::text;

UPDATE reservations SET
  project_id = split_part(idempotency_key, ':', 2)::uuid,
  call_kind = 'debrief'
WHERE idempotency_key LIKE 'debrief:%'
  AND split_part(idempotency_key, ':', 2) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
