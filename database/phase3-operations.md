# Operational Domains — Phase 3

Phase 3 moves Fleet (Aset Management), Office Vehicle (Inventaris Kantor), KPI
and Assessment (employee assessments V2 and organizational assessments) behind
purpose-built Node routes. The V17.37 SQL functions keep every calculation,
transition, numbering rule, audit row and notification; none of their bodies,
RLS policies or table privileges are changed.

## Operation tables

Each domain declares an explicit route table (`src/modules/{fleet,office-vehicle,kpi,assessment}`)
built with `src/shared/ops.js`: one route → one access level → one fixed SQL
function with typed named arguments (`p_id:uuid@id`, `p_unit:jsonb`, …). The
argument specs are code constants, so the SQL text is fixed per route and every
value is a bind parameter; overloads are pinned by name. Bodies/queries are
strict Zod objects derived from the specs (unknown keys rejected, ids only from
the path). JSON payloads are plain, bounded JSON (depth 8, 5000 nodes); the SQL
reads only its own keys and takes identities/audit fields from `auth.uid()`.
Responses are `{ result }`. There is no generic RPC route.

| Access | Meaning (mirrors legacy SQL guards) |
| --- | --- |
| fleetView | `fleet_can_view()` — HCGA, FULL fleet grant, director |
| fleetEdit | `fleet_is_editor()` — HCGA or FULL fleet grant |
| hcga / view / director | HCGA; HCGA or director; director or super admin |
| member / self | linked employee or HCGA; linked employee |

Mixed-role steps (direct-manager KPI scoring, own acknowledgement, supervisor
assessment scoring, own org-assessment answers) are `member`/`self`; SQL decides
from the organization structure and evaluator snapshots.

## SQL functions retained (all unchanged)

- **Fleet (43)**: workspace, units/drivers/guarantors save/status/delete, unit
  assignment and release, access grants, inspection schedule/period units/cycle
  checklist, inspection forms start/save/get/list, repair from finding, service
  orders save/delete/start/finish, dashboards/cards/calendar, mechanics, damage
  types, repair estimates, tires save/events/inspections/history, asset documents,
  service KPI evidence, `get_my_fleet_access`.
- **Office vehicle (11)**: workspace, employee options, save vehicle, oil change
  record/update, history, monthly recap, usage detail/batch, usage start/end.
- **KPI (27)**: V17.37 review flow (`submit_kpi_review_v3`, submit, director
  approve, HCGA publish, acknowledge, return, delete, templates, attendance
  snapshot), operational cycle (open/finalize period, target items, HCGA
  realization, system pull, manager scores, finalize, final-review management,
  evidence entries, period detail) and governance (workspace, profile assignment,
  evaluator matrix, job profiles).
- **Assessment (23)**: V2 workspace/eligibility/create/detail/scores/interview/
  actions/admin mutations; organizational cycles create/open/close/recap,
  responses answers/submit/interview/review/reopen, findings and recommendations.

## Migration 009

`009_phase3_operations.sql` (loopback `armada_ass_dev`/`postgres` guard):
`p2_viewer()` gains `fleet_editor`/`fleet_view`; scoped readers replace the
legacy direct table reads — `p3_fleet_employee_options`, `p3_release_unit_assignment`
(active assignment lookup + legacy release), `p3_fleet_document_file`,
`p3_office_vehicle_notes`, `p3_office_oil_history`, `p3_office_usage_vehicle`,
`p3_office_upload_allowed`, `p3_office_photo_access`. Default PUBLIC EXECUTE is
revoked from all Phase 3 functions; EXECUTE is granted only to `armada_app_dev`
(the ambiguous zero-argument `list_fleet_mechanics()` stays ungranted). No table
grants, GRANT ALL, payroll or RLS changes.

## Storage

Buckets `fleet-asset-docs` and `office-vehicle-photos` use the Node storage
interface (DEV local filesystem). Fleet documents upload to
`<owner_type>/<owner_id>/<ms>_<name>`; saved documents may reference only their
own owner folder and open through signed links (view or download, 5 minutes).
Office photos keep the legacy layout (`<vehicle>/{pakai|kembali|bbm|body/<stage>/<side>}`,
`stnk/<key>`); usage payloads may reference only the usage vehicle's folder.
Uploads return a 5-minute preview link for unsaved drafts; saved photos are
re-authorized (HCGA/director, or photos referenced by the caller's own usage).

## DEV seed (fixture v5)

- Fictional **Director** login (`dev.director`, employee `DEV-EMP-003`) with the
  real `function_admin`/`DIRECTOR` role. A v4 database upgrades with
  `director-upgraded`: only the new password is generated and appended to the
  private credential file; existing hashes and entries are untouched.
- Configuration rows no legacy function creates: one KPI period
  (`DEV-KPI-2026-09`, standing in for the attendance-period sync that touches
  payroll), the `PEOPLE-REVIEW` assessment policy required by
  `create_assessment_v2`, and three DEV org-assessment questions. Inserted once by
  id (`config-upgraded`), never updated, verified by ownership rules.
- Phase 3 workflow rows are accepted on rerun only for DEV-numbered employees and
  DEV-named units, drivers (identity/bank fields NULL), tires, vehicles, cycles,
  KPI parameters/templates and their linked children.

## Verification

`node scripts/verify-phase3-dev.mjs` (opt-in, localhost) covers fleet units,
drivers, assignment/release, status rules, access grants (grant → edit → revoke),
director read-only, service orders (parts gate, start/finish), tires, inspection
schedule → form → finding → repair, documents with signed view/download; office
vehicle administration, STNK, usage start/end with photos and fuel receipt, oil
changes, recaps; KPI templates, manager review → HCGA publish → acknowledgement,
Director scope denial, operational period open → target items/evidence →
realization → system snapshot → manager scores → finalize, period-detail
isolation, governance; assessment V2 three-month (HCGA route) and salary review
(Director approval), organizational cycle answers → submit → interview → review →
findings/recommendations → recap; Phase 0–2 regression and runtime-role
privilege denial. Some first-run steps (period opening, operational finalization,
Director KPI scope denial) are skipped on reruns once their state exists.

## Behavior differences and known legacy defects

- Non-business database errors return mapped codes instead of raw text.
- Office/fleet uploads are validated server-side (images/PDF; owner/vehicle
  folders); legacy clients could store arbitrary paths. Fleet document file names
  are now sanitized in storage keys (display name unchanged).
- The standalone shell replaces the legacy portal switch with separate menu
  items (e.g. KPI / KPI Saya). `KpiGovernancePanel` is migrated but, as in
  V17.37, not mounted in any screen; its routes are available.
- **Legacy defect (unchanged, blocks one action):** `record_service_kpi_evidence`
  inserts status `'DONE'`, but `kpi_evidence_entries` only allows `'Ya'`/`'Tidak'`;
  the API returns `INVALID_VALUE` and rolls back. A business decision is required
  before changing that SQL.
- **Legacy scope:** `director_approve_kpi` only accepts reviews whose reviewer or
  employee reports to the Director. The DEV hierarchy (HCGA has no manager) keeps
  Phase 1 leave routing unchanged, so Director KPI approval is verified as a scope
  denial; Director approvals are exercised through Assessment V2 and Travel.
