-- Issue 7 builder, CONTRACT_HOSTING: the engine worker's role reads projects but never writes them. A finished build
-- moves the project's current version through this one function, which runs as its owner and can change only those
-- two columns of one project. The app uses it too, so both write the same way.
CREATE OR REPLACE FUNCTION i7_set_current_version(p_project uuid, p_n integer, p_at timestamptz) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE projects SET current_version = p_n, updated_at = p_at WHERE id = p_project;
$$;
REVOKE ALL ON FUNCTION i7_set_current_version(uuid, integer, timestamptz) FROM PUBLIC;
