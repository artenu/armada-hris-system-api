# Phase 5 historical file integrity — local DEV, 2026-10-12

**Status:** all 162 historical objects have been copied to local DEV storage and
verified. This is not a production or NAS cutover. The immutable source is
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

## DEV reconciliation and migration

`armada_ass_dev` was verified by `current_database()` before migration.
The existing migration script found 53 distinct mapped file references in DEV:
17 fleet documents, 31 office-vehicle photos, and 5 trip files. None is in the
historical source, but **all 53 already exist in local DEV storage**. Thus there
are zero unresolved DEV file references. The 162 historical objects are
unreferenced by current DEV business rows; they are not source-backup orphans,
because all 162 are present in the checksummed storage metadata archive.

| Check | Result |
| --- | ---: |
| Dry run planned | 162 |
| First apply copied and SHA-256 verified | 162 |
| Idempotent second apply copied / verified | 0 / 162 |
| Copy failures, conflicts, unsupported objects | 0 / 0 / 0 |
| Source manifest missing / unlisted non-`Thumbs.db` | 0 / 0 |
| Metadata size / MD5 mismatches | 0 / 0 |
| DEV references absent from source / absent from DEV storage | 53 / 0 |
| Historical objects without a current DEV business reference | 162 |

The 53 current DEV references come from later synthetic workflows, so their
absence from the earlier historical backup is expected. The historical public
business records were not imported into `armada_ass_dev`; copying binaries does
not create their attachment rows or authorization context. The ten
`BLOCKED_STORAGE` matrix rows remain open until those references are restored
through a reviewed data plan and exercised through their business screens.

## Application and NAS checks

`verify-phase5-dev.mjs`: 18 checks passed, including HCGA/Director authorization,
employee denial, signed download, invalid input, expiry, cross-report denial,
and deletion of a temporary synthetic attachment. The script restores its own
test state. `verify-phase5-historical-dev.mjs`: 10 byte-level preview/download
checks across the five populated buckets and 3 missing/unsigned/expired-link
checks passed. The latter signs test links directly, so it proves the copied
bytes and file route but **not** historical business-record authorization.
Actual historical UI preview awaits the missing DEV business metadata.

Focused provider/route tests passed (56 tests). Final regression passed:
backend 302/302, frontend 67/67, Vinext build, and cPanel standalone build.
The cPanel build reported only its existing large-chunk advisory.

No authorized non-production NAS mount or marker was configured. The local
provider is healthy; NAS integration remains unverified. See
`phase5-storage-cutover.md` for mount, marker, permission, and backup
prerequisites. Neither production nor Supabase was accessed.
