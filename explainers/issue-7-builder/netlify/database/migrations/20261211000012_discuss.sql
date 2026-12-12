-- Build/Spend conversation (Dec 11): a 'discuss' job is one grounded discussion reply in
-- the thread (Spend it! options/estimates, Build it! plan questions and proposed plan
-- revisions). It never builds, never mutates a running job, and reserves/settles through
-- the same ledger caps as every other call (attributed to the Send stage). Additive only:
-- one more allowed job kind; no amounts, caps or policies change.
ALTER TABLE jobs DROP CONSTRAINT jobs_kind_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check CHECK (kind IN ('spec_turn', 'build', 'fix', 'recheck', 'agent_build', 'see_assist', 'search', 'spec_revise', 'import_assess', 'import_vision', 'quest_coach', 'quest_extract', 'discuss'));
