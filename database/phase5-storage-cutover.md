# Phase 5 storage and cutover runbook

Status: **local DEV object integrity and isolated historical read checks pass;
formal Phase 5 sign-off remains pending** (2026-10-12). No production or NAS
cutover has been executed.

## Inventory and integrity

The V17.37 client uses seven application storage buckets: `employee-photos`,
`announcement-files`, `payroll-accountability-files`, `training-materials`,
`dinas-files`, `fleet-asset-docs`, and `office-vehicle-photos`. The standalone
provider preserves these logical bucket/path keys. The backup also contains
`employee-avatars` (one object) and an empty `fleet-inspection-photos` bucket;
these keys are accepted by the provider, without adding new business routes.
The local PostgreSQL DEV database has no `storage.objects` table. Its mapped
business tables contain 188 distinct nonempty file references, all backed by
existing local DEV files. None refers to the 162 historical backup objects.
The old public data is separately restored in `armada_ass_phase5_dev`: 173
reference occurrences match 141 objects, while 21 objects lack a public data
reference. See the integrity report for the bucket breakdown.

The immutable historical backup is `C:\ArmadaSystem\ASS\db`; the object root is
`db/storage/objects`. `backup_checksums.csv` covers four backup archives, not
the object files. `scripts/audit-phase5-backup.mjs` compares the checksummed
storage metadata, source manifest, physical file sizes and MD5 eTags, and
generates per-object SHA-256 hashes. See `phase5-file-integrity.md`.

Run from `armada-single-system-be` after the local DEV database is healthy:

```text
node scripts/audit-phase5-backup.mjs --backup C:\ArmadaSystem\ASS\db
node scripts/migrate-storage-dev.mjs --source C:\ArmadaSystem\ASS\db\storage\objects
node scripts/migrate-storage-dev.mjs --source C:\ArmadaSystem\ASS\db\storage\objects --apply
node scripts/migrate-storage-dev.mjs --source C:\ArmadaSystem\ASS\db\storage\objects --apply
node scripts/verify-phase5-historical-dev.mjs
node scripts/reconcile-phase5-business-backup.mjs --backup C:\ArmadaSystem\ASS\db
node scripts/verify-phase5-isolated-data.mjs --backup C:\ArmadaSystem\ASS\db --isolated-dev
node scripts/verify-phase5-isolated-dev.mjs --isolated-dev
```

The first pass inventories without copying; the second copies and checks size
and SHA-256; the third must report verified files without new copies. The
private per-object reports are `database/private/phase5-backup-inventory.json`
and `database/private/storage-migration-report.json`; they must never be
committed. The reports list unmatched DB references, unreferenced
backup objects, duplicate/conflicting destinations, invalid references,
unsupported types, and failures. The 2026-10-12 DEV run copied and verified
162 objects; the second apply verified 162 without copying. The seven unlisted
`Thumbs.db` files were skipped. Review every count and resolve exceptions
before cutover. Retain the original backup. File references in PostgreSQL are
not mass-rewritten; the Node route translates the retained logical key to an
authorized short-lived link.

The isolated dataset uses the current DEV schema and the old public backup
data, with its database identity checked before each restore. Run
`prepare-phase5-isolated-dev.mjs --isolated-dev` only after restoring that
dataset. It fills the application-owned auth compatibility table using random
unusable hashes and gives three test roles new private credentials. It never
imports old auth password hashes or touches `armada_ass_dev`.
The isolated API verifier expects that database on local backend port 3007,
with the frontend on 3008 and standalone auth enabled. Its credentials and
detailed reconciliation output stay in ignored `database/private/`.

## Providers and NAS mount

DEV: `STORAGE_DRIVER=local`, `STORAGE_LOCAL_ROOT=./storage`.

Production: `STORAGE_DRIVER=nas`, an **absolute** mounted share in
`STORAGE_NAS_ROOT`, and a non-secret `STORAGE_NAS_VOLUME_ID` of at least eight
characters. The mounted share must contain `.armada-ass-nas-volume` whose sole
contents equal that ID. Create this marker on the verified share during NAS
provisioning. Node checks it before every storage operation. An absent or wrong
marker returns `STORAGE_UNAVAILABLE`; it never falls back to local storage.
The share must be writable only by the application service account and the
backup operator, and readable by that service account. Do not put SMB/NAS
credentials in the application or repository. Mount and permissions are host
operations. Restrict the service account to the application storage root and
arrange independent NAS snapshots/backups with a tested restore procedure.

`GET /health` reports database and storage status separately. Storage health
checks the root and marker without creating a file. Monitor `degraded` and
`STORAGE_UNAVAILABLE` responses; stop file writes if the NAS mount is lost.
Monitor free space, mount state, permissions, and backup freshness on the host.

## Application access

Node issues 300-second signed links after DB-backed role and record checks.
Training material, travel photo, fleet document and office vehicle routes keep
their Phase 2/3 authorization rules. Payroll accountability files are limited
to HCGA administration and HCGA/Director viewing; employees cannot access
another report through an attachment ID. Uploads use domain routes, size/type
limits and safe generated object paths. The frontend receives no filesystem or
SMB path. The standalone photo and announcement routes are implemented, but
historical business metadata is absent from the current `armada_ass_dev`, so
the isolated DEV dataset is used for historical UI checks. Desktop browser
checks passed for an employee photo, payroll attachment and training PPTX.
Eight matrix action rows and formal browser UAT remain open.

## Cutover sequence (not executed)

1. Freeze migration versions, verify the Phase 0–5 test/build results, and
   identify a rollback point for database and file storage.
2. Take a final database backup and confirm its restore procedure.
3. Enter a maintenance/read-only window if writes can continue on the old
   system; record the start time.
4. Capture the final file delta from the existing backup source and rerun the
   migration tool against a staging destination. Resolve every integrity and
   reference exception.
5. Mount the NAS share, verify its marker, permissions, capacity, snapshots,
   and read/write access as the service account.
6. Configure private environment values: DB connection, JWT/refresh secrets,
   `FRONTEND_ORIGIN`, `PUBLIC_API_ORIGIN`, `STORAGE_DRIVER=nas`,
   `STORAGE_NAS_ROOT`, `STORAGE_NAS_VOLUME_ID`, and optional independent
   `STORAGE_SIGNING_SECRET`.
7. Start the backend; require database and storage `ok` in `/health`.
8. Build/deploy the frontend with `VITE_STANDALONE_AUTH=true` and the correct
   Node API origin. Verify the deployed artifact contains no Supabase host or
   client chunk before opening traffic.
9. Smoke test login, each migrated domain, representative uploads/downloads,
   signed-link expiry, and browser network/WebSocket traffic. Then end the
   maintenance window.
10. Monitor errors, NAS mount, DB health, integrity samples, and backups. If
    rollback is needed, stop writes, restore the recorded DB/file snapshot as
    one consistent pair, and route traffic to the prior release.

Production credentials, NAS paths, and production content must remain outside
Git. The production database and NAS must not be touched by the DEV migration
script.

## Standalone browser check (local preview)

With `VITE_STANDALONE_AUTH=true`, the built cPanel preview and current Node
backend were opened in headless Edge using a synthetic HCGA account. Login,
Payroll, Deposit, Employee, Attendance, Leave, Requests, Recruitment,
Inventory, Training, Travel, Fleet, Office Vehicle, KPI, Assessment, and
Payslip menus were visited. Payroll and Deposit desktop/mobile screenshots and
a payment modal screenshot were inspected locally; none are committed. The
captured session made 127 network requests, with zero Supabase hosts and zero
WebSocket connections. A focus event caused one Payroll workspace GET. The
initial refresh attempt returned an expected 401
before login; subsequent route responses had no HTTP errors. This checks
representative navigation and file workflow API tests; it does not establish
pixel-level equivalence with an unavailable live V17 reference.
