# ASS V17 production database preparation

Status: schema path rehearsed on isolated PostgreSQL 17 clusters only. The real
`armada_ass_prod` cluster on port 55442 has not been started or accessed. Data
cutover from Supabase is **not ready** and requires a separate approved plan.

## Boundaries and role model

The production database name is exactly `armada_ass_prod`. The database owner
and migration administrator is `postgres`. The backend connects as
`armada_app_prod`, a LOGIN role with no superuser, database/role creation,
replication, or BYPASSRLS privilege. It inherits the `authenticated` NOLOGIN
compatibility role used by existing RLS policies. It receives only the schema,
column, table, and function grants required by the application. It cannot
create objects in `public` or directly read payroll compensation tables. Its
password is set separately using `psql \password armada_app_prod`; no password
is stored in migrations or source control. Production requires the backend's
`DB_USER=armada_app_prod` and `DB_NAME=armada_ass_prod` in private host config.

`scripts/production-db.mjs` requires explicit loopback host, port, target name,
admin user, and PostgreSQL system identifier before any connection. It rejects
other database names. The production transform reads migrations 001–033 from
source. Migrations 001–005 contain no database guard; 006–032 have DEV-only
guards and 033 permits DEV/staging. The runner substitutes each guarded file's
single database guard with an exact
production guard, and substitutes `armada_app_dev` grants with
`armada_app_prod` grants in memory. Original DEV/staging files remain unchanged.
Each migration and its SHA-256 source/execution hashes are recorded atomically
in `public.ass_migration_history`. Repeated runs skip matching hashes and stop
on a changed source. A baseline SHA-256 marker rejects untracked databases.
Database changes occur only with `--execute`. The runner does not import data.

## Operator procedure, after explicit production approval

1. Confirm a restorable physical backup/snapshot of the production cluster,
   backup retention, maintenance window, PostgreSQL 17 binaries/extensions,
   free space, and the expected system identifier from `pg_controldata`.
   Compare the supplied identifier to the intended cluster's inventory.
   Keep port 55442 stopped until the approved window. No Supabase or ATMS
   connection is required for schema preparation.
2. From `armada-single-system-be`, run `node scripts/production-db.mjs --phase
   plan` and review 001–033. Prepare credentials privately (interactive prompt
   or ignored pgpass file). Set `PSQL_BIN` to the PostgreSQL 17 `psql.exe` path
   if it is not on PATH.
3. Once the correct production cluster is running locally, run:

   ```text
   node scripts/production-db.mjs --phase bootstrap --host 127.0.0.1 --port 55442 --cluster-id <approved-system-id> --database armada_ass_prod --user postgres --execute
   node scripts/production-db.mjs --phase migrate --host 127.0.0.1 --port 55442 --cluster-id <approved-system-id> --database armada_ass_prod --user postgres --execute
   node scripts/production-db.mjs --phase verify --host 127.0.0.1 --port 55442 --cluster-id <approved-system-id> --database armada_ass_prod --user postgres
   ```

   Bootstrap creates the database only when absent, applies the full schema
   in one transaction, and installs the production role. A repeat on a
   completed bootstrap makes no changes. An existing database without the
   exact bootstrap marker is refused for manual investigation. Set the runtime
   password interactively after bootstrap. Do not start the app until data,
   storage, access, and backup gates below pass.
4. If a migration fails, inspect the failing filename and database state.
   The failing file and its history insert are rolled back together; earlier
   files remain recorded. Correct the underlying issue, preserve the source
   file checksums, and rerun `migrate`. Do not delete history rows on the real
   database to force replay. Take a new backup before any manual repair.
5. Restore only to a separately approved, empty cluster/database first.
   `pg_dump -Fc`/`pg_restore --single-transaction --exit-on-error --no-owner`
   restored the rehearsal database. Cluster roles and their membership are
   **not** contained in a database dump: create `authenticated` and `anon`
   from `baseline/000_cluster_roles.sql`, create the restricted runtime role,
   then after restore run `bootstrap/002_production_runtime_role.sql` to restore
   membership and database/schema grants. Run `verify` with the restore
   cluster's own system identifier. Retain encrypted backups outside Git.

## Final Supabase data reconciliation gates

The old-device backup and Phase 5 DEV tests are historical evidence, not a
current production export. Before cutover, approve a source extraction time
and write freeze/delta procedure. Record counts, business keys, SHA-256 of
private exports, and source/target totals in an ignored signed manifest.
Preserve original UUIDs and timestamps. Load into a separate isolated
production-like database first; do not overwrite the established DEV dataset.

| Area | Compare source and target | Release gate |
| --- | --- | --- |
| Auth | `auth.users` UUID/email/status/password-hash format against `public.app_users` and `public.user_roles`; dangling users, duplicate normalized emails, role counts and login states | Every account and role resolves; approved password migration and sampled authorized/blocked logins pass. Do not reuse DEV test hashes. |
| HR | `employees`, addresses, contracts, company/organization references, active/inactive state and effective dates | Row counts and business keys match; zero dangling foreign keys; owner approves any intentional exclusions. |
| Payroll | Runs, employee results, compensation, overrides, payment decisions and accountability attachment links by period/company | Counts, money totals, status, and per-employee results match approved source exports; no recalculation during import. |
| Attendance | Raw logs, daily records, periods, corrections and device links by employee/date; check Asia/Jakarta date boundaries | Counts and per-day state match; zero duplicate employee/date keys or broken links. |
| Attachments | Storage metadata and every business path, bucket, size and SHA-256 against physical primary-disk objects | Zero missing referenced objects or checksum mismatches; authorized preview/download and denial checks pass. |

For each table, reconcile `COUNT(*)` and primary-key sets, then compare
domain-specific aggregates. For monetary fields compare exact `numeric`
values by payroll run and employee; for attendance compare dates/timestamps
in the original timezone. Document excluded or transformed rows individually.
Refresh the extract after the final freeze and repeat all comparisons. Reject
cutover on any unresolved missing reference, checksum mismatch, duplicate
business key, or unexplained aggregate difference.

Phase 5's older backup contained 162 objects (57,931,185 bytes); 173 database
path occurrences resolved to 141 distinct objects, with zero missing and 21
unreferenced objects preserved. Those counts must **not** be assumed to equal
the final Supabase state. Inventory and hash the final delta, preserve the 21
unreferenced objects without inventing business links, and test the configured
local primary root's isolation, read/write permissions, independent NAS backup,
and restore before
release. See `phase5-file-integrity.md` and `phase5-storage-cutover.md`.

## Rehearsal evidence (2026-10-13)

- Fresh isolated PostgreSQL 17 cluster on port 55445: final bootstrap with
  baseline marker and 33/33 migrations passed, including 033. Repeated
  bootstrap was a no-op and repeated migration skipped 33/33. No DEV role was
  created. A separate rehearsal runtime role logged in and inherited
  `authenticated`, could execute the operations API, and could neither create
  in `public` nor directly read `employee_compensations`.
- A custom-format backup (SHA-256
  `B4CE557C120D40A3E9ACE05654C792F72DDF3053C73B423619EA23D39F6496A1`)
  restored on another isolated cluster, port 55446, including the marker and
  all 33 migration history rows. Reapplying the production runtime role
  bootstrap restored cluster role membership; verification passed.
- A prior restore rehearsal on port 55444 confirmed that without reapplying
  the runtime role bootstrap, `authenticated` membership is missing and
  verification fails as intended.
- On the final restore clone (port 55446), an intentional conflict in 033 failed. Its index and
  ledger insert were absent after rollback. Removing the test conflict and
  rerunning applied 033 and passed verification. No live production, Supabase,
  ATMS, or ARMADA-SRV service was touched.

Remaining prerequisites: approved final Supabase extraction and reconciliation,
production credential and backup provisioning, dedicated local primary storage
and NAS backup restore test, cutover rehearsal with current data, and explicit
production deployment approval. See `production-data-rehearsal.md` for the
historical data import evidence and final synchronization gates.
