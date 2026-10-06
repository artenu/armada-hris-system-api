# Fresh local database bootstrap

This procedure creates an **empty schema** on PostgreSQL 17. It does not copy
employees, users, password hashes, payroll records, or storage objects. Use a
local PostgreSQL administrator; the Node application must use the separate
`armada_app_dev` role. Never run these commands against production or Supabase.

The baseline `../baseline/000_full_schema.sql` was generated with PostgreSQL
17 `pg_dump --schema-only --format=plain --no-owner --no-comments` from the
frozen local `armada_ass_restore_test` database. It includes the standalone
`auth.users` compatibility table, `app_context`, the full business schema,
extensions, RLS, and policies. The older
`../baseline/001_restore_foundation.sql` is historical restore preparation;
**do not apply it** after the full baseline because it drops `public`.

Run the following from `armada-single-system-be` in PowerShell. Replace the
PostgreSQL binary directory if needed. Enter administrator and runtime
passwords only in local interactive prompts; never put them in commands,
`.env.example`, or Git.

```powershell
$pgBin = 'C:\Program Files\PostgreSQL\17\bin'
$psql = "$pgBin\psql.exe"

function Assert-LocalAdminDatabase($database) {
  $identity = & $psql -X -v ON_ERROR_STOP=1 -h localhost -U postgres `
    -d $database -Atc 'SELECT current_database(), current_user;'
  if ($LASTEXITCODE -ne 0 -or $identity -ne "$database|postgres") {
    throw "Unexpected database or user: $identity"
  }
}

function Invoke-BootstrapFile($database, $file) {
  Assert-LocalAdminDatabase $database
  & $psql -X -v ON_ERROR_STOP=1 -h localhost -U postgres `
    -d $database -f $file
  if ($LASTEXITCODE -ne 0) { throw "SQL file failed: $file" }
}

# Cluster-wide NOLOGIN roles required by legacy RLS policies.
Invoke-BootstrapFile postgres database/baseline/000_cluster_roles.sql

# Use a fresh database. Stop if armada_ass_dev already exists; never reset it.
Assert-LocalAdminDatabase postgres
$exists = & $psql -X -v ON_ERROR_STOP=1 -h localhost -U postgres `
  -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = 'armada_ass_dev';"
if ($LASTEXITCODE -ne 0 -or $exists -eq '1') {
  throw 'armada_ass_dev already exists or could not be checked'
}
& "$pgBin\createdb.exe" -h localhost -U postgres --owner=postgres `
  --template=template0 armada_ass_dev
if ($LASTEXITCODE -ne 0) { throw 'Database creation failed' }

Invoke-BootstrapFile armada_ass_dev database/baseline/000_full_schema.sql
Invoke-BootstrapFile armada_ass_dev database/bootstrap/001_runtime_role.sql

# Interactive prompt sets the local LOGIN password without saving it in SQL.
Assert-LocalAdminDatabase armada_ass_dev
& $psql -X -h localhost -U postgres -d armada_ass_dev
# At the psql prompt: \password armada_app_dev
# Then: \q

$migrations = Get-ChildItem database/migrations -Filter '*.sql' | Sort-Object Name
foreach ($migration in $migrations) {
  Invoke-BootstrapFile armada_ass_dev $migration.FullName
}
```

Before every database-changing step, verify that `current_database()` is the
intended **local** database and `current_user` is `postgres`. Stop on any
unexpected value. Migrations must run in filename order (currently 001–005).
The compatibility roles and runtime role script are idempotent, but the full
schema baseline and migrations are for a **fresh** database only.

Set local backend `.env` to connect to `armada_ass_dev` as `armada_app_dev`.
Do not commit `.env` or `pgpass.conf`. Check connection and privileges as that
role, run `npm test`, then run the backend and request `GET /health` on port
3001. The empty database cannot support a real login until separately
approved **synthetic** development data is available.

After the schema and migrations are ready, follow the
[synthetic local DEV seed instructions](../seeds/README.md).
They generate new local passwords per device; no copied credentials, auth
hashes, employee records, production database, or Supabase access is needed.
