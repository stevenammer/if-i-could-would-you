-- Issue 7 builder, contract v4: stage budgets for See, Spec and Send.

ALTER TABLE jobs DROP CONSTRAINT jobs_kind_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check CHECK (kind IN ('spec_turn', 'build', 'fix', 'recheck', 'agent_build', 'see_assist', 'search', 'spec_revise'));
ALTER TABLE jobs ADD COLUMN stage text CHECK (stage IN ('see', 'spec', 'send'));
ALTER TABLE jobs ADD COLUMN budget_micros bigint;   -- a Send turn's own budget (null: the v2/v3 rules alone)
ALTER TABLE approvals ADD COLUMN budget_micros bigint;

-- The whole Vision Quest document for the See stage (lib/quest.mjs shape). Null means not started.
ALTER TABLE projects ADD COLUMN quest jsonb;

-- Bounded searches for what's already out there. Results are third-party text: stored as data, shown escaped.
CREATE TABLE search_results (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage text NOT NULL CHECK (stage IN ('see', 'spec')),
  n integer NOT NULL,
  query text NOT NULL,
  results jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, stage, n)
);

-- Outside feedback pasted back from another chat. Data, never instructions.
CREATE TABLE spec_feedback (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  round integer NOT NULL,
  source text NOT NULL,
  text text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (project_id, round)
);
