# Phase 5 file integrity status (local DEV)

| Measure | Real backup | Synthetic tool check |
|---|---:|---:|
| Source objects inventoried | unavailable | 2 |
| Objects copied and SHA-256 verified | 0 | 1 |
| Verified again on rerun without copying | 0 | 1 |
| Mapped DEV database file references | 53 | 53 |
| References unmatched against supplied source | undetermined | 53 |
| Source objects without mapped DB record | undetermined | 2 |
| Duplicate/conflicting destinations | undetermined | 1 detected |
| Unsupported types | undetermined | 1 detected |
| Failed copies | undetermined | 0 |

The synthetic PDF and unsupported EXE were created under ignored local DEV
directories. The PDF was copied and checked, then its destination was changed
to confirm conflict detection; both were removed. They were never historical
Armada objects. The 53 unmatched references in that test are expected because
its source contained only synthetic files. This DEV count rose from 49 during
Phase 1–3 synthetic regression runs. No real source backup/manifest was found in the ASS
workspace or nearby local directories. The previous estimate of roughly 162
objects is unverified and is **not** used as a migration count.

Real file migration remains pending the local backup path. Once supplied,
run `scripts/migrate-storage-dev.mjs` as described in
`database/phase5-storage-cutover.md`, retain its private report, and replace
the unknown values above with actual verified counts. Do not consider file
cutover ready until all missing/conflict/failure entries are resolved.
