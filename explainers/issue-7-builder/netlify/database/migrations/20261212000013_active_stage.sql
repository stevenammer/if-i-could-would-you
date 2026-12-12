-- Persisted active stage (Dec 12): stages advance see -> spec -> spend -> build and
-- earlier stages lock. Nullable: legacy projects derive their stage from stored
-- state (version/send job => build, approval => spend, spec/answers/coach => spec,
-- else see) until an advance or a build/fix authorization persists it.
ALTER TABLE projects ADD COLUMN active_stage text
  CHECK (active_stage IN ('see', 'spec', 'spend', 'build'));
