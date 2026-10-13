-- Run only as postgres inside the explicitly approved armada_ass_prod database.
-- Set the LOGIN password separately with psql \password armada_app_prod.
DO $$ BEGIN
  IF current_database() <> 'armada_ass_prod' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'armada_ass_prod/postgres required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'armada_app_prod') THEN
    CREATE ROLE armada_app_prod LOGIN INHERIT NOSUPERUSER NOCREATEDB
      NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'armada_app_prod'
    AND (NOT rolcanlogin OR NOT rolinherit OR rolsuper OR rolcreatedb
      OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'armada_app_prod is not a restricted runtime role';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated'
    AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb
    AND NOT rolcreaterole AND NOT rolbypassrls) THEN
    RAISE EXCEPTION 'restricted authenticated NOLOGIN role required';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m
    JOIN pg_roles member ON member.oid = m.member
    JOIN pg_roles parent ON parent.oid = m.roleid
    WHERE member.rolname = 'armada_app_prod' AND parent.rolname <> 'authenticated'
  ) THEN
    RAISE EXCEPTION 'armada_app_prod has an unexpected role membership';
  END IF;
END $$;

REVOKE ALL ON DATABASE armada_ass_prod FROM PUBLIC;
GRANT CONNECT ON DATABASE armada_ass_prod TO armada_app_prod;
GRANT authenticated TO armada_app_prod;
GRANT USAGE ON SCHEMA public, auth, app_context, extensions TO armada_app_prod;
