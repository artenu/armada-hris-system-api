-- ARMADA Single System
-- Restore-test foundation
-- Supabase replacement compatibility layer

DROP SCHEMA IF EXISTS public CASCADE;

CREATE SCHEMA extensions;
CREATE SCHEMA auth;
CREATE SCHEMA app_context;

-- PostgreSQL-native dependencies
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- =========================================================
-- APPLICATION-OWNED USER IDENTITY
-- This is NOT Supabase Auth.
-- UUIDs are preserved from the legacy Supabase installation.
-- =========================================================

CREATE TABLE auth.users (
    id uuid PRIMARY KEY,

    email text NOT NULL,
    encrypted_password text NOT NULL,

    email_confirmed_at timestamptz,
    phone text,
    phone_confirmed_at timestamptz,
    last_sign_in_at timestamptz,

    raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
    raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,

    created_at timestamptz NOT NULL,
    updated_at timestamptz,

    banned_until timestamptz,
    deleted_at timestamptz,

    is_anonymous boolean NOT NULL DEFAULT false
);

CREATE UNIQUE INDEX auth_users_email_lower_uq
    ON auth.users (lower(email))
    WHERE deleted_at IS NULL;

-- =========================================================
-- REQUEST / USER CONTEXT
-- Node.js will populate app.user_id inside a DB transaction.
-- =========================================================

CREATE OR REPLACE FUNCTION app_context.current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(
        current_setting('app.user_id', true),
        ''
    )::uuid;
$$;

-- Temporary compatibility wrapper for legacy SQL/RLS.
CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
    SELECT app_context.current_user_id();
$$;
