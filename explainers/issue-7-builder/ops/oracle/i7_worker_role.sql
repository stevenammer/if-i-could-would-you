-- The engine worker's own Postgres role on the builder's Netlify DB (CONTRACT_HOSTING section 2).
-- Run once, by the owner, against the Netlify DB with an owner connection, after the migrations:
--   psql "$OWNER_DATABASE_URL" -v ON_ERROR_STOP=1 -v i7_worker_password="$(openssl rand -base64 32 | tr -d '/+=')" -f i7_worker_role.sql
-- Then put that password in the worker's I7_WORKER_DATABASE_URL (/etc/i7-worker/worker.env on Oracle, root 600).
-- Re-running is safe: it resets the grants to exactly this list.
--
-- What the contract names: jobs, reservations, the ledger tables, versions and bundle files, incidents, the kill
-- switch and engine state; section 6 adds projects and visitors, read-only, for guard(). What the job code also needs,
-- each the narrowest grant that works, marked EXTRA: approvals (read the approved cap), switches (read the pause
-- switches the contract says to honor), events (count a new version), honey_files (register the host decoys'
-- canaries), and EXECUTE on i7_set_current_version (migration 006), the only way it moves a project's current version.
-- Nothing else: no shares, reports, imports or stage tables, no write to projects or visitors, no DELETE anywhere.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'i7_worker') THEN CREATE ROLE i7_worker NOLOGIN; END IF;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM i7_worker;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM i7_worker;
REVOKE CREATE ON SCHEMA public FROM i7_worker;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM i7_worker;
GRANT USAGE ON SCHEMA public TO i7_worker;

-- Named by the contract.
GRANT SELECT, UPDATE ON jobs TO i7_worker;
GRANT SELECT, INSERT, UPDATE ON reservations TO i7_worker;
GRANT SELECT, INSERT, UPDATE ON ledger_total, ledger_days, ledger_network_days, ledger_people TO i7_worker;
GRANT SELECT, INSERT ON versions, version_files TO i7_worker;
GRANT SELECT, INSERT, UPDATE ON engine_runs, engine_files TO i7_worker;
GRANT SELECT, INSERT ON incidents TO i7_worker;
GRANT SELECT, UPDATE ON incident_kill TO i7_worker;

-- Section 6: read-only, for guard().
GRANT SELECT ON projects, visitors TO i7_worker;

-- EXTRA, narrowest that works (see the header).
GRANT SELECT ON approvals TO i7_worker;
GRANT EXECUTE ON FUNCTION i7_set_current_version(uuid, integer, timestamptz) TO i7_worker;
GRANT SELECT ON switches TO i7_worker;
GRANT INSERT ON events TO i7_worker;
GRANT USAGE ON SEQUENCE events_id_seq TO i7_worker;
GRANT SELECT, INSERT, UPDATE ON honey_files TO i7_worker;
-- EXTRA (Dec 11 thread layer): append its own build outcome entries; no update/delete, no imports.
GRANT SELECT, INSERT ON thread_entries TO i7_worker;

-- Login last (the tests apply everything above and skip this line).
ALTER ROLE i7_worker LOGIN CONNECTION LIMIT 8 PASSWORD :'i7_worker_password';
