# M2 — Production database and storage synchronisation: execution and rollback checklist

Audience: ARMADA-SRV administrator, build-PC operator, and the approvers. **Do not start until
every item in section 0 is signed.** Every step stops at the first failed check. Nothing in this
checklist touches Supabase except the read-only drift check in step 1.

Fixed inputs (approved source snapshots, not re-taken):
- Supabase database: `ixydwqxwxchfazuajuit-20261019T103858Z` (snapshot 2026-10-19 10:38:58Z),
  `source-db.dump.gpg` SHA-256 `065ff2a7…ec2fc0e`.
- Supabase storage: `ixydwqxwxchfazuajuit-20261019T163747Z`, 174 objects; delta package
  `storage-delta-20261020.tar.enc` SHA-256 `3c89b10c…7ee0f80` (12 files, 19,342,567 bytes).
- Schema: migrations 034–038 from branch `m2-schema-compat-20261020` (the DISC/Pauli catalog change
  is held in `database/pending/` and is **not** applied).
- Owner decisions: `m2-decisions-*.json` with `"status": "approved"`.

## Prepared package (2026-10-20, outside Git: `C:\ArmadaSystem\ass-m2-20261019\production-package\`)

| File | Purpose | SHA-256 (ciphertext/file) |
| --- | --- | --- |
| `m2-db-kit-1e7ad8a.zip` | Runner + migrations 001–038 + baseline/bootstrap + `pg` modules, from commit `1e7ad8a`; verified against Production's ledger (33/33, baseline marker) | `14402E34…AD37712` |
| `merge-final-approved-20261020.sql.enc` | Final merge with approved D1–D5: 2,051 inserts, 288 guarded updates, 0 deletes | `9EA0E7DA…D6C6` |
| `rollback-final-approved-20261020.sql.enc` | Guarded reversal of exactly those rows | `C8BB8933…E9542` |
| `storage-delta-20261020.tar.enc` + `storage-delta-manifest.json` | 12 Supabase-only files, per-file SHA-256 | `3C89B10C…0F80` |
| `m2-decisions-approved-20261020.json`, `decisions-applied-final.json`, `simulation-report-final.json`, `package-index.json` | Approval record and evidence (keys and counts only) | see `SHA256SUMS-final-20261020.txt` |

Keys travel separately: `m2-merge-package-20261020.key` (SQL files), `m2-storage-delta-20261020.key`
(storage delta). The packaged `merge.sql` is valid **only** if Production is still exactly as exported
on 2026-10-19 23:44 (+07); its guards refuse otherwise. Step 3 decides whether it can be used as is.

**Supabase drift (read-only check 2026-10-20 06:31 +07):** writes after the approved snapshot were
found (1 new KPI audit row, 3 KPI entry and 1 KPI review update, 1 recruitment profile update, 3
account rows). Step 1.2 therefore requires the final capture at the freeze unless the owner accepts
losing those changes.

## 0. Approvals (all required)

- [x] Owner decisions D1–D5 approved (2026-10-20, `m2-decisions-approved-20261020.json`, 20 rows).
- [ ] Release commit of `m2-schema-compat-20261020` approved for Production (migrations 034–038 and
      the line-ending-independent checksum runner).
- [ ] Maintenance window agreed; ASS users informed; rollback owner named.
- [ ] Supabase write status since 2026-10-19 10:38:58Z confirmed (see step 1). Writes after that
      moment are **not** in the approved snapshot.
- [ ] Explicit "go" for the live merge from the project owner.

## 1. Freeze and confirm the sources (window start)

1. Stop ASS write traffic (maintenance mode / stop the ASS backend service) — server admin.
2. Supabase drift check (read-only, build PC): compare current row counts and latest
   `created_at`/`updated_at` for the migrated tables with the snapshot manifest. If anything changed
   after 10:38:58Z (it had by 2026-10-20 06:31 +07), take the final Supabase capture now, during the
   freeze, with `m2-source-snapshot.mjs --write-freeze confirmed` and `m2-storage-backup.mjs`, restore
   it as `m2_b_<final>`, and use it as the source in step 3; or obtain the owner's written acceptance
   of losing those changes.
3. Production: confirm no ASS process is writing (`pg_stat_activity` shows only the admin session).

## 2. Production safety backup (ARMADA-SRV)

```powershell
$Bin='<PostgreSQL 17 bin>'; $T=Get-Date -Format yyyyMMdd-HHmmss; $B="D:\ARMADA_SYSTEM\ASS\production\backups\pre-m2-$T"
New-Item -ItemType Directory $B | Out-Null
& "$Bin\pg_dump.exe" -h 127.0.0.1 -p 55442 -U postgres -d armada_ass_prod -Fc -f "$B\armada_ass_prod.dump"
& "$Bin\pg_restore.exe" --list "$B\armada_ass_prod.dump" | Out-Null; if ($LASTEXITCODE) { throw 'backup unreadable' }
Get-FileHash "$B\armada_ass_prod.dump" | Format-List
Get-ChildItem D:\ARMADA_SYSTEM\ASS\production\storage -Recurse -File | Get-FileHash | Export-Csv "$B\storage-before.csv" -NoTypeInformation
```
- [ ] Copy the dump to the approved off-host backup location and record its SHA-256.

## 3. Final plan from the frozen Production state (build PC)

1. Export Production exactly as for M2 (read-only `pg_dump -Fc` + storage manifest, encrypted with
   OpenSSL, key sent separately). Verify `SHA256SUMS` before and after decryption.
2. `node scripts/m2-restore-snapshot.mjs … --database m2_c_<final> --kind production` (isolated).
3. Apply 034–038 to that clone with the M2 rehearsal harness; data fingerprints must be unchanged and
   schema parity PASS (2 intentional differences only).
4. `node scripts/m2-compare.mjs … --baseline m2_a_baseline --source m2_b_20261019 --production m2_c_<final>_mig038 --label final-<date>`
   If the fresh Production export and the final Supabase source are unchanged from the rehearsed ones
   (identical counts and row fingerprints), the packaged `merge-final-approved-20261020.sql` may be
   used; otherwise generate a new one with the same approved decisions:
5. `node scripts/m2-merge-simulate.mjs … --compare final-<date> --clone m2_e_<final> --label merge-final-<date> --decisions <approved file> --require-approved --storage-manifest <Supabase storage manifest> --encrypt-with <passphrase file>`
   (the run stops if any approved decision row no longer exists or now collides).
   - [ ] Result PASS, all 11 checks; `decisions.status` = approved; every decision row found
     (the run refuses otherwise); account rows only by decision.
   - [ ] `verify-decisions` PASS (decision columns exact, credentials, roles, permissions, login path,
     leave balance/ledger, payroll tables byte-identical).
   - [ ] Storage reference scan: 0 missing after the delta copy.
   - [ ] Any account with live Production sessions among D2 → **stop** for a separate decision.
6. Re-encrypt `merge.sql` and `rollback.sql` for ARMADA-SRV with OpenSSL (AES-256-CBC, PBKDF2 600,000,
   SHA-256), new key file sent separately; record SHA-256 of ciphertext and plaintext.

## 4. Apply schema migrations (ARMADA-SRV, from the approved release)

```powershell
$Id='<pg_controldata system identifier: 7696176948006751160>'
node scripts/production-db.mjs --phase plan          # 38 migrations; 034-038 listed with their hashes
node scripts/production-db.mjs --phase verify --host 127.0.0.1 --port 55442 --cluster-id $Id --database armada_ass_prod --user postgres   # 33 applied before
node scripts/production-db.mjs --phase migrate --host 127.0.0.1 --port 55442 --cluster-id $Id --database armada_ass_prod --user postgres --execute
node scripts/production-db.mjs --phase verify --host 127.0.0.1 --port 55442 --cluster-id $Id --database armada_ass_prod --user postgres   # expect applied 38 / expected 38
```
Each migration is one transaction with its ledger row; a failure rolls back that migration only and
stops. Do not edit ledger rows.

## 5. Apply the data merge (ARMADA-SRV)

```powershell
# decrypt merge.sql into the restricted import folder, verify its plaintext SHA-256, then:
& "$Bin\psql.exe" -X -v ON_ERROR_STOP=1 --single-transaction -h 127.0.0.1 -p 55442 -U postgres -d armada_ass_prod -f "<import>\merge.sql" *> "$B\merge-output.log"
if ($LASTEXITCODE) { throw 'merge aborted - nothing was committed' }
```
The script refuses to run if any Production row count or touched row differs from the plan, keeps
foreign-key triggers enabled, disables only user triggers during the transaction and restores them.
Keep `merge-output.log` (it lists the new ids given to remapped history rows).

## 6. Storage delta (ARMADA-SRV)

```powershell
$S='D:\ARMADA_SYSTEM\ASS\production\storage'; $I='<restricted import folder>'
# decrypt storage-delta-20261020.tar.enc (OpenSSL, separate key), check tar SHA-256 = 8931fb32…a1b9e53, extract to $I\delta
$m = Get-Content "$I\storage-delta-manifest.json" -Raw | ConvertFrom-Json
foreach ($o in $m.objects) {
  $src = Join-Path "$I\delta" $o.local_path; $dst = Join-Path $S ($o.path -replace '/', '\')
  if ((Get-FileHash $src).Hash -ne $o.sha256.ToUpper()) { throw "source hash $($o.path)" }
  if (Test-Path $dst) { throw "exists, not overwritten: $($o.path)" }
  New-Item -ItemType Directory -Force (Split-Path $dst) | Out-Null; Copy-Item $src $dst
  if ((Get-FileHash $dst).Hash -ne $o.sha256.ToUpper()) { throw "copy hash $($o.path)" }
}
```
- [ ] 12 files copied, 0 overwritten; storage root now 175 files including the volume marker.

## 7. Verify before reopening

- [ ] `production-db.mjs --phase verify` passes (38/38, runtime role restricted).
- [ ] Row counts per merged table equal the plan's post-merge counts (in `merge.sql` guards).
- [ ] Decision spot checks: D1 account `disabled`; D2/D3 accounts log in through the ASS API with the
      owners present (or via approved reset); D4 balances; D5 records visible to payroll.
- [ ] `GET /health` reports `armada_ass_prod`, `armada_app_prod`, storage ok; HCGA, Director, employee
      and Super Admin portals load; recruitment workspace, KPI, office vehicle, leave and payroll
      screens open; one attachment from the delta downloads with the expected hash.
- [ ] Re-enable write traffic; monitor logs for one business day.

## 8. Rollback

| Failure point | Action |
| --- | --- |
| Step 4 migration fails | That migration is rolled back automatically; earlier ones remain (additive). Stop; restore from step-2 backup only if the owner decides to revert the schema. |
| Step 5 merge aborts | Nothing was committed (single transaction). Keep the freeze, investigate, regenerate the plan (step 3). |
| Problem found after step 5, no new writes yet | Run `rollback.sql` the same way; it reverts exactly the merged rows (guarded by fingerprints) and refuses if anything else changed. |
| Problem found after new writes, or schema must revert | Restore the step-2 dump into a new database, verify, and switch the application to it (approved recovery plan); never restore over the live database. |
| Storage | Remove only the 12 delta files listed in the manifest after checking their hashes; nothing else was changed. |
