# M2 — Cutover readiness: integration gaps and implementation plan

Status 2026-10-20. Audience: ASS engineering, HCGA, payroll and IT approvers.
Companion to `m2-supabase-backup-merge.md`. Nothing here has been deployed or merged.

## 1. What Supabase has that the standalone app cannot yet use

Migrations 034–038 bring the schema and SQL functions over; the standalone backend and
frontend have no code for the new features. Evidence: repository search, the
2026-10-19 Supabase snapshot, and the dry-run clone `m2_e_20261020_dryrun3`.

| Feature | Live data in Supabase | Standalone backend | Standalone frontend |
| --- | --- | --- | --- |
| DISC and Pauli recruitment tests | 29 completed (scores re-computed identically, 29/29); **5 candidates with both tests pending** | Public test routes exist; answer limit is 300, Pauli needs up to 1,160 | `testModuleContent.ts` knows only `eq/gca/wpi/sta`; the runner rejects unknown modules (`CandidateTestForm.tsx:105`) |
| Interview schedule, outcome, HR notes | 11 candidates with a schedule, 5 interviews with HR notes | No routes for the 4 new RPCs; workspace already returns the fields | No schedule tracker, outcome control or notes field |
| Office-vehicle usage backfill | 0 backfilled usages | No route for the backfill RPC; history/detail already return the fields | No "record afterwards" form or badge |
| HCGA employee assessment (incl. ESS self-test, director report) | 3 assessments, **all cancelled** | None of 22 RPCs exposed | No screens |
| KPI eligibility / `create_assessment_v2` fixes | Behaviour change only | Existing routes call the functions | No change needed; needs UAT |

**Release hazard in 034:** `generate_hcga_recruitment_test_session_link` assigns every
module in `hcga_recruitment_test_online_catalog()`. Applying 034 as written adds DISC and
Pauli to every new candidate link while the standalone runner cannot show them.

**Content dependency:** Pauli is fully defined in SQL (35-digit base, 40 × 30 grid, answer
`(a+b) % 10`). DISC statement texts are **not**: they live in the Supabase-era frontend
(`app/testModuleContent.ts`, `DISC_ITEMS`; originally `HR_Test_Suite.html`), which is not
on the build PC. The 24 ids and D/I/S/C mapping in SQL must match exactly.

## 2. Reuse versus new implementation

| Need | Reuse safely | Implement |
| --- | --- | --- |
| DISC runner | Step runner and Likert step of `features/recruitment/CandidateTestForm.tsx` / `testModuleContent.ts` (EQ is already a 1–5 Likert module) | `DISC_ITEMS` content (24 statements) and a module definition |
| Pauli runner | Runner shell, submit/next-module flow, public test routes | Grid renderer, digit input, timing rule, generator identical to SQL; backend per-module answer limit |
| Test results for HCGA | `TestModulePanel.tsx` / scoring display render generic `domains`; PDF via existing report helpers | Labels for DISC dimensions and Pauli accuracy/productivity |
| Interview schedule, outcome, notes | `ScoringPanel.tsx`, `CandidateDetailBlock.tsx`, recruitment API client, route table + `operation()` helper | 4 backend routes; schedule form, outcome control, notes field, schedule list |
| Vehicle backfill | `features/office-vehicle` usage form fields, history list, `get_office_vehicle_*` routes | 1 HCGA route; admin dialog; "susulan" badge |
| Employee assessment | Runner (ESS test), recruitment scoring patterns, `features/assessment` workspace/list patterns, route table | ~20 routes (HCGA, director, ESS, public token); HCGA workspace/detail, interview and leadership forms, director report, ESS test entry |
| Legacy `src/legacy/v17/*` | Reference only (V17.37 predates all five features; direct Supabase calls) | — |

## 3. Prioritised plan (one developer familiar with the codebase; working days)

| P | Item | Backend | Frontend | Tests | Total |
| --- | --- | --- | --- | --- | --- |
| P0 | Move the DISC/Pauli catalog change out of 034 into a migration released with the runner; re-run the rehearsal | — | — | 0.5 | **0.5** |
| P0 | Per-module answer limit (Pauli ≤ 1,160, others ≤ 300) | 0.25 | — | 0.25 | **0.5** |
| P1 | DISC + Pauli runner and result labels (needs `DISC_ITEMS`) | — | 3 | 1.5 | **4.5** |
| P1 | Interview schedule, outcome and HR notes | 0.5 | 1.5 | 0.5 | **2.5** |
| P1 | Decisions D1–D5 signed (see decision report) | — | — | — | owners, parallel |
| P2 | Vehicle backfill (no live usage yet) | 0.25 | 1 | 0.5 | **1.75** |
| P3 | HCGA employee assessment module (no active assessments) | 1.5 | 6.5 | 2 | **10** |
| — | KPI / assessment behaviour UAT | — | — | 0.5 | **0.5** |

Testing required per item:
- **Backend:** Vitest route/schema tests (Pauli 1,160 answers accepted, 1,161 rejected, other
  modules still ≤ 300), role denials (`public`/`member`/`hcga`/`director`), SQL smoke on an
  isolated database.
- **Frontend:** unit tests that `DISC_ITEMS` ids/dimensions equal the SQL mapping and that the
  Pauli generator equals the SQL formula for all 1,160 cells; component tests for the
  runner; browser UAT on desktop and mobile (existing Edge scripts).
- **Data parity:** re-score imported completed tests (currently 122/122 identical).
- **Migrations:** rehearsal harness, schema parity, 68-RPC before/after regression, data
  fingerprints, checksum verification from LF and CRLF checkouts, dry-run merge (11 checks).

## 4. Shortest safe path to cutover

1. P0 items (1 day). Obtain `DISC_ITEMS` from the Supabase frontend source or HCGA.
2. P1 items (about 7 days) while owners sign decisions D1–D5.
3. Business sign-off to defer P2 and P3 (data is migrated and preserved; screens follow).
4. UAT of recruitment tests, interviews, KPI and the merged decision items (about 2 days).
5. Write freeze on Supabase and Production; final capture; re-run comparison, dry-run
   merge and parity checks; approved window; apply 034–039 and `merge.sql`; copy the 12
   new office-vehicle photos; verify; release.

About **10 working days** of engineering plus the freeze window. Shorter only if HCGA
agrees to finish the 5 pending DISC/Pauli tests in Supabase before the freeze and to
pause DISC/Pauli in the standalone until P1 ships (then P0 + interviews ≈ 4 days).
