# M2 — Final Supabase backup and merge preparation

Status on 2026-10-20 (build PC `DESKTOP-OOMI131`): Supabase database and storage
backed up and restore-tested; Production snapshot compared; standalone migrations
034–038 written and rehearsed; **dry-run merge on an isolated Production clone
PASSED**. Checksum verification is line-ending independent. Production cutover: **NO** — see
"Blockers before cutover".

Nothing in M2 touched Supabase data, ASS Production (ARMADA-SRV, port 55442),
ATMS, Windows services, PM2 or nginx. All work used a disposable PostgreSQL 17
cluster on `127.0.0.1:55450` whose data, reports and secrets live outside Git in
an owner-only folder (`C:\ArmadaSystem\ass-m2-20261019`).

## Inputs (2026-10-19/20)

| Input | State |
| --- | --- |
| Supabase project | `ixydwqxwxchfazuajuit`, verified by migration history, tables and accounts against the 2026-10-02 baseline. |
| Supabase DB access | Session pooler `aws-1-ap-southeast-1.pooler.supabase.com:5432`, user `postgres.<ref>`, SSL require (direct host is IPv6-only). The pooler drops startup options, so read-only is set explicitly per session. |
| Supabase snapshot | 2026-10-19 10:38:58Z, 213 tables / 105,188 rows, encrypted, restore-tested (`m2_b_20261019`). No write freeze: consistent, not final. |
| Supabase storage | 174 objects / 77,273,752 bytes, all size/MD5/SHA-256 verified, encrypted archive. |
| Production snapshot | ARMADA-SRV export 2026-10-19 23:44 +07, 176 tables / 102,183 rows (`m2_c_20261019`). Schema = repo baseline + 001–033; seeded from `ass-data-complete.dump`. |
| Production storage | 163 files: the 162 baseline objects (identical) + volume marker. 12 new Supabase office-vehicle photos are not in Production yet. |

## Evidence produced (2026-10-19)

- **Baseline A integrity: PASS.** The four 2026-10-02 archives match
  `backup_checksums.csv`; `pg_restore --list` is clean; 172 public tables /
  101,962 rows match the manifest; 30 auth users match the CSV; all 162 objects
  (57,931,185 bytes) match storage metadata size/MD5 and the Phase 5 SHA-256
  inventory. A restored into isolated `m2_a_baseline`: 208 tables, 103,039 rows,
  exact. The 22 restore DDL errors are cross-archive ordering (auth/storage objects
  referencing public functions), not data.
- **Baseline consistency: confirmed NOT point-in-time.** Archive times 16:43:18
  (public), 16:52:22 (auth), 16:57:02 (storage), 17:24:01 (migrations) +07:00.
  Latest public/auth activity inside A is 09:41:19Z, before the first dump, so no
  write is visible inside the skew window, but deletions cannot be ruled out. The
  auth CSV used by the historical Production-format import was exported later
  (18:13) and differs from the auth archive for one user's `updated_at`
  (10:39:57Z): proof that Supabase was written during the baseline export.
- **Comparator calibration.** A against its own Production-format import
  (`ass-data-complete.dump`, SHA-256 `aeed02ba…01ce`): 101,961 rows unchanged,
  31 Production-side differences, all explained: 30 `app_users.updated_at` set at
  import time by `sync_auth_user` → `touch_updated_at`, plus the CSV row above. If
  Production was seeded the same way, every source change to an account will
  surface as a conflict (flagged `disjoint_columns` when only `updated_at` differs
  on the Production side) and needs review.
- **Synthetic end-to-end self-test: PASS** (`m2-synthetic-selftest.mjs`). Every
  three-way class, unique and identity collisions, the baseline-window flag,
  missing-parent cascades, and self-reference ordering behaved as asserted. The
  merge simulation passed 11/11 checks, and rollback reproduced Production
  exactly. The same plan with business triggers **enabled** failed: triggers
  rewrite imported rows (`touch_updated_at`, payroll PPh recalculation, audit
  side rows), so the merge must disable *user* triggers only.
- **Phase A rehearsal: PASS** against the isolated copy: one exported MVCC
  snapshot for counts, storage list and `pg_dump`; dump streamed into AES-256 gpg
  with no plaintext on disk; decrypt + `pg_restore --list` validated; encrypted
  dump restored with 103,039/103,039 rows.
- **Phase B self-test: PASS** against a local Storage API mock with paging
  and injected faults. Missing, altered, new, odd-named and concurrently changed
  objects were all reported; 159 clean objects matched the baseline SHA-256; the
  encrypted archive decrypts to 163 files.

## Schema compatibility: migrations 034–038 (2026-10-20)

Supabase applied 14 migrations after 2026-10-02 (V21–V27, assessment v1, KPI fix).
They are schema/function changes only; no top-level data statements. The standalone
had not modified any of the 8 affected functions (identical to 2026-10-02 apart from
line endings), so each port applies exactly Supabase's change.

| File | Content |
| --- | --- |
| `034_recruitment_disc_pauli_tests.sql` | module check allows `disc`, `pauli`; online catalog and scoring function |
| `035_recruitment_interview_schedule_notes.sql` | candidate interview schedule/outcome columns + checks, interview `hr_notes`, 4 RPCs, workspace returns the new fields |
| `036_office_vehicle_usage_backfill.sql` | 5 backfill columns + FK, backfill RPC, history/detail RPCs return the new fields |
| `037_kpi_assessment_source_fixes.sql` | `create_assessment_v2` reads KPI cycle reviews; KPI eligibility honours `hr_program_excluded` |
| `038_hcga_employee_assessment.sql` | 5 tables with RLS/policies, 22 HCGA/director/employee RPCs |

Standalone reconciliation: new functions get `REVOKE ALL … FROM PUBLIC` and no runtime
grant (no backend slice uses them yet); replaced functions keep their grants;
`generate_hcga_employee_assessment_test_link` uses `search_path public, extensions`
like the existing test-link functions (Supabase's version cannot find pgcrypto).
`productionMigrations()` now accepts contiguous 001…N (N ≥ 33).

Rehearsal: on the empty 001–033 schema and on a fresh Production clone the files apply
in one transaction each with ledger rows (re-run skips all); 163/164 Supabase object
changes match exactly, 1 intentional; no existing data changes (175 tables incl. 23
payroll-related byte-identical); before/after regression of 68 backend read RPCs as
`armada_app_prod` (auth, recruitment, KPI, office vehicles, attendance, leave,
payroll, assessment, dashboard, fleet) identical apart from the added fields; 13 smoke
tests of new behaviour pass. Backend suite: 322/323 (one test needs the shared DEV
database on port 5432).

Backend suite: 324/325 after the checksum change (the remaining test needs the shared DEV
database on port 5432).

Dry-run merge (`merge-dryrun3-20261020`, isolated clone, owner decisions held out):
2,039 inserts (identity rows remapped), 278 guarded updates, 1 evaluator replacement
pair, 0 deletions; all 11 validations and the rollback PASS. 16 conflicts, 20 review
items and 20 policy-kept rows are listed in the decision report. Re-scoring the 122
imported completed recruitment tests gives identical results (DISC 16, Pauli 13).
Planner fixes: evaluator end-then-replace pairing, row-level insert ordering, values in
new columns, and holding payroll inputs, leave balances and employee offboarding for
owner decisions.

## Migration checksum verification (2026-10-20)

`production-migrations.mjs` normalizes CRLF to LF before hashing and executing migrations
and the baseline; new ledger rows record the LF hash. Existing ledger rows and the
bootstrap marker (recorded from this PC's mixed CRLF/LF checkout) are accepted only for the
LF or CRLF rendering of the identical content (`ledgerMatches`, `baselineHashes`); any other
change still fails. Verified against Production's real ledger (33 rows + marker) and the
migrated clone (38 rows): the previous logic fails from fresh LF and CRLF checkouts, the
new logic passes from this PC, a fresh LF checkout and a fresh CRLF checkout.

## Decisions and integration work

- Decision report (names, outside Git): `C:ArmadaSystemass-m2-20261019eportsm2-decision-report-20261020.md`.
  D1 offboarding (account + employee together), D2 two Supabase password changes,
  D3 two new Supabase accounts, D4 leave balances (2 updates, 2 new rows), D5 one
  compensation record, one loan, three deposit-account status changes. 14 conflicts are
  timestamp-only (keep Production).
- Integration gaps, reuse and plan: `m2-cutover-readiness.md`.

## Blockers before cutover

1. Owner decisions D1–D5 (none are applied automatically).
2. Migration 034 adds DISC/Pauli to the online catalog, which the existing test-link
   function assigns to every new candidate; the standalone runner cannot show them. Move
   the catalog change into a migration released with the runner (P0).
3. Pauli submissions exceed the backend's 300-answer limit (P0); DISC statement texts
   (`DISC_ITEMS`) must be obtained from the Supabase frontend source or HCGA.
4. Standalone UI for DISC/Pauli (5 candidates pending) and interview schedule/notes (P1);
   sign-off to defer vehicle backfill (unused) and employee assessment (all cancelled).
5. Final capture under a write freeze on Supabase and Production, re-run of comparison,
   simulation and parity checks, copy of the 12 new office-vehicle photos, approved window
   and explicit approval to apply the migrations and `merge.sql` to Production.

## Final database synchronisation preparation (2026-10-20)

- 034 now carries only the DISC/Pauli module check and scoring; the online catalog change (which
  makes every new test link assign DISC/Pauli) is held in
  `database/pending/039_recruitment_disc_pauli_catalog.sql`, outside the runner's directory.
  Re-rehearsed: DEV schema and a fresh Production clone migrate cleanly, data unchanged, parity
  162/164 (2 intentional), 68-call regression identical, 13/13 smoke tests.
- The isolated cluster now mirrors Production's runtime role membership (`armada_app_prod` member
  of `authenticated`), so row-level-security reads are exercised by the regression.
- `m2-merge-simulate.mjs --decisions <file>` applies owner-approved rows (optionally only named
  columns) with exact guarded post-images; account rows may change only through decisions.
- Dry run with the proposed D1–D5 (`merge-dryrun4-20261020`): 2,051 inserts, 288 updates, 1
  evaluator pair, 0 deletions, 11/11 checks and rollback PASS; decision verification PASS (20/20
  rows exact, credentials, roles, permissions, login path, leave ledger, payroll tables
  byte-identical).
- Storage: 149 references in the merged database, 141 already in Production, 8 from the 12-file
  delta, 0 missing, no overwrites; all 784 text/JSON columns scanned. The delta package is in the
  work root's `production-package` folder (outside Git); execution steps are in
  `m2-production-execution-checklist.md`.

## Tooling (`scripts/`)

| Script | Phase | Writes |
| --- | --- | --- |
| `m2-lib.mjs` | Guards: work root outside Git, isolated cluster identity (port ≥ 55447, never 55442, system id, data dir), `m2_*` databases only, canonical fingerprints | — |
| `m2-verify-baseline.mjs` | C(A) | report only |
| `m2-source-snapshot.mjs` | A | new timestamped folder; read-only session (`default_transaction_read_only=on`) |
| `m2-storage-backup.mjs` | B | new timestamped folder; `wx` writes; GET/list API calls only |
| `m2-restore-snapshot.mjs` | A/C restore | a **new** `m2_*` database; never drops or replaces |
| `m2-compare.mjs` | C | reports only (read-only transactions) |
| `m2-merge-policy.mjs` | D | — |
| `m2-merge-simulate.mjs` | E | new clones `<clone>` and `<clone>_rollback` |
| `m2-synthetic-selftest.mjs`, `m2-storage-selftest.mjs` | tests | synthetic `m2_synth_*` databases / mock output |

Merge policy (`m2-merge-policy.mjs`): insert source-only rows; update source-only
changes only when the Production row's fingerprint still equals the baseline;
everything else is preserved or reported. Never deletes. Accounts, password
hashes and role grants are never updated; new accounts, account-state changes,
payroll edits and rows touched in the baseline window go to review. Append-only
history tables (`leave_ledger`, `request_events`, audit logs …) receive new
Production identity values on collision; no foreign key references them.
Production unique indexes cover the payroll period, employee/date attendance,
run/employee results, employee number and work email.

`merge.sql` is one transaction that aborts unless Production row counts and every
touched row's fingerprint still match the plan. It disables only enabled **user**
triggers on written tables and asserts that no foreign-key trigger is disabled. It
never uses `session_replication_role`, `TRUNCATE`, `DELETE` or DDL drops.
`rollback.sql` reverses it with the same guards. The primary rollback remains the
pre-merge `pg_dump -Fc` of Production.

## Procedure once the inputs exist

PowerShell, from `armada-single-system-be`, with `$W='C:\ArmadaSystem\ass-m2-20261019'`
and `$C='--port','55450','--cluster-id','<pg_controldata system identifier>'`.
Start the cluster with `pg_ctl -D $W\cluster -l $W\cluster-logs\postgres.log start`.

1. **Source snapshot (A).** Put the pooler password in an owner-only pgpass file;
   never on the command line. Arrange the write freeze first if this is the
   final capture.
   ```text
   $env:PGHOST='<session pooler host>'; $env:PGPORT='5432'; $env:PGUSER='postgres.ixydwqxwxchfazuajuit'
   $env:PGDATABASE='postgres'; $env:PGSSLMODE='verify-full'; $env:PGSSLROOTCERT='<Supabase CA .crt>'; $env:PGPASSFILE='<owner-only pgpass>'
   node scripts/m2-source-snapshot.mjs --work-root $W --project-ref ixydwqxwxchfazuajuit --passphrase-file $W\secrets\m2-backup.passphrase --write-freeze confirmed|not-confirmed
   node scripts/m2-restore-snapshot.mjs --work-root $W @C --database m2_b_<date> --kind supabase --archives <snapshot>\source-db.dump.gpg --sha256 <plaintext_sha256 from manifest> --passphrase-file $W\secrets\m2-backup.passphrase --expected-counts <snapshot>\manifest.json
   ```
2. **Storage (B).** `$env:SUPABASE_SECRET_KEY` from the vault, then
   `node scripts/m2-storage-backup.mjs --work-root $W --project-ref ixydwqxwxchfazuajuit --snapshot <snapshot dir> --passphrase-file $W\secrets\m2-backup.passphrase`,
   then `Remove-Item Env:SUPABASE_SECRET_KEY`. Any `ATTENTION` item is reviewed;
   re-run only into a new folder.
3. **Production export (C), on ARMADA-SRV by its administrator.** Use a read-only
   `pg_dump -Fc` of `armada_ass_prod` plus a SHA-256 list of the storage root,
   encrypted and transferred per the existing TRANSFER procedure. On this PC:
   `node scripts/m2-restore-snapshot.mjs ... --database m2_c_<date> --kind production --archives <dump or .gpg> --sha256 <sha>`.
4. **Compare.** `node scripts/m2-compare.mjs --work-root $W @C --baseline m2_a_baseline --source m2_b_<date> --production m2_c_<date> --label final-<date>`
5. **Simulate.** `node scripts/m2-merge-simulate.mjs --work-root $W @C --compare final-<date> --clone m2_e_<date> --label merge-<date> --storage-manifest <storage folder>\storage-manifest.json --encrypt-with $W\secrets\m2-backup.passphrase`
   Proceed only on `PASS` with every conflict and review item decided by the
   data owners (HR, payroll, IT for accounts).

Before any real merge: a separately approved window, Production write freeze,
fresh Production backup with restore proof, re-run of steps 1–5 against the
frozen state, and explicit approval to run `merge.sql` on Production.
