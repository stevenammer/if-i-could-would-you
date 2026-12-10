-- The Vision Quest coach: an adaptive interview (ported from Issue 4's Context Vision Quest, ask-core.mjs) that
-- replaces the static questionnaire in the reader journey. Its state lives on the project, like See's: the
-- transcript, what it has settled, the assumptions it is carrying, and whether it has handed over to Spec.

ALTER TABLE jobs DROP CONSTRAINT jobs_kind_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check CHECK (kind IN ('spec_turn', 'build', 'fix', 'recheck', 'agent_build', 'see_assist', 'search', 'spec_revise', 'import_assess', 'import_vision', 'quest_coach', 'quest_extract'));

ALTER TABLE projects ADD COLUMN quest_coach jsonb;
