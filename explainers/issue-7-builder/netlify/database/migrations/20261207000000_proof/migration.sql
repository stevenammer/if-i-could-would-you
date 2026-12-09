CREATE TABLE proof_heartbeats (run_id text NOT NULL, n int NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (run_id, n));
CREATE TABLE proof_caps (name text PRIMARY KEY, cap bigint NOT NULL, reserved bigint NOT NULL DEFAULT 0);
