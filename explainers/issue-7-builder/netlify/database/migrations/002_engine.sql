-- Issue 7 builder, contract v3: the agent engine ("Best"), bundle versions, honeytokens and incidents.

ALTER TABLE jobs DROP CONSTRAINT jobs_kind_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check CHECK (kind IN ('spec_turn', 'build', 'fix', 'recheck', 'agent_build'));

-- One row per engine run. The run id is the agent_build job's id when the app starts it.
CREATE TABLE engine_runs (
  run_id text PRIMARY KEY,
  input_hash text,               -- null for a run fenced by a stop that came before any start
  request jsonb,
  state text NOT NULL CHECK (state IN ('queued', 'running', 'ready', 'failed', 'stopped')),
  events jsonb NOT NULL DEFAULT '[]'::jsonb,
  bundle jsonb,
  error jsonb,
  decoys jsonb,
  max_micros bigint NOT NULL DEFAULT 0,   -- the approved cap; what the run spent lives only in the ledger (job:<run>:gw:<n>)
  calls integer NOT NULL DEFAULT 0,
  fix_used boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

-- A finished run's checked bundle (and a bundle version's files). Content is stored as given, never rewritten.
CREATE TABLE engine_files (
  run_id text NOT NULL REFERENCES engine_runs(run_id) ON DELETE CASCADE,
  path text NOT NULL,
  content bytea NOT NULL,
  PRIMARY KEY (run_id, path)
);

ALTER TABLE versions ADD COLUMN files jsonb;    -- null for a single-file (Fast) version
CREATE TABLE version_files (
  version_id uuid NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  path text NOT NULL,
  content bytea NOT NULL,
  PRIMARY KEY (version_id, path)
);

-- Tripwires. Values in `seen` are already masked to their first 4 characters.
CREATE TABLE incidents (
  id uuid PRIMARY KEY,
  at timestamptz NOT NULL,
  run_id text,
  tripwire text NOT NULL,
  seen text NOT NULL
);
CREATE TABLE incident_kill (
  id integer PRIMARY KEY CHECK (id = 1),
  tripped_at timestamptz
);
INSERT INTO incident_kill (id) VALUES (1);

-- Host decoy files (canaries) this deployment planted.
CREATE TABLE honey_files (
  path text PRIMARY KEY,
  canary text NOT NULL,
  created_at timestamptz NOT NULL
);
