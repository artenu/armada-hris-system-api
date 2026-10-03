# Armada Single System Backend Migration

## Project goal

Migrate Armada Single System from:

- Supabase PostgreSQL
- Supabase Auth
- Supabase Storage
- frontend directly using supabase-js

to:

- Node.js 20
- JavaScript ES Modules
- Fastify
- PostgreSQL 17
- pg
- Zod
- Vitest

Frontend and backend are separate repositories.

This repository is BACKEND ONLY.

## Critical migration rules

1. Do not touch production unless explicitly instructed.
2. Production is read-only during migration.
3. Development database:
   `armada_ass_dev`
4. Application database role:
   `armada_app_dev`
5. Never use PostgreSQL superuser from application runtime.
6. Never put passwords, JWT secrets, database dumps, auth hashes,
   production storage, or `.env` into Git.
7. Do not convert this backend to TypeScript.
8. Use JavaScript ES Modules.
9. All database schema changes must be version-controlled SQL migrations.
10. Do not manually ALTER production.
11. Preserve existing behavior first. Refactoring comes later.
12. PostgreSQL RLS must remain enabled during migration.
13. Backend authorization must also be explicit; do not rely only on RLS.
14. Every user keeps the same UUID from Supabase.
15. Do not migrate Supabase internal auth infrastructure such as:
    sessions, identities, MFA internals, OAuth, WebAuthn, SCIM, etc.
16. `auth.users` is now an application-owned compatibility table,
    not Supabase Auth.
17. Never expose `encrypted_password`.
18. Never log passwords, refresh tokens, JWT secrets, or password hashes.
19. Use parameterized SQL.
20. Before making a destructive change, stop and explain it.

## Validated database state

Standalone PostgreSQL restore has already been validated.

Production/source reconciliation:

- public base tables: 172
- public views: 15
- application/business functions: 459
- RLS policies: 250
- auth users: 30
- app users: 30
- user roles: 34
- broken auth/app user links: 0
- storage objects backed up: 162
- all 172 public table row counts reconciled successfully

Extensions currently required:

- btree_gist
- pg_trgm
- pgcrypto

Do not add pg_net unless a demonstrated runtime dependency is found.

## Authentication compatibility

`app_context.current_user_id()` reads:

    current_setting('app.user_id', true)

`auth.uid()` wraps that function.

Node must establish user context inside a transaction.

Preferred pattern:

    BEGIN

    SELECT set_config('app.user_id', $1, true)

    ... authenticated SQL ...

    COMMIT

Do not interpolate UUID into SQL strings.

## RLS validation already completed

For a normal employee:

- auth.uid() returned correct UUID
- is_super_admin() returned false
- visible app_users rows = 1
- other users visible = 0
- only that user's role was visible

For a super_admin, existing RLS intentionally permits reading all
app_users and user_roles.

Do not change these policies during initial migration.

## Existing account model

public.app_users columns:

- user_id
- employee_id
- email
- full_name
- status
- must_change_password
- mfa_required
- last_seen_at
- created_at
- updated_at
- avatar_path

Account status enum:

- invited
- active
- suspended
- disabled

Role enum:

- super_admin
- function_admin
- employee

public.user_roles contains:

- id
- user_id
- role
- function_code
- company_id
- valid_from
- valid_until
- granted_by
- created_at

## Auth database state

`auth.refresh_sessions` has been created.

Application role has only required privileges for current auth work.

Legacy passwords are bcrypt hashes.

Password verification should use bcrypt in Node.

Do not require existing users to reset their passwords just because
Supabase Auth is being removed.

## Target auth architecture

Login:

    POST /api/auth/login
       ↓
    validate request
       ↓
    lookup auth.users by email
       ↓
    bcrypt.compare()
       ↓
    validate account state
       ↓
    BEGIN
       ↓
    set_config('app.user_id', user UUID, true)
       ↓
    fetch app_users WHERE user_id = $1
       ↓
    fetch active user_roles WHERE user_id = $1
       ↓
    COMMIT
       ↓
    access JWT
       +
    opaque refresh token

Access token:

- JWT
- short lived
- default 15 minutes

Refresh token:

- cryptographically random opaque token
- HttpOnly cookie
- database stores only SHA-256 hash
- default lifetime 7 days

Do not store raw refresh tokens in PostgreSQL.

## Account handling

Reject login when:

- auth user deleted
- currently banned
- anonymous
- app_users.status = disabled
- app_users.status = suspended

If:

    must_change_password = true

login may succeed but response must inform frontend that password
change is required.

If:

    mfa_required = true

do not silently bypass MFA. Stop before changing behavior unless the
existing MFA flow has been audited.

Behavior for `invited` accounts must be verified against the existing
application before changing it.

## Backend structure

Use modular structure:

    src/
      config/
      database/
      modules/
        health/
        auth/
        employees/
        attendance/
        payroll/
        recruitment/
        kpi/
        assessment/
        fleet/
        training/
        travel/
        inventory/
      middleware/
      shared/
      storage/
      integrations/
      app.js
      server.js

For auth use:

    src/modules/auth/
      auth.routes.js
      auth.controller.js
      auth.service.js
      auth.repository.js
      auth.schema.js
      auth.tokens.js

Maintain separation:

    routes
      -> controller
      -> service
      -> repository
      -> PostgreSQL

## Current validated backend

Health endpoint already works:

    GET /health

Expected database:

    armada_ass_dev

Expected application DB user:

    armada_app_dev

Do not break the health endpoint.

## Required workflow

For each task:

1. Inspect existing files first.
2. Inspect `git status`.
3. Explain the intended change briefly.
4. Make the smallest safe change.
5. Run relevant tests/checks.
6. Run health check when backend startup is affected.
7. Review `git diff`.
8. Do not commit unless requested.
9. Stop if production credentials or destructive production operations
   would be required.