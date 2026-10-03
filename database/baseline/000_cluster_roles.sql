-- ARMADA Single System
-- PostgreSQL cluster roles required by legacy RLS policies.
-- These are NOLOGIN compatibility/group roles.

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_roles WHERE rolname = 'authenticated'
    ) THEN
        CREATE ROLE authenticated NOLOGIN NOSUPERUSER;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_roles WHERE rolname = 'anon'
    ) THEN
        CREATE ROLE anon NOLOGIN NOSUPERUSER;
    END IF;
END
$$;