# Operational Employee Core — Phase 1

The standalone flow now covers Attendance self-service/correction/review,
Leave self-service/approval and generic employee service requests. Auth,
Profile, Directory, reference data and Attendance V1 are preserved. This
phase adds Node boundaries and scoped SQL readers/wrappers; no legacy
calculation/transition function body or RLS policy is rewritten.

## Legacy audit and retained rules

Sources: V17.37 frontend `app/page.tsx`, full PostgreSQL schema baseline,
and the local catalog. Direct legacy reads use `request_types`,
`request_directory`, `attendance_daily_directory`, shifts/calendars/patterns/
assignments/overrides and `operational_period_calendar_directory`.
Standalone readers project the necessary fields and explicitly scope them
to the employee or authorized reviewer, rather than grant broad table access.

Attendance V1 retains `employee_desktop_checkin`, `employee_desktop_checkout`,
`get_my_today_attendance`, `get_my_attendance_history`. Correction uses
`submit_attendance_correction` → `create_service_request` → approval_steps /
request_events / notifications. The unchanged `decide_service_request`
applies an approved correction through `manual_attendance_entry` and sets
applied_at/applied_by; rejection leaves attendance untouched. Pending requests
also leave attendance untouched. Duplicate open requests, locked periods,
reason length and requested-out-after-requested-in rules remain in SQL.
The API selects daily ID from **own** employee/date, constructs +07 times and
enforces the legacy UI's not-in-the-future date limit. A transaction advisory
lock prevents concurrent duplicate correction submissions. Applied correction
history retains the legacy manual-note/applied-correction flag.

Schedule uses unchanged `resolve_employee_schedule`: override → weekly
pattern / holiday → legacy assignment logic. Calendar and open/locked periods
are scoped to the employee; operational days are scoped to their company.
Period creation is excluded because it creates payroll records. The baseline
resolver's existing FOUND behavior is retained; DEV uses a valid weekly pattern.

Leave retains `get_my_leave_summary`, `preview_my_leave_range`,
`create_leave_request_v2` / `create_leave_request`, `cancel_my_leave_request` /
`cancel_service_request`, `decide_leave_request_v2` / `decide_service_request`,
`leave_work_dates`, `ensure_leave_entitlement`, `leave_available`,
`apply_approved_leave_attendance` and ledger/notification effects.

- Summary initializes entitlement inside its user-context transaction. Existing
  eligibility uses join_date and the requested year's end, grants 12 eligible
  days and does not overwrite an existing balance.
- Preview/submission use the resolved schedule and holidays; off days are
  excluded. DEV has Monday–Friday work, Saturday/Sunday OFF.
- Annual leave cannot span years; zero workdays and insufficient balance fail.
  A linked active manager is mandatory. No new min/max date restriction is added.
- Submission reserves annual days; approval changes reserved to used and applies
  legacy attendance; rejection/pending cancellation releases the reservation.
  Node serializes same-employee leave submissions so simultaneous reservations
  cannot race the available-balance check.
- Employee can cancel own pending requests. Legacy HCGA may cancel own approved
  leave; employee cannot. Rejected/cancelled requests cannot be cancelled again.
- The assigned manager can decide. HCGA/super admin can take over; the API and UI
  require a takeover reason when the reviewer is not the assigned manager, as
  the V17.37 decision dialog does. Finalized decisions return a state conflict.
- **Legacy creation has no overlap rejection**, and the legacy frontend has no
  overlap guard. This is preserved and verified with a rolled-back overlapping
  request, rather than inventing a new business rule.
- `apply_approved_leave_attendance` only replaces empty absent records on conflict;
  existing punched/present attendance is not overwritten. Existing permit/payable
  classification and cancellation reversal semantics remain unchanged.

Core generic requests retain `create_service_request` and
`decide_service_request`: one HCGA approval step, approved/rejected terminal
status, resolved timestamp, request-event trail and notifications. Generic API
submission always passes empty payload and refuses LEAVE/ATT_CORR, preventing
crafted generic requests from bypassing specialized calculation/validation.

`get_leave_workflow_workspace` guided approver/monitoring behavior; purpose-built
readers replace its broad response at the Node boundary. Admin leave cards/all
balances (including identity fields), bulk attendance import, manual ranges,
recalculation, balance administration, attachments, notification UI and automated
approval reminders/expiry are deferred. Their sensitive functions are not newly
granted to the runtime. No payroll/compensation fields enter Phase 1 DTOs.

## API

All endpoints require Bearer JWT. Strict Zod schemas reject unknown identity,
employee-selector or JSON workflow payload fields. Account authorization checks
active state through existing getMe, required password change and employee link.
Node authorizes HCGA role or an assigned leave approver in a user-context
transaction, checks actionable request scope before decisions, and uses fixed
parameterized SQL. PostgreSQL wrappers repeat ownership/reviewer checks.
401/403/404/409/422 errors are normalized; unknown SQL errors become
OPERATIONS_UNAVAILABLE without database details.

| Namespace | Endpoints |
| --- | --- |
| `/api/me/attendance` | GET schedule?date, GET corrections, GET corrections/:id, POST corrections |
| `/api/attendance/corrections` | GET inbox, GET :id, POST :id/approve, POST :id/reject |
| `/api/me/leave` | GET summary?year, POST preview, GET requests, GET requests/:id, POST requests, POST requests/:id/cancel |
| `/api/leave/requests` | GET inbox, GET :id, POST :id/approve, POST :id/reject |
| `/api/me/requests` | GET types, GET own history (all core types), GET :id, POST generic request |
| `/api/requests` | GET generic inbox, GET :id, POST :id/approve, POST :id/reject |

Decision JSON: optional note/takeover_reason. Cancellation: reason.
Schedule date and summary year default to the current Jakarta work date/year.
Correction: date, first_in/last_out HH:mm or null, status, reason.
Leave: leave_type, start_date, end_date, reason; preview omits type/reason.
Generic request: type_code, title, details. No employee ID or payload input.
Detail responses include safe attendance context, approver, flags and event
timeline; self-service never expands to another employee, even for HCGA.

Migration `007_operations_core.sql` guards local loopback armada_ass_dev/postgres,
creates purpose-built ops_* wrappers/readers, revokes default PUBLIC execution
on sensitive request/leave helpers and grants only scoped API functions plus
self-service leave functions to armada_app_dev. No direct table privileges,
GRANT ALL, payroll privileges, production roles or RLS changes are introduced.

## DEV / portability / verification

Fixture v3 adds one fictional day shift, one Mon–Fri calendar, one weekly
pattern/seven days, two assignments, LEAVE/ATT_CORR/DEV_SERVICE request types
and synthetic join_date/manager relationships. It inserts no requests or
hard-coded balance. The unchanged entitlement logic creates eligible balances
on demand. A complete v2 seed upgrades transactionally without password rotation
or credential-file changes. Full fresh seed and rerun remain supported; partial
or drifted fixtures safely stop. Generated workflow rows must belong to fixture
identities; unrelated data and financial identity fields remain forbidden.

Run migrations in order, then `node scripts/seed-dev.mjs`.
Run backend `npm test`, frontend `npm run test:auth`, cPanel Vite build and
`git diff --check`. With both localhost services up, opt into real synthetic E2E:

```powershell
node scripts/verify-attendance-dev.mjs
node scripts/verify-operations-dev.mjs
```

The Phase 1 script verifies pending correction immutability, duplicate rejection,
approval application, correction rejection, own-data isolation, manager-reviewed
leave, workdays/balance/invalid requests, cancellation and both decision outcomes,
generic requests, timeline, disabled login, Auth/Profile/Directory/V1 regression,
real PostgreSQL rollback/context reset and privilege denial. Marked finalized
requests are reused on rerun; temporary overlap verification rolls back. No reset,
delete, passwords, tokens or raw SQL errors are printed. Browser GPS is not
automated; the existing fictional 0,0 geofence still rejects actual locations
outside its radius.

Frontend additions are limited to `app/api`, `app/attendance`, `app/leave`,
`app/requests`, `app/shared` and standalone shell/nav styling. Existing auth
client remains the token/refresh owner. All new actions use Node APIs; legacy
app/page.tsx stays unchanged and feature-gated. No deployment or push is part
of this task. Phase 2 should begin with notification/status UX and approval
reminders/expiry, then separately audit required HCGA administration tools.
