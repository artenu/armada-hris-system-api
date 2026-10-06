# Operational Domains — Phase 2

Phase 2 moves Recruitment (including public candidate links), HCGA work
instructions and handover notes, Inventory, Training and Travel/Dinas behind
purpose-built Node routes. The V17.37 PostgreSQL workflow functions remain the
source of truth for validation, numbering, scoring and state transitions; no
legacy function body or RLS policy is rewritten.

## Retained PostgreSQL logic

| Domain | Functions called by Node (newest overload pinned with named arguments) |
| --- | --- |
| Recruitment | get_hcga_recruitment_workspace, list_hcga_employee_options, save/verify/close requisition, save/delete candidate, add_hcga_recruitment_status, save_hcga_recruitment_candidate_profile (41 args), generate self-fill and test-session links, add/delete offline test, set test conclusion, set document status, save interview / score, finalize interview, issue interview and offering letters, respond offering, recruit_hcga_candidate_as_employee |
| Candidate links | get_candidate_self_fill_form, submit_candidate_self_fill (42 args), get_candidate_test_session, get_candidate_test_session_module, submit_candidate_test_session_module (SQL scoring) |
| HCGA | get_hcga_work_workspace, save_hcga_work_instruction, add_hcga_work_status, delete_hcga_work_instruction, get_hcga_handover_notes_workspace, get_my_handover_notes_workspace, save_handover_note_draft, finalize_handover_note, cancel_handover_note, delete_handover_note |
| Inventory | get_my_inventory_workspace, hcga_register / update (10 args) / delete / assign / cancel assignment / create-and-assign (10 args) / process return / mark written off, issue_employee_inventory_receipt, verify_my_inventory_item |
| Training | get_my_training_workspace, get_training_workspace, get_training_session_detail, save/delete session, list_training_employee_options, add/remove participants, update attendance, record/delete material, toggle visibility |
| Travel | save_business_trip, get_my_business_trips, get_business_trip_workspace, decide_business_trip, request/decide cash advance, submit/decide reimbursement, approve_entertain_reimbursement, submit meeting (MoM), submit report (LPJ) |

Legacy rules preserved include: HCGA takeover reason for trip decisions, surat
tugas numbering, Rp 500.000 cash-advance minimum, entertainment > Rp 1.000.000
requiring the director before payment, LPJ totals/cash-advance reconciliation,
interview scoring (H 40% / T 60%, grades A–E, all ten aspects with evidence),
asset tags and BA (receipt/return) numbering, receipt supersession on return,
training material lock until the session date, handover TT numbering and
draft-only editing, and recruit-once per candidate.

## Migration 008

`008_phase2_operations.sql` (local loopback `armada_ass_dev`/`postgres` guard):

- `p2_viewer()` — caller capabilities (employee link, HCGA, director, super admin)
  resolved in the request's user-context transaction.
- `p2_reference(kind)` — departments/positions/work locations/employment types
  (id, name, code) for HCGA/director, replacing direct legacy table reads.
- `p2_regions` (HCGA/director) and `p2_public_regions(token, …)` (open self-fill
  link required) over an internal, ungranted `p2_region_list`.
- `p2_training_material_file(id)` — download authorization mirroring the training
  workspaces (staff: all; employee: visible, non-cancelled, unlocked on date).
- `p2_travel_trip_access(id)` — owner/reviewer check for LPJ files.
- REVOKE default PUBLIC EXECUTE from every Phase 2 workflow function and internal
  number/signature generator; GRANT EXECUTE on the called functions only to
  `armada_app_dev`. Unused legacy mutators (per-assignment test tokens,
  `add_hcga_recruitment_test_online`, `hcga_mark_inventory_returned`) are not granted.
- No table privileges, GRANT ALL, PUBLIC grants, payroll privileges, production
  roles or RLS changes. Functions remain SECURITY DEFINER owned by `postgres`.

## API

Every route declares an access level; Node checks it inside the same transaction
(`app.user_id` set locally) and the SQL functions repeat their checks. Strict Zod
schemas reject unknown fields; ids come only from the path. There is no generic
RPC route. P0001 messages (business rules written in the legacy functions, shown
verbatim by V17.37) are returned as `{ error, message }`; any other database
error becomes a stable code (DUPLICATE, DATA_IN_USE, REFERENCE_INVALID,
REQUIRED_FIELD_MISSING, INVALID_VALUE or `<DOMAIN>_UNAVAILABLE`) without text.

| Namespace | Access | Endpoints |
| --- | --- | --- |
| `/api/me/capabilities` | member | menu capabilities (UI convenience) |
| `/api/recruitment` | view (HCGA/director) reads, HCGA writes | workspace, employee-options, reference/:kind, regions/:level; requisitions (POST, PUT :id, :id/verify, :id/close); candidates (POST, PUT, DELETE, :id/statuses, :id/profile, :id/self-fill-link, :id/test-session-link, :id/offline-tests, :id/test-conclusion, :id/interviews, :id/interview-letters, :id/offering-letters, :id/recruit); test-assignments/:id (DELETE); document-checklist/:id; interviews/:id (PUT, /finalize); interview-scores/:id; offering-letters/:id/response |
| `/api/public/candidate` | public, rate-limited, token-scoped | self-fill/:token (GET, POST), self-fill/:token/regions/:level, tests/:token, tests/:token/modules/:key (GET, POST) |
| `/api/hcga` | view reads, HCGA writes | work-instructions (GET, POST, PUT :id, DELETE :id, :id/statuses), employee-options, handover-notes (GET, DELETE :id) |
| `/api/me/handover-notes`, `/api/handover-notes/:id/cancel` | self / member | own workspace, draft POST/PUT, :id/finalize; cancel (owner or HCGA in SQL) |
| `/api/me/inventory`, `/api/inventory` | self / HCGA | own view (admin collections removed), handovers/:id/verify; workspace, assets (POST, PUT, DELETE, :id/assign, :id/cancel-assignment, :id/return, :id/write-off), assignments, employees/:id/receipts |
| `/api/me/training`, `/api/training` | self / view / HCGA | own view; workspace; sessions (POST, GET/PUT/DELETE :id, :id/participants, :id/materials upload), participants/:id (DELETE, /attendance), materials/:id (DELETE, /visibility, /link) |
| `/api/me/travel`, `/api/travel` | self / view / HCGA / director | own trips, trips (POST, :id/cash-advances, :id/reimbursements, :id/meeting, :id/report, :id/files upload); trips/:id/files/link; workspace; trips/:id/approve|reject; cash-advances/:id/disburse|reject; reimbursements/:id/pay|reject|director-approve |
| `/api/files/:name?token=` | signed link | streams a stored object (nosniff, sandbox CSP except PDF, active types downloaded) |

Public candidate routes never set a user context, never accept a JWT or cookies,
validate the 40-hex token format, return only the candidate's own biodata draft
(no ids, tokens or HCGA metadata) and only progress (never scores) after a test.

## Storage boundary

`src/storage` is the file abstraction. DEV uses a local filesystem provider
(`STORAGE_LOCAL_ROOT`, default `./storage`, gitignored); the NAS provider is
Phase 5. Business metadata stays in PostgreSQL. Uploads are raw
`application/octet-stream` bodies with `X-File-Name`/`X-File-Type` to
purpose-built routes; object names keep the legacy layout
(`training-materials/<session>/<ms>_<name>`, `dinas-files/<trip>/lpj/<ms>_<name>`).
Training upload stores the object and records metadata in one authorized
transaction; any failure removes the object. Downloads use HMAC-signed links
(key from `STORAGE_SIGNING_SECRET` or derived from the JWT secret) with the
legacy lifetimes (materials 1 hour, LPJ 5 minutes). No migrated frontend code
calls Supabase Storage.

## Frontend

`app/api/{recruitment,hcga,inventory,training,travel,result}.ts` are the domain
clients; the V17.37 modules were copied unchanged in UI into
`app/recruitment`, `app/hcga`, `app/inventory`, `app/training`, `app/travel`,
with only data access replaced (same `{ data, error }` handling). The standalone
shell shows them by server capabilities. Public candidate entries load the
Node-backed forms when `VITE_STANDALONE_AUTH=true`. Legacy `app/*.tsx` modules
and `app/page.tsx` remain untouched for the feature-gated Supabase mode until
final cleanup.

## Behavior differences

- Non-business database errors show a mapped message instead of raw PostgreSQL text.
- Uploads are validated server-side to the legacy UI's accepted types (training
  .pdf/.ppt/.pptx up to 50 MB; LPJ raster images up to 15 MB, no SVG). LPJ
  reports may reference only objects under the same trip's `lpj/` folder.
- Material deletion removes metadata first and the object after commit.
- Candidate self-fill returns only biodata fields; region lookups require an open
  self-fill link; test submission returns `{ done, next_module_key }`.
- The self inventory route omits admin collections even for HCGA; the admin view
  uses `/api/inventory/workspace`.
- HCGA "portal switch" is replaced by separate menu items (Inventaris Saya /
  Inventaris Karyawan, Pelatihan Saya). Existing Supabase objects are not yet
  migrated, so legacy file paths return 404 in DEV until Phase 5.

## Verification

Run migrations in order, `node scripts/seed-dev.mjs` (fixture v4), backend
`npm test`, frontend `npm run test:auth`, the cPanel Vite build and
`git diff --check`. With localhost services up, opt into the real synthetic E2E:

```powershell
node scripts/verify-phase2-dev.mjs
```

It covers the Recruitment chain (requisition → candidate → self-fill → online
test → interview → letters → offering → recruit, plus rollback of a failed
recruit), work instructions, handover isolation, inventory assign → verify →
receipt → return → write-off, training session/participants/attendance and
signed material links/locks, travel trip decision, cash advance, LPJ with
photo, reimbursement and director-gated entertainment, Phase 0/1 regression,
and runtime-role privilege denial. Each run creates new DEV-named records; a
candidate is recruited as an employee only once across reruns.
