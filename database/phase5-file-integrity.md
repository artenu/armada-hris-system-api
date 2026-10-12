# Phase 5 historical file integrity — local DEV, 2026-10-12

**Status:** local historical object integrity and isolated DEV application
read paths are verified. Formal Phase 5 sign-off remains conditional on the
exceptions below; this is not a production or NAS cutover. The immutable source is
`C:\ArmadaSystem\ASS\db`; detailed object paths and hashes are retained only in
ignored `database/private/phase5-backup-inventory.json` and
`database/private/storage-migration-report.json`.

## Backup validation

`backup_checksums.csv` contains SHA-256 values for exactly four archives:
`database/public_full.backup`, `auth/auth_full.backup`,
`storage/storage_metadata.backup`, and
`migration-history/supabase_migrations.backup`. All four hashes match the
relocated files. It does **not** cover `storage/objects`, the object manifest,
the backup logs, or the checksum CSV itself.

The UTF-16LE `storage_files_source.txt` lists 162 unique object keys. Every key
exists as a regular file, and the checksummed `storage_metadata.backup` has
exactly the same 162 keys. Every physical file matches its storage metadata
size and MD5 eTag. We generated a separate SHA-256 for every object and checked
the copied DEV file against it. The seven extra `Thumbs.db` files are absent
from both manifest and metadata and were excluded from migration.

| Bucket | Objects | Bytes |
| --- | ---: | ---: |
| `employee-photos` | 18 | 10,164,032 |
| `employee-avatars` | 1 | 1,465,581 |
| `office-vehicle-photos` | 62 | 34,825,519 |
| `training-materials` | 3 | 5,965,535 |
| `payroll-accountability-files` | 78 | 5,510,518 |
| `announcement-files` | 0 | 0 |
| `dinas-files` | 0 | 0 |
| `fleet-asset-docs` | 0 | 0 |
| `fleet-inspection-photos` | 0 | 0 |
| **Total** | **162** | **57,931,185** |

## Business-record reconciliation

The original `public_full.backup` was restored into the separate local
`armada_ass_phase5_dev` database after verifying `current_database()`. Its
172 public table row counts match `source_table_counts.csv` exactly (101,962
rows). The 30 historical `app_users` and 34 roles retain their UUIDs. The
application-owned `auth.users` compatibility table has 30 rows with **new
random hashes**, not copied legacy passwords. Three temporary browser test
credentials are kept in ignored `database/private/`.

`reconcile-phase5-business-backup.mjs` read the backup archive without
changing it. It found 173 path occurrences across active business fields and
employee change history, resolving to 141 distinct objects. Every reference
matches a physical backup object. The 32 extra audit-history occurrences add
one unique former employee photo to the 140 distinct active-field objects.

| Bucket | Objects | Reference occurrences | Unreferenced objects |
| --- | ---: | ---: | ---: |
| `employee-photos` | 18 | 47 | 2 |
| `employee-avatars` | 1 | 1 | 0 |
| `office-vehicle-photos` | 62 | 44 | 19 |
| `training-materials` | 3 | 3 | 0 |
| `payroll-accountability-files` | 78 | 78 | 0 |
| **Total** | **162** | **173** | **21** |

The 21 unreferenced objects have no matching path anywhere in the full public
data dump: 2 employee photos and 19 office vehicle photos. They remain in the
backup and local DEV storage. Their business provenance needs owner review;
they are **not** checksum failures. Detailed record IDs, paths and per-object
SHA-256 values are in ignored `database/private/phase5-business-reconciliation.json`.

## DEV migration and application checks

The original `armada_ass_dev` was checked by `current_database()` and preserved.
After nested checklist photo references were included, it has 188 distinct
later DEV file references. None occurs in the older backup, but all 188 exist
in local DEV storage. Thus its unresolved reference count is zero. All 162
historical objects are unreferenced by **that current DEV dataset**; they are
linked correctly in the isolated historical dataset. The migration script's
`missing:188` counter means absent from the historical source, not absent from
local DEV storage.

| Check | Result |
| --- | ---: |
| Dry run planned | 162 |
| First apply copied and SHA-256 verified | 162 |
| Idempotent second apply copied / verified | 0 / 162 |
| Copy failures, conflicts, unsupported objects | 0 / 0 / 0 |
| Source manifest missing / unlisted non-`Thumbs.db` | 0 / 0 |
| Metadata size / MD5 mismatches | 0 / 0 |
| Current DEV references absent from source / absent from DEV storage | 188 / 0 |
| Isolated historical references matched / missing | 173 / 0 |
| Historical objects without a public-backup reference | 21 |

`verify-phase5-isolated-dev.mjs` passed 88 checks: historical employee and
vehicle photos, training material as HCGA and employee, payroll preview and
Director download, all 78 historical payroll attachment links, anonymous and
employee denial, unsigned-link error, and SHA-256 matching on sampled bytes.
Earlier local DEV tests passed 18 synthetic storage checks, 10 signed historical
file byte checks and 3 error checks. The new checks obtain links from restored
business rows and server authorization, not from direct test signing.

Desktop Edge with Supabase hosts blocked showed a historical employee photo on
the dashboard, opened a historical payroll attachment from its report, and
opened a historical training PPTX via its UI button. Browser-fetched bytes
matched the backup SHA-256 in all three cases; zero Supabase requests and zero
runtime exceptions were observed. The payroll UI now consumes the direct
link response and resets its attachment panel when the payroll run changes.
Local training PPTX now opens the signed
local file directly, because Office Online cannot retrieve `localhost`.
The remaining eight `BLOCKED_STORAGE` matrix actions need individual UI or
fixture evidence. The historical avatar is mapped, but no business-facing
avatar preview route was exercised.

Focused backend tests: 28/28. Final regression: backend 302/302, frontend
67/67, Vinext build and cPanel standalone build passed. The cPanel build
reported only its existing large-chunk advisory.

## NAS and sign-off

No authorized non-production NAS mount or marker was configured. The local
provider is healthy; NAS integration remains unverified. See
`phase5-storage-cutover.md` for mount, marker, permission, and backup
prerequisites. Neither production nor Supabase was accessed.

**DEV storage integrity: PASS. Formal Phase 5 sign-off: PENDING** review of
the 21 unreferenced objects, the eight remaining action rows, and authorized
non-production NAS verification. Phase 6 should not start automatically.
