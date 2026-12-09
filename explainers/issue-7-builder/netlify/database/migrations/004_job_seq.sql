-- A total creation order for jobs. created_at can tie (a frozen or coarse clock), so "the latest job" is chosen by
-- this sequence, never by the timestamp alone.
ALTER TABLE jobs ADD COLUMN seq bigint GENERATED ALWAYS AS IDENTITY;
CREATE INDEX jobs_project_seq ON jobs (project_id, seq DESC);
