-- Issue 7 builder, contract L1 section 3: one debrief per project, kept with the project (deleted with it).
-- state 'pending' while the one coach call runs, so a second POST waits for it instead of calling again.
CREATE TABLE debriefs (
  project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'ready')),
  source text CHECK (source IN ('coach', 'fallback')),
  body jsonb,
  packet jsonb,
  note text,
  created_at timestamptz NOT NULL
);
