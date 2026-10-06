-- Run as a local PostgreSQL administrator after restoring 000_full_schema.sql.
-- Passwords are set interactively and are never stored in this repository.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'armada_app_dev') THEN
        CREATE ROLE armada_app_dev LOGIN INHERIT NOSUPERUSER NOCREATEDB
            NOCREATEROLE NOREPLICATION NOBYPASSRLS;
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_roles
        WHERE rolname = 'armada_app_dev'
          AND (NOT rolcanlogin OR NOT rolinherit OR rolsuper OR rolcreatedb
               OR rolcreaterole OR rolreplication OR rolbypassrls)
    ) THEN
        RAISE EXCEPTION 'armada_app_dev must be a nonprivileged LOGIN role with INHERIT';
    END IF;
END
$$;

GRANT authenticated TO armada_app_dev;
GRANT USAGE ON SCHEMA public, auth, app_context, extensions TO armada_app_dev;
