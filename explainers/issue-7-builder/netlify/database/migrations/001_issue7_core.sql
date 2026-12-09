-- Issue 7 builder, core schema. Applied once, in order, to an empty database (Netlify DB on deploy; PGlite in tests).
-- Money lives only in the ledger tables (ledger_* and reservations); no per-visitor or per-network spend columns (round 10).

CREATE TABLE visitors (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  net_hash text,
  under18 boolean NOT NULL DEFAULT false,
  free_recoveries_used integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL
);

-- Ledger cap rows. Each reserve updates them in a fixed order (total, day, network, person) with conditional UPDATEs
-- inside one transaction; a zero-row update rolls the whole reserve back.
CREATE TABLE ledger_total (
  id integer PRIMARY KEY CHECK (id = 1),
  reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  settled_micros bigint NOT NULL DEFAULT 0 CHECK (settled_micros >= 0)
);
INSERT INTO ledger_total (id) VALUES (1);
CREATE TABLE ledger_days (
  day_et date PRIMARY KEY,
  reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  settled_micros bigint NOT NULL DEFAULT 0 CHECK (settled_micros >= 0)
);
CREATE TABLE ledger_network_days (
  net_hash text NOT NULL,
  day_et date NOT NULL,
  reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  settled_micros bigint NOT NULL DEFAULT 0 CHECK (settled_micros >= 0),
  PRIMARY KEY (net_hash, day_et)
);
CREATE TABLE ledger_people (
  visitor_id text PRIMARY KEY,
  reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  settled_micros bigint NOT NULL DEFAULT 0 CHECK (settled_micros >= 0)
);
CREATE TABLE reservations (
  id uuid PRIMARY KEY,
  idempotency_key text NOT NULL UNIQUE,
  visitor_id text,
  net_hash text,
  day_et date NOT NULL,
  payer text NOT NULL CHECK (payer IN ('reader', 'site')),
  micros bigint NOT NULL CHECK (micros >= 0),
  actual_micros bigint,
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'settled', 'released', 'expired')),
  provider_request_started_at timestamptz,
  provider_request_id text,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  settled_at timestamptz
);
CREATE INDEX reservations_pending ON reservations (expires_at) WHERE state = 'reserved';

CREATE TABLE projects (
  id uuid PRIMARY KEY,
  visitor_id uuid NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  skin text NOT NULL DEFAULT 'forum' CHECK (skin IN ('forum', 'terminal')),
  see jsonb,
  spec jsonb,
  spec_rev integer NOT NULL DEFAULT 0,
  coach jsonb NOT NULL DEFAULT '[]'::jsonb,
  coach_turns integer NOT NULL DEFAULT 0,
  current_version integer,
  fixes_since_confirm integer NOT NULL DEFAULT 0,
  keep boolean NOT NULL DEFAULT false,
  recovery_hash text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX projects_visitor ON projects (visitor_id, created_at);

CREATE TABLE approvals (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  spec_hash text NOT NULL,
  spec_rev integer NOT NULL,
  source_version integer,
  tier text NOT NULL CHECK (tier IN ('fast', 'best')),
  operation text NOT NULL CHECK (operation IN ('build', 'fix')),
  provider text NOT NULL,
  max_micros bigint NOT NULL,
  job_id uuid,
  created_at timestamptz NOT NULL
);

-- The model_jobs shape from Interview Coach: start once, server status is authoritative, retryable error codes.
CREATE TABLE jobs (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  visitor_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('spec_turn', 'build', 'fix', 'recheck')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'blocked', 'safety_rule', 'check_pending', 'resting')),
  idempotency_key text NOT NULL,
  tier text NOT NULL DEFAULT 'fast',
  target_version integer,
  approval_id uuid,
  spec_rev integer,
  input_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_json jsonb,
  error_code text,
  message text,
  attempts integer NOT NULL DEFAULT 0,
  provider_request_started_at timestamptz,
  heartbeat_at timestamptz,
  net_hash text,
  net48_hash text,
  created_at timestamptz NOT NULL,
  started_at timestamptz,
  finished_at timestamptz
);
-- One build per version: a live or finished job owns its idempotency key; failed ones free it for a retry.
CREATE UNIQUE INDEX jobs_idempotency_live ON jobs (idempotency_key) WHERE status IN ('queued', 'running', 'done', 'check_pending');
CREATE INDEX jobs_project ON jobs (project_id, created_at);
CREATE INDEX jobs_hourly ON jobs (created_at, net48_hash);

CREATE TABLE versions (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  n integer NOT NULL,
  html text NOT NULL,          -- validated gift HTML ("use strict" added), what a fix sends back to the model
  raw text NOT NULL,           -- the stored raw document: html plus meta CSP, generator and error reporter (inject.mjs)
  summary text,
  cost_micros bigint NOT NULL DEFAULT 0,
  validator_result jsonb,
  moderation text NOT NULL DEFAULT 'pending' CHECK (moderation IN ('pending', 'allowed', 'hosting_restricted', 'prohibited')),
  taken_down boolean NOT NULL DEFAULT false,
  checksum text NOT NULL,
  acked_at timestamptz,
  created_at timestamptz NOT NULL,
  UNIQUE (project_id, n)
);

CREATE TABLE shares (
  id text PRIMARY KEY,
  version_id uuid NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  manage_hash text NOT NULL,
  manage_sealed text NOT NULL,
  disabled boolean NOT NULL DEFAULT false,
  reports integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  UNIQUE (version_id)
);

CREATE TABLE reports (
  id uuid PRIMARY KEY,
  share_id text NOT NULL,
  version_id uuid,
  reporter_hash text NOT NULL,
  category text NOT NULL,
  note text,
  review_status text NOT NULL DEFAULT 'new',
  action_taken text,
  created_at timestamptz NOT NULL,
  UNIQUE (share_id, reporter_hash)
);

-- Four server-side switches (6.15): DB flags, no redeploy.
CREATE TABLE switches (
  name text PRIMARY KEY CHECK (name IN ('pause_generation', 'pause_shares', 'pause_execution')),
  on_since timestamptz
);

-- Counts only, no text (6.8).
CREATE TABLE events (
  id bigserial PRIMARY KEY,
  kind text NOT NULL,
  project_id uuid,
  created_at timestamptz NOT NULL
);
