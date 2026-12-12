-- Thread layer (Dec 11 repair, See Spec Send model): one persistent post-and-comment thread over
-- the same project, instead of seven disconnected screens. Additive only; nothing existing
-- changes shape. Filename order places 0009 before the already-merged 0010 (context/spec), and
-- this migration depends on neither: it references only projects/jobs, which predate both.
--
-- kind: post (a stage's living post), comment (reader or AI), attachment (something brought in),
-- system (stage/assessment/build events in plain words), revision (a spec revision, diffable).
-- author: you | ai | system. AI entries carry job_id when known, so per-entry cost attribution
-- can join the ledger later without another migration. meta carries kind-specific data
-- (attachment tallies, queued state, dedupe key, costMicros when attribution lands).
-- seq is per-project, allocated under the project row lock in lib/thread.mjs.
-- The dedupe index makes lazy backfill and write-through hooks idempotent: the same event,
-- projected from stored state or appended live, lands exactly once.

CREATE TABLE thread_entries (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  stage text NOT NULL CHECK (stage IN ('see', 'spec', 'spend', 'build')),
  kind text NOT NULL CHECK (kind IN ('post', 'comment', 'attachment', 'system', 'revision')),
  author text NOT NULL CHECK (author IN ('you', 'ai', 'system')),
  body text NOT NULL,
  job_id uuid REFERENCES jobs(id) ON DELETE SET NULL,
  spec_rev integer,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL,
  UNIQUE (project_id, seq)
);
CREATE INDEX thread_entries_project_seq ON thread_entries (project_id, seq);
CREATE UNIQUE INDEX thread_entries_dedupe ON thread_entries (project_id, (meta->>'dedupeKey'))
  WHERE meta ? 'dedupeKey';
