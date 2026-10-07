# Synthetic local development seed

This seed is exclusively for localhost:5432/armada_ass_dev. It uses fictional fixed UUIDs and data from dev-fixtures.json. It does not contact Supabase or production, change the schema, disable RLS/constraints/triggers, grant extra runtime privileges, or insert payroll, compensation, bank, tax, BPJS or grade data.

## Accounts and expected access

| Username | Normalized auth email | State/role | Access |
| --- | --- | --- | --- |
| dev.employee | dev.employee@auth.ass.armada.internal | active; employee | Login, /api/auth/me and own /api/me/profile. Directory/reference endpoints return 403. |
| dev.hcga | dev.hcga@auth.ass.armada.internal | active; function_admin with function_code HCGA | Login and own profile; Employee Directory and reference endpoints available. No super_admin role. |
| dev.disabled | dev.disabled@auth.ass.armada.internal | disabled; no employee or role required | Correct-password login returns 401 INVALID_CREDENTIALS. |

Both active accounts explicitly have must_change_password=false and mfa_required=false. The employee fixture links to a unique employee and the fictional organization chain company → department → division → position. One work location, one employment type and two domicile addresses exercise profile/reference rendering. Region/address codes, coordinates and postal codes remain NULL. positions.grade_id is NULL; grades was inspected and requires id/code/name/rank, but a grade is unnecessary for these slices.

All auth UUIDs are freshly generated synthetic UUIDs. They are reused consistently across auth.users, app_users and user_roles. Synthetic work-email addresses use example.test; login emails follow the existing internal username normalization. No real employee names, identifiers, contact details or addresses are used.

## Run explicitly

Prerequisites: PostgreSQL 17, the full database baseline, bootstrap runtime role and migrations 001–007; backend npm dependencies installed. Keep the backend .env configured for the runtime role armada_app_dev. Seeding is separate from startup, tests, migrations and CI.

From armada-single-system-be, with Node.js/npm on PATH:

```powershell
node scripts/seed-dev.mjs
```

The runner reads the ignored backend .env for NODE_ENV, DB_HOST, DB_PORT and DB_NAME. These must be development, localhost, 5432 and armada_ass_dev exactly. It rejects DATABASE_URL and command-line arguments. Administrator access is used only for inserting the seed: provide the LOCAL postgres password through DEV_SEED_ADMIN_PASSWORD, or use the existing ignored database/private/admin-password.txt. No admin password is embedded in the runner or command line. Application runtime continues using armada_app_dev.

On a fresh device, install Node.js >=22.13 and PostgreSQL 17, clone this
repository, follow [the database bootstrap](../bootstrap/README.md), and run
npm ci in both project directories. Create an ignored backend .env from
.env.example, using HOST=localhost, PORT=3001, DB_HOST=localhost,
DB_NAME=armada_ass_dev, DB_USER=armada_app_dev, the newly set local runtime
password, a newly generated local JWT secret, and
FRONTEND_ORIGIN=http://localhost:5173.

Supply the fresh device's LOCAL postgres password without putting it in
command history:

    $localAdminPassword = Read-Host 'LOCAL postgres password' -AsSecureString
    $env:DEV_SEED_ADMIN_PASSWORD = [System.Net.NetworkCredential]::new('', $localAdminPassword).Password
    try { node scripts/seed-dev.mjs }
    finally { Remove-Item Env:DEV_SEED_ADMIN_PASSWORD }

Passwords for the synthetic accounts are generated on that device; do not
copy this device's private files. Start the backend with npm start. In the
frontend, create ignored cpanel/.env.local with VITE_STANDALONE_AUTH=true and
VITE_API_BASE_URL=http://localhost:3001, then run:

    node node_modules/vite/bin/vite.js --config vite.cpanel.config.ts --host localhost --port 5173 --strictPort

The broader historical vinext configuration is not needed for this workflow.

This device already has an optional private portable-toolchain helper; it is
not committed or required on a fresh device. To use it here, open PowerShell:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -NoExit -File C:\ArmadaSystem\ASS\armada-single-system-be\database\private\toolchain.ps1
```

Optional password inputs are the process environment variables DEV_SEED_EMPLOYEE_PASSWORD, DEV_SEED_HCGA_PASSWORD and DEV_SEED_DISABLED_PASSWORD. Do not put their values in scripts, shell history, tracked files or this README. If absent, the runner generates independent strong random passwords locally. Supplied/generated passwords must satisfy the existing password-change rules, including at most 72 UTF-8 bytes. Hashes are computed in Node with bcrypt cost 12 and passed as SQL parameters; neither passwords nor hashes are printed.

Local login credentials are written exclusively to:

```text
database/private/dev-seed-credentials.local.txt
```

On this device that is C:\ArmadaSystem\ASS\armada-single-system-be\database\private\dev-seed-credentials.local.txt. The runner verifies Git ignores the path, refuses to overwrite an existing file, and restricts file access to the Windows developer account (POSIX mode 0600 on other platforms). Each username is followed by its local password in this private file. Never commit or share it. Backend .gitignore already ignores database/private/; no new ignore rule is required.

## Safety and repeatability

Before connecting, the runner validates the exact DEV host/name/port/environment and fixture columns, identities, roles and relationships. On connection, it verifies current_database/current_user and the server's loopback address. It verifies business-table RLS and the nonprivileged authenticated runtime-role setup.

One SERIALIZABLE transaction with an advisory lock covers all inserts. Identity is checked again before the insertion batch. Tables are inserted in dependency order; existing role-audit/status triggers stay active. Values are parameterized, and table/column identifiers come from a fixed allowlist. After insertion, every fixture row is re-read and verified before the credential file is created exclusively and the transaction commits. A database or credential-writing failure rolls back all inserted application/audit rows.

The runner scans public/auth base tables. The first run requires empty fixture tables and no unrelated application rows. A partial fixture, unexpected rows or fixture drift causes a safe stop with no UPDATE/DELETE/TRUNCATE/schema patch. On rerun, exact known synthetic records produce already-seeded without creating credentials, rehashing passwords or changing rows. Refresh sessions and authorization audit rows belonging to fixture identities are permitted, so normal local login/logout does not prevent reruns. Unrelated session/audit identities are refused. Employee financial/identity fields must stay NULL.

The password column is intentionally excluded from fixture comparison: a deliberate local password change is never overwritten by a rerun. If a credential file is missing after a successful seed, rerunning cannot recover or replace the original password. Request a separate reviewed local recovery/reset operation. If COMMIT reports an ambiguous result, the runner keeps the credential file and stops with COMMIT_OUTCOME_REQUIRES_VERIFICATION; inspect the local state before any retry. Never delete existing data or reset the database just to rerun this seed.

## Counts after a fresh seed

Fixture v3 adds fictional Operations scheduling/request metadata and sets the
synthetic employee's direct manager to dev.hcga (both joined 2024-01-01). A complete
v2 seed upgrades transactionally (`operations-upgraded`) without touching hashes
or the private credentials file. Leave entitlement is generated by legacy SQL
on demand; no balance is hard-coded. Workflow rows/notifications are allowed only
for fixture identities. See [Operations Phase 1](../operations-phase1.md).

Fixture v4 (Phase 2) adds one fictional training category (`DEV-TRAINING`) and one
fictional company whose code is `ALI`: the unchanged legacy
`recruit_hcga_candidate_as_employee()` hard-codes that company code, and
`employees.company_id` is NOT NULL. A complete v3 seed upgrades transactionally
(`phase2-upgraded`) without touching hashes or the credentials file; older
upgrade paths add the same rows. Phase 2 workflow rows created through the API
are allowed on rerun only when synthetic: DEV-named requisitions, candidates,
work instructions, assets and training sessions; handovers, inventory
handovers/receipts, participants and trips owned by fixture employees; and
employees recruited from DEV candidates with `DEV-` numbers. Candidate profiles
must keep identity, NPWP and bank numbers NULL. See [Phase 2](../phase2-operations.md).

Fixture v5 (Phase 3) adds a fictional Director login (`dev.director`, employee
`DEV-EMP-003`, real `function_admin`/`DIRECTOR` role). A complete v4 seed upgrades
with `director-upgraded`: only the Director password is generated (or read from
`DEV_SEED_DIRECTOR_PASSWORD`), hashed and appended to the private credential
file; existing hashes and entries are untouched, and a failed append rolls back.
It also adds configuration rows no legacy function creates — KPI period
`DEV-KPI-2026-09`, the `PEOPLE-REVIEW` assessment policy and three DEV
org-assessment questions — inserted once by id (`config-upgraded`) and never
updated, because workflows legitimately change e.g. the period status. Phase 3
workflow rows are accepted only for DEV-numbered employees and DEV-named units,
drivers (identity/bank NULL), tires, vehicles, cycles and KPI templates. See
[Phase 3](../phase3-operations.md).

The fixture retains one fictional Attendance geofence at 0,0 with a 100m
radius. Attendance daily/raw-log rows belonging only to fixture employees are
allowed on reruns. No attendance period is seeded; period creation can trigger payroll.
See [Employee Attendance V1](../attendance-employee-v1.md) for the preserved GPS
rules and repeat-safe opt-in local integration verification.

| Table | Rows |
| --- | ---: |
| auth.users | 4 |
| public.app_users | 4 |
| public.employees | 3 |
| public.user_roles | 3 |
| public.employee_addresses | 2 |
| companies | 2 (DEV-COMPANY, fictional ALI) |
| departments/divisions/positions/work_locations/employment_types | 1 each |
| public.grades | 0 |
| public.attendance_geofences | 1 |
| shifts / work_calendars / weekly_shift_patterns | 1 each |
| weekly_shift_pattern_days | 7 |
| employee_pattern_assignments | 2 |
| request_types | 3 |
| config: kpi_periods / assessment_policies / assessment_questions | 1 / 1 / 3 |
| training_categories | 1 |

Role-audit rows are generated by the existing trigger, and refresh sessions are created by actual local login. The seed does not manually generate sessions, tokens or audit records.

## Validation

```powershell
npm.cmd test
```

The seed safety tests use a transaction double and do not automatically modify a development database. They cover host/database/environment/user guards; connected-server identity; credential-free fixtures; employee/account/role/status linkage; password generation and actual cost-12 hashing; parameterized allowlisted inserts; idempotency; rollback on database/file failures; refusal of existing non-synthetic rows, fixture drift, financial fields and disabled RLS.

On 6 October 2026 this device was additionally verified against real local PostgreSQL: a deliberate credential-write failure rolled back every fixture and role-audit row; the normal seed succeeded; rerunning returned already-seeded and left the credential file and all stored hashes unchanged. All 90 backend tests passed. Local HTTP verification covered both active logins, /api/auth/me, own profiles/addresses, six reference kinds, employee 403 versus HCGA Directory access/filtering, disabled-account 401 and logout. READ ONLY runtime-role checks confirmed employee self-only visibility and existing HCGA employee visibility. No passwords were entered automatically into a browser.

Backend http://localhost:3001 and frontend http://localhost:5173 remain running with VITE_STANDALONE_AUTH=true. Open the ignored local credentials file yourself to manually test login → Profil Saya and HCGA → Employee Directory. Do not use production credentials.
