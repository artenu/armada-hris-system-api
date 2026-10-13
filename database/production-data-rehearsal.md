# ASS V17 production data migration rehearsal

Status on 2026-10-14: **historical archive rehearsal passed; final production
data cutover is blocked**. No live Supabase, ATMS, staging, production
PostgreSQL, port 55442, or real `armada_ass_prod` database was accessed. The
backend test suite did perform its existing read-only check against local
`armada_ass_dev` on port 5432. The source `db/` was read only. Detailed reports,
passwords, dumps, and copied files stay in ignored private directories.

## Snapshot inventory and suitability

The local `C:\ArmadaSystem\ASS\db` backup contains `public_full.backup`,
`auth_full.backup`, `storage_metadata.backup`, a Supabase migration-history
archive, an auth migration CSV, table count manifests, and 162 physical objects.
All four archive SHA-256 values in `backup_checksums.csv` match. The source
table count manifest was independently checked against the checksummed public
archive: 172 tables, 101,962 rows. The auth CSV contains 30 unique accounts;
each UUID, email, and bcrypt hash matches the checksummed auth archive. All 162
objects total 57,931,185 bytes and match storage metadata size/MD5 plus the
separate Phase 5 SHA-256 inventory. Seven extra `Thumbs.db` files are excluded.

**This is not a consistent point-in-time snapshot.** Archive creation times on
2026-10-02 were 16:43:18 (public), 16:52:22 (auth), 16:57:02 (storage
metadata), and 17:24:01 (migration history); object copying continued to about
17:20. No shared database snapshot identifier, write freeze, or complete
post-export delta log is present. Cross-domain keys and file references happen
to reconcile, but intervening changes cannot be ruled out. This is also an
older snapshot, not a certified current Supabase export.

## Repeatable isolated import

Use PostgreSQL 17 on a new loopback port **at least 55443** with its data
directory under ignored `armada-single-system-be/database/private/`. Initialize
it with SCRAM authentication and a private password file. Do not use ports 5432
or 55442. The import command independently checks database name, port, server
system identifier, and server data directory before any write. It can write
only to `armada_ass_data_rehearsal` and can read and reconcile a separate
`armada_ass_data_restore` database. The schema input must be a private,
SHA-256-pinned empty V17 schema dump produced by the already verified 001-033
path; the 2026-10-13 artifact is
`database/private/prod-final-20261013/ass-prod-final.dump` with SHA-256
`B4CE557C120D40A3E9ACE05654C792F72DDF3053C73B423619EA23D39F6496A1`.
Never commit that dump.

From `armada-single-system-be`, after setting administrator credentials
privately for the isolated cluster:

```text
node scripts/audit-phase5-backup.mjs --backup C:\ArmadaSystem\ASS\db
node scripts/reconcile-phase5-business-backup.mjs --backup C:\ArmadaSystem\ASS\db
node scripts/rehearse-production-data.mjs --phase inspect --backup C:\ArmadaSystem\ASS\db
node scripts/rehearse-production-data.mjs --phase import --apply --backup C:\ArmadaSystem\ASS\db --schema-dump database/private/prod-final-20261013/ass-prod-final.dump --schema-sha256 B4CE557C120D40A3E9ACE05654C792F72DDF3053C73B423619EA23D39F6496A1 --host 127.0.0.1 --port <isolated-port> --cluster-id <isolated-system-id> --data-dir <ignored-isolated-pgdata> --storage-root <ignored-isolated-storage> --report <ignored-private-report.json>
```

The importer provisions compatibility roles only in that isolated cluster,
creates the rehearsal database if absent, restores the pinned schema in one
transaction, validates the 33 migration hashes and baseline marker, imports
all public tables in one transaction with restore triggers disabled, inserts
auth accounts in a separate transaction, and copies objects after SHA-256
validation. On a repeat, table counts, selected business keys and totals,
relationships, and every file hash are checked before existing data is skipped;
partially populated tables or conflicting files are refused. The source is
immutable. `--phase
reconcile` reruns all checks without changing the database.

The import preserves Supabase user UUIDs, original bcrypt hashes, app user
status/roles, employee references, timestamps, and financial values. It does
not import Supabase sessions, MFA secrets, OAuth/identity infrastructure, or
Supabase-internal migration history into application tables. No payroll or
leave calculation is rerun during data import.

## Reconciliation evidence

| Check | Historical rehearsal |
| --- | ---: |
| Public tables and rows vs archive | 172/172; 101,962/101,962 |
| Auth users/CSV/archive/hash mismatches | 30/30; 0 |
| Business key differences across auth, HR, attendance, leave, payroll, recruitment | 0 |
| Foreign-key violations across public/auth | 0 of 309 constraints |
| Payroll runs/results; gross, PPh21, net, deduction total differences | 4/100; 0 |
| Leave balance rows/differences; duplicate deductions; active overlaps | 27/0; 0; 0 |
| Attendance duplicate employee/date rows | 0 |
| File references source/target/missing | 173/173/0 |
| Objects copied/hash mismatches/unreferenced retained | 162/0/21 |

The row inventory includes 2,540 attendance days, 23 leave-ledger entries,
78 payroll accountability attachments, and 12 recruitment candidates. The
entire public archive, including payslip/tax and other business tables, was
loaded; the listed business keys and totals received additional comparisons.

One account has `mfa_required=true`; seven had
`must_change_password=true` in the untouched historical import. On an isolated
**clone** with generated test passwords, 17 API checks passed: role-specific
login, MFA denial, required-password change and repeat login, authorized
historical preview/download from four buckets, SHA-256 of returned bytes,
anonymous/employee denial, and invalid link handling. The clone alone received
test password hashes. Real account passwords were never requested or logged.
MFA remains an operational cutover blocker until a supported enrollment/reset
path for that account is approved and tested. First-login behavior needs owner
UAT with actual permitted accounts or an approved reset process.

Fresh full import and reconciliation took **6.3 seconds wall time** on a local
disposable PostgreSQL 17 cluster (schema restore 2.155 seconds, public import
1.291 seconds). Repeating the import verified 162 existing files and made no
new copies. These timings exclude source export, NAS backup, and operator
review, so they are not a cutover downtime estimate.

`pg_dump -Fc` of the complete rehearsal database produced a 3,476,335-byte
backup (SHA-256
`AEED02BAB1C4EA72DCDDED095338CA2D6CD9883799A5D9208A09F2F7FCB401CE`).
It restored into a separate disposable database in 4.58 seconds including
backup creation; all reconciliation checks passed again. A separate copy and
restore of all 162 local primary-storage objects also passed SHA-256 checks.
A forced conflicting schema caused `pg_restore --single-transaction
--exit-on-error` to fail with no partial auth/payroll tables left behind.
Backup transfer to the real NAS remains untested because no authorized mount
was supplied.

The final backend suite passed 323/323 tests across 38 files. The focused
archive parser and production local-storage configuration tests passed.

The tested logical recovery sequence used `pg_dump -Fc` from the isolated
rehearsal database, created a **new empty** `armada_ass_data_restore` database,
then ran `pg_restore --single-transaction --exit-on-error --no-owner` into it.
The storage directory was copied to a separate backup directory and restored
to another empty directory; `--phase reconcile --database
armada_ass_data_restore --storage-root <restored-root>` checked the DB and all
162 restored object hashes. Never restore over a populated production target
without a separately approved recovery plan.

## Final synchronization and cutover procedure

1. Approve the source extraction account, production local-disk storage root,
   NAS backup destination, backup retention, MFA decision, and a write-freeze
   window. Keep ASS standalone writes disabled until reconciliation passes.
2. Export `public`, `auth`, and storage metadata from **one consistent
   PostgreSQL MVCC snapshot** (or one coordinated database dump). Capture the
   source snapshot identifier/time and SHA-256 manifest. Inventory physical
   objects with bucket/key, size, SHA-256, and version. Maintain the old source
   and prior backups without modification.
3. Load that initial snapshot into a fresh isolated shadow database and local
   storage root. Reconcile every table count and primary-key set, account UUID
   and role links, 309-style FK checks, payroll totals per run/company,
   employee leave balances/ledger, attendance dates, and every file reference
   and hash. Include recruitment and all other public tables in the table
   inventory. UAT the authorization, first-login, MFA, and file routes.
4. Freeze **all** legacy writes: application business changes, auth/account
   updates, and storage uploads/deletes. Capture the final coordinated DB
   snapshot and object manifest. Compare primary keys plus row hashes and
   object hashes against the initial snapshot, recording inserts, updates,
   deletions and unchanged items. Because these archives are small and no
   complete source change log/tombstone feed is available, rebuild a **new
   empty shadow target from the final snapshot** instead of applying an
   uncertain in-place delta. This full refresh is the safe final delta path.
5. Repeat all reconciliations and financial/HR owner sign-off. Require zero
   unexplained differences and zero missing referenced files. Preserve the 21
   historical unreferenced objects without inventing links. Test a complete
   backup and restore of both PostgreSQL and the local storage root to the
   NAS-backed recovery location.
6. Only after separate deployment approval, point the standalone application
   at the validated target and dedicated local primary storage root. Retain
   the frozen Supabase snapshot and previous release for rollback. If any gate
   fails, keep the old system authoritative and restore the shadow target from
   its last verified backup; do not overwrite verified DEV/staging data.

## Exact blockers

- No current coordinated Supabase database and object snapshot or complete
  final change log. The 2026-10-02 backup is historical and time-skewed.
- The one MFA-required account needs an approved recovery/enrollment workflow;
  seven first-login states need business UAT or approved reset handling.
- Production local-disk path, permissions, monitoring, and independent NAS
  backup/restore are not provisioned or verified here. NAS is backup-only;
  the application primary uses `STORAGE_DRIVER=local` with an absolute root
  outside the release directory.
- Source owners must sign off payroll/tax totals, leave balances, and business
  exceptions on the **final** export. The production cluster/deployment and
  cutover window still require separate approval.
