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
backup and local DEV storage. They are **not** checksum failures. Detailed
record IDs, paths and per-object SHA-256 values are in ignored
`database/private/phase5-business-reconciliation.json`.

Phase 5.2 provenance classification (inference from folder ID, path shape, and
restored metadata; no business link was created):

| Objects | Historical relationship | Likely origin and uncertainty |
| ---: | --- | --- |
| 2 employee photos | Both folder IDs match existing employees, each with a different active `profile_photo_path` in the same folder. | Older uploads superseded by the current `.png`/`.jpg` photo. The exact replacement event is not recorded. |
| 9 vehicle photos | Folder ID matches an existing vehicle with three usage records; eight are `body/kembali` captures and one is `pakai`. None is an active field value or nested checklist reference. | Unused or superseded usage captures. The original usage association cannot be proven. |
| 5 vehicle photos | Folder ID matches an existing vehicle with zero usage records; paths are `body/pakai` captures. | Likely uploads from an unfinished or removed usage; neither event is provable from the backup. |
| 5 vehicle photos | Folder ID matches neither an existing vehicle nor a usage record; paths are `pakai`/`kembali` captures. | Likely deleted-record or unsaved uploads; the owner and deletion history are unresolved. |

All 21 remain retained. Owner review may establish provenance, but none should
be attached to a record solely from a folder name.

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
The historical avatar is mapped, but no business-facing avatar preview route
was exercised.

Focused backend tests: 28/28. Final regression: backend 302/302, frontend
67/67, Vinext build and cPanel standalone build passed. The cPanel build
reported only its existing large-chunk advisory.

## Phase 5.2 action verification

The original `armada_ass_phase5_dev` and `armada_ass_dev` were not changed by
these action tests. A separate local `armada_ass_phase52_dev` was cloned from
the historical database after verifying database identity. Its private
`database/private/phase52-storage/` began as a 162-object copy, all checked
against the backup SHA-256 inventory. The training deletion test removed one
material row and its object **only in this disposable test clone**. The
original historical row and object remain in `armada_ass_phase5_dev` and the
shared DEV storage. Browser tests used the clone on ports 3007/3008 with
Supabase hosts blocked.

| Matrix action | Result | Historical evidence |
| --- | --- | --- |
| Profile photo | PASS | Employee opened Profil Saya; authorized photo URL returned 200, 101,591 bytes with backup SHA-256. |
| Directory photo | PASS | HCGA searched a restored employee, opened detail; signed path equalled that employee's current DB field, and 1,747,269 browser bytes matched backup SHA-256. |
| Training visibility | PASS | HCGA hid one of three restored materials; employee link returned 404 while HCGA preview remained valid. HCGA restored visibility; employee link and browser SHA-256 passed. |
| Training remove | PASS | HCGA removed a different restored material through its UI in the test clone; clone row/object disappeared and old link returned 404. Original historical DB row and shared DEV object remained intact. |
| Travel historical file | NO_HISTORICAL_FILE_SAMPLE | One of four restored trips was opened by its actual owner in browser. There are zero `dinas_reports`, file references, and `dinas-files` objects; no historical photo/download can be exercised. |
| Fleet historical document | NO_HISTORICAL_FILE_SAMPLE | The document tab showed its empty state with 20 restored units and 32 drivers. There are zero `fleet_asset_documents` rows and bucket objects. |
| Office vehicle photo | PASS | HCGA opened a photo from a restored usage; signed path matched that usage's nested DB reference, and 116,575 browser bytes matched backup SHA-256. |
| Announcement attachment | NO_HISTORICAL_FILE_SAMPLE | Browser opened the one restored announcement; `attachment_path` is null and `announcement-files` has zero objects. Its preview correctly offered no attachment. |

The five PASS browser checks saw zero Supabase requests and zero runtime
exceptions. The three no-sample rows remain `BLOCKED_STORAGE` in the matrix;
record and empty-state behavior was checked, but file retrieval cannot be
claimed without a real historical file. No business links were fabricated.

Phase 5.2 focused tests passed: backend storage/provider suite 29/29 and
frontend Phase 2/closure suites 12/12. Final regression passed once: backend
302/302 and frontend 67/67. Vinext and cPanel standalone builds passed with
Node 22; cPanel retained the existing large-chunk advisory. TypeScript found
no new errors in changed files; three known errors remain in the frozen
`src/legacy/v17` snapshot. Rechecking the original shared DEV storage matched
all 162 backup SHA-256 values. Database identity/count checks showed
`armada_ass_phase5_dev` retained all three training materials, while the
disposable action-test clone had two. `armada_ass_dev` was not used for these
mutating tests.

## NAS and sign-off

**NAS_BLOCKED:** no `STORAGE_NAS_ROOT`, `STORAGE_NAS_VOLUME_ID`, or authorized
non-production NAS marker was configured in the process or backend `.env`.
Mapped Windows drives exist, but their purpose and authorization are unknown;
none was accessed. The local provider is healthy. To unblock, supply the
explicitly authorized non-production absolute mount path, a volume ID of at
least eight characters with an exact `.armada-ass-nas-volume` marker on that
mount, application-service read/write rights limited to its storage root,
backup-operator access, available capacity, and a snapshot/backup plus tested
restore point. Configure `STORAGE_DRIVER=nas` only in that isolated test
runtime; then verify marker mismatch isolation, health, write/read SHA-256
round trip, permissions, and backup/restore as the service account. See
`phase5-storage-cutover.md` for mount, marker, permission, and backup
prerequisites. Neither production nor Supabase was accessed.

**DEV storage integrity: PASS. Formal Phase 5 sign-off: PENDING** the three
historical-file actions without source samples and authorized non-production
NAS verification. The 21 orphan objects are classified above and preserved;
business-owner provenance remains open. Phase 6 should not start automatically.
