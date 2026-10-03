-- ARMADA Single System
-- Authentication runtime infrastructure

CREATE TABLE IF NOT EXISTS auth.refresh_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id uuid NOT NULL
        REFERENCES auth.users(id)
        ON DELETE CASCADE,

    token_hash text NOT NULL UNIQUE,

    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,

    user_agent text,
    ip_address inet
);

CREATE INDEX IF NOT EXISTS refresh_sessions_user_id_idx
    ON auth.refresh_sessions(user_id);

CREATE INDEX IF NOT EXISTS refresh_sessions_expires_at_idx
    ON auth.refresh_sessions(expires_at);

GRANT SELECT (
    id,
    email,
    encrypted_password,
    email_confirmed_at,
    banned_until,
    deleted_at,
    is_anonymous
)
ON auth.users
TO armada_app_dev;

GRANT UPDATE (
    encrypted_password,
    last_sign_in_at,
    updated_at
)
ON auth.users
TO armada_app_dev;

GRANT SELECT
ON public.app_users, public.user_roles
TO armada_app_dev;

GRANT SELECT, INSERT, UPDATE, DELETE
ON auth.refresh_sessions
TO armada_app_dev;