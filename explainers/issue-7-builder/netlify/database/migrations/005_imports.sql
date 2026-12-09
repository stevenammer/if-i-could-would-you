-- Issue 7 builder, contract v5: bring your own context. Imported text is the reader's own data: kept with the project,
-- deleted with it, never shared. It's always wrapped as untrusted data in prompts and escaped on screens and in files.

ALTER TABLE jobs DROP CONSTRAINT jobs_kind_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check CHECK (kind IN ('spec_turn', 'build', 'fix', 'recheck', 'agent_build', 'see_assist', 'search', 'spec_revise', 'import_assess', 'import_vision'));

CREATE TABLE imports (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  n integer NOT NULL,                       -- creation order within the project
  source text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('chat', 'research', 'spec', 'notes')),
  text text NOT NULL,                       -- what's kept (trimmed to fit the 102_400-byte total)
  bytes integer NOT NULL,                   -- the extracted text's full size, before any trimming
  kept_bytes integer NOT NULL,
  trimmed boolean NOT NULL DEFAULT false,
  file_name text,                           -- the original file's name; the file itself is never kept
  privacy jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{ type, excerpt }]: excerpts are masked to 4 characters
  confirmed boolean NOT NULL DEFAULT false, -- the reader said a flagged import is ok to send
  created_at timestamptz NOT NULL,
  UNIQUE (project_id, n)
);

-- A chat export's conversations, held only until the reader picks which ones to bring in (one export at a time).
CREATE TABLE import_pending (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ref text NOT NULL,
  n integer NOT NULL,
  title text NOT NULL,
  provider text NOT NULL,
  messages integer NOT NULL,
  text text NOT NULL,
  bytes integer NOT NULL,
  file_name text,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, ref)
);

-- The latest import assessment (the import_assess job's checked result) and the reader's answers to its questions.
ALTER TABLE projects ADD COLUMN assessment jsonb;
ALTER TABLE projects ADD COLUMN adaptive jsonb;
