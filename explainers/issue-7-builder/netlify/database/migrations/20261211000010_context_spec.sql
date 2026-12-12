-- Context integrity (Dec 11 repair, track A2): the assessment's explicit state, the spec seed's
-- provenance, and spec revision history. All three are additive; nothing existing changes shape.
-- assessment_state: { status, reason, message, importIds, jobId, updatedAt } — why what the reader
--   brought has or has not been read yet, persisted so "not yet read" is never silent.
-- spec_meta: { seeded, source, at, fields, clipped, assumptions, conflicts } — a deterministic seed
--   is a draft the reader can edit; assumptions and conflicts ride here, never inside the spec.
-- spec_revisions: one row per recorded spec change (seed, coach draft, imported plan), so the
--   living spec has a history instead of only a counter and a hash.

ALTER TABLE projects ADD COLUMN assessment_state jsonb;
ALTER TABLE projects ADD COLUMN spec_meta jsonb;

CREATE TABLE spec_revisions (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rev integer NOT NULL,
  hash text NOT NULL,
  spec jsonb NOT NULL,
  source text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (project_id, rev)
);
CREATE INDEX spec_revisions_project ON spec_revisions (project_id, rev);
