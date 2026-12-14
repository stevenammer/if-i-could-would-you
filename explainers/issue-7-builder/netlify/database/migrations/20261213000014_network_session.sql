-- Red team Dec 13 (Track A/B2/B3): server-side session expiry/revocation, approval expiry,
-- and preview-cap revocation epoch. Existing sessions get a fresh 1-year horizon from deploy
-- (Steven, Dec 13: the 1-year session stays, no shortening);
-- existing unused approvals expire 24 hours after they were created (code also enforces that
-- for any row this backfill misses).
ALTER TABLE visitors ADD COLUMN session_expires_at timestamptz;
ALTER TABLE visitors ADD COLUMN session_revoked_at timestamptz;
UPDATE visitors SET session_expires_at = now() + interval '1 year' WHERE session_expires_at IS NULL;

ALTER TABLE approvals ADD COLUMN expires_at timestamptz;
UPDATE approvals SET expires_at = created_at + interval '24 hours' WHERE expires_at IS NULL;

-- Bumped when a share is disabled: preview capabilities minted before the bump stop verifying.
ALTER TABLE versions ADD COLUMN preview_epoch integer NOT NULL DEFAULT 0;
