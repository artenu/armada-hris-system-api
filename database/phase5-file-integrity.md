# Phase 5 historical file integrity — local DEV, 2026-10-12

**Status (Phase 5.3):** Phase 5 is **signed off for local DEV**. All eight
storage workflows pass in DEV: five with historical files and three with
synthetic fixtures, because their source buckets hold no files. NAS
verification is deferred until server deployment. Production migration has
not started. This is not a production or NAS cutover. The immutable source is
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
exceptions. Phase 5.2 checked the record and empty-state behavior of the
three no-sample actions. Historical file retrieval cannot be claimed without a
real historical file, and no business links were fabricated. Phase 5.3 (below)
verified those workflows with synthetic files only.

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

## Phase 5.3 synthetic workflow verification

The three no-sample workflows were run end to end with **synthetic** files.
This shows that the standalone workflow works. It does **not** verify
historical content, because none exists: the backup has 0 `dinas_reports`, 0
`fleet_asset_documents`, 1 announcement with a null attachment, and 0 objects
in all three buckets. No historical record or link was created.

Isolation: `armada_ass_phase53_dev` was created with `CREATE DATABASE …
TEMPLATE armada_ass_phase5_dev` after `current_database()` checks. The source
had no connections and was not modified. A backend on port 3009
(`armada_app_dev`) used a new, empty, ignored storage root,
`database/private/phase53-storage/`. The shared `storage/`,
`armada_ass_phase5_dev` and `armada_ass_dev` business data were not used. Every
fixture is labelled `PHASE53-SYN`: trip purposes, the fleet unit plate,
document types, announcement titles and file names. Each table's row-count
increase in the clone exactly equals its number of labelled rows. A plain
employee in another department was needed for denial checks. It was created
through the Super Admin employee and account APIs as a `PHASE53-SYN` employee
with an `@example.test` login. No real account's password was changed.

`scripts/verify-phase53-synthetic-storage.mjs --phase53-clone`: **104/104
checks passed** over real HTTP. Each uploaded byte stream matched the stored
object and every served response by SHA-256.

| Workflow | Business association | Authorization | Preview / download | Error handling |
| --- | --- | --- | --- | --- |
| Travel LPJ photo (`dinas-files`), 31 checks | The employee's own approved LUAR_KOTA trip. The upload is stored under `<trip>/lpj/`. The `dinas_reports` row of that trip holds exactly the uploaded path, and the trip becomes `completed`. | Owner, HCGA and Director links: 200. Anonymous: 401. Another employee: 404. A reviewer cannot upload to someone else's trip: 404. | Inline `image/png` with `nosniff`. V17 has only an open-in-new-tab action, no separate download. | MIME mismatch, SVG, traversal names, a path from another trip and a traversal link path: 400. Over 15 MB: 413. A link to an absent object returns file 404, not 500. |
| Fleet asset document (`fleet-asset-docs`), 36 checks | A synthetic unit. The upload is stored under `UNIT/<unit>/`. The `fleet_asset_documents` row holds the owner, path, original name and uploader, and the document appears in that unit's list. | HCGA edits and reads. The Director reads but cannot upload or save: 403. An employee without a fleet grant: 403. Anonymous: 401. | Preview is inline `application/pdf`. Download is `attachment` for HCGA and the Director. | Rejected with 400: MIME mismatch, `.exe`, an invalid owner type, a document pointing at another owner's file, and a malformed body. Over 25 MB: 413. An unknown id: 404. **A deleted document: 404** (migration 032; the object is retained). |
| Announcement attachment (`announcement-files`), 34 checks | HCGA upload returns a signed token. A department-targeted announcement row holds the uploaded path, name, MIME type and target. A second, all-staff announcement carries a PNG. | Targeted employee, Director in that department, and HCGA: 200. Employee outside the target department: 404. Upload by employee or Director: 403. Anonymous: 401. | PDF inline with the original file name (the same V17 "Buka / unduh" link). PNG inline under a sandbox CSP. | Rejected with 400: a forged token, a **valid token for another bucket**, MIME mismatch and SVG. Over 10 MB: 413. The historical announcement still has no attachment link: 404. |

Further checks: an unsigned file request, a tampered signature, and a payload
swapped to another object all returned 404.

Browser (`database/private/phase53-browser.mjs`, headless Edge 1365×768,
Supabase hosts blocked, standalone login form required before every sign-in):
- HCGA added a fleet document through the Dokumen Aset form's file input,
  then opened it with Lihat (inline) and downloaded it with Unduh
  (attachment).
- HCGA published an announcement with a PDF through the composer.
- The employee uploaded an LPJ photo through the trip detail, submitted the
  LPJ and opened the photo. They then opened the announcement and read the
  PDF in its iframe; the "Buka / unduh" link is the same signed URL.
- The Director opened the submitted LPJ photo as the reviewer.

In every case the browser-fetched SHA-256 matched both the fixture and the
stored object, and the DB row matched the uploaded path and name. Results:
0 Supabase requests, 0 page exceptions, 6/6 file responses 200. The only API
errors were the three expected pre-login `401 /api/auth/refresh` probes after
cookie resets. The unlinked HCGA Super Admin has no Perjalanan Dinas menu (a
known documented difference), so its reviewer access was checked through the
API only.

**Finding fixed:** `delete_fleet_asset_document()` is a soft delete, but the
standalone link lookup `p3_fleet_document_file()` (migration 009) did not
filter `deleted_at`. A fleet viewer who kept a document id could therefore
still open the file after deletion. Migration 032 adds that filter without
changing grants. It was applied to `armada_ass_dev` after an identity check;
the same body was applied to the disposable clone. The historical
`armada_ass_phase5_dev` snapshot was left at its original schema.

After the runs, `scripts/verify-phase5-historical-integrity.mjs` re-hashed
all 162 objects in the immutable backup and in shared DEV storage: 162/162
each, 57,931,185 bytes, 0 missing or mismatched. It also reported 173
historical references with 0 missing, and 21 unreferenced objects, all still
present. `armada_ass_phase5_dev` business counts are unchanged.

Tests: focused backend fleet, travel, announcement and storage suites 69/69.
Full backend 303/303 (adds the migration 032 test). Frontend 67/67. Vinext and
cPanel standalone builds pass, the latter with its existing large-chunk
advisory, and the cPanel bundle has 0 Supabase-host references. Backend
`src/` mentions Supabase only in two comments.

## NAS and sign-off

**NAS: DEFERRED TO SERVER DEPLOYMENT** (formerly `NAS_BLOCKED`). No NAS was
accessed or attempted in Phase 5.3. Details: no `STORAGE_NAS_ROOT`, `STORAGE_NAS_VOLUME_ID`, or authorized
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

**Phase 5 DEV sign-off: PASS (2026-10-12).**

| Item | DEV result |
| --- | --- |
| Historical objects intact (backup and DEV storage) | 162/162 SHA-256 |
| Historical references | 173 resolved, 0 missing |
| Unreferenced historical objects | 21 preserved; owner provenance review still open |
| Storage workflows | 8/8 PASS: 5 with historical files, 3 with synthetic files only |
| Supabase runtime traffic | 0 |

Historical content verification for travel, fleet documents and announcement
attachments is **not applicable**: the source has no such files. If a later
authorized source delta contains any, rerun those actions with real files.

This sign-off is limited to local DEV. Still pending, and not part of it: NAS
verification on the deployed server, production data/storage migration and
cutover, and formal UAT. Phase 6 (UAT) is prepared — see
`armada-single-system-fe-migration/docs/migration/phase6-uat-checklist.md` —
but has not started.
