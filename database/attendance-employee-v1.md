# Employee Attendance V1

The standalone route is login → Kehadiran → today's status → geolocated check-in
→ geolocated check-out → own date-range history. This slice adds four Node APIs;
it does not migrate HCGA tools or change the legacy frontend path.

## Source audit

Source of truth: frontend `app/page.tsx` V17.37 and
`database/baseline/000_full_schema.sql`. A = employee self-service;
B = HCGA/admin; C = calculation/background; D = deferred integration.

| Flow / legacy access | Class | V1 decision |
| --- | --- | --- |
| `employee_desktop_checkin`, `employee_desktop_checkout` (desktop and mobile geolocation) | A | Preserved SQL, called only through Node |
| `get_my_today_attendance` | A | Preserved SQL; Node removes employee identifier from DTO |
| `get_my_attendance_history` | A | Preserved SQL; explicit date range, maximum end-start 92 days |
| `get_my_attendance_periods` | A/D | Deferred period selector; V1 defaults to current Jakarta month-to-date |
| ESS dashboard attendance widgets / `my_attendance_widget_flags` | A/D | Deferred dashboard integration; dedicated today API instead |
| `submit_attendance_correction` (ESS and correction form) | A/D | Deferred; depends on service-request workflow and locked periods |
| `get_attendance_dashboard_detail` | B/D | Deferred; legacy super admin, HCGA or director authorization |
| `attendance_daily_directory` reads, employee/date/range filters, summary and CSV export | B/D | Deferred; no directory/raw-log SQL access added |
| `manual_attendance_correction`, quick correction, `manual_attendance_range` | B/D | Deferred; HCGA/super admin, reason and period-lock rules |
| `import_attendance_fill_blanks`, `manual_attendance_entry`, fingerprint matching | B/D | Deferred; preserves manual-correction precedence and import recovery rules |
| `process_attendance_range`, `process_attendance_day` | C/D | Deferred; baseline range function lacks role guard, so implicit EXECUTE revoked locally |
| `recalculate_attendance_after_schedule`, `recalculate_attendance_metrics`, `_recalculate_attendance_metrics_core` | C/D | Deferred; no recalculation invoked by check-out |
| `shifts` insert/read, `update_shift_version` | B/D | Deferred; SQL schedule resolution retained internally |
| `assign_employee_shift`, `save_weekly_shift_pattern`, `assign_weekly_pattern`, `create_schedule_override` | B/D | Deferred schedule management |
| `work_calendars`, `attendance_periods`, `weekly_shift_patterns`, `weekly_shift_pattern_days`, `employee_pattern_assignments`, `employee_schedule_overrides` reads | B/D | Deferred configuration UI |
| `operational_period_calendar_directory`, `open_monthly_operational_period` | B/D | Deferred; opening periods also creates payroll and must be a separately audited slice |
| KPI snapshots, training participation and fleet calendars | D | Separate modules; unchanged |

Attendance dependencies: `app_users`, `employees`, `attendance_daily`,
`attendance_raw_logs`, `attendance_geofences`, `attendance_periods`, `shifts`,
`work_locations`, `employee_schedule_overrides`, `employee_pattern_assignments`,
`weekly_shift_pattern_days`, `employee_shift_assignments`, `work_calendars`,
`holidays`; history also reads applied `attendance_corrections`.
Correction/import additionally depend on `service_requests`,
`attendance_manual_audit`, fingerprint assignments and schedule calculation.
No period is seeded: legacy period-opening/period triggers couple to payroll.

Existing RLS remains enabled: `daily_read_scope` permits own employee or
HCGA/super admin; `corrections_read_scope` follows the daily owner;
`raw_read_admin`/`manual_audit_admin_read` restrict raw/audit reads.
Master shift/geofence reads have legacy authenticated policies, while schedule
and calendar writes require HCGA/super admin. V1 grants no table access.
The four preserved SECURITY DEFINER functions perform explicit self selection
through `my_employee_id()` (active `app_users`, `auth.uid()`). Their owner executes
internal schedule/log SQL; RLS alone does not enforce their self-service boundary.
Node additionally validates the account with `getMe`, required password change,
employee linkage and verified JWT subject, and establishes transaction-local
`app.user_id`. No API accepts an employee selector.

## Preserved punch rules

- Device class must be desktop/mobile. GPS accuracy must be at most 350 metres;
  the API also rejects missing, nonfinite, negative or out-of-range coordinates.
- Employee must be linked to an active account and an active work-location
  geofence. The nearest geofence must contain the device position.
- PostgreSQL `now()` supplies timestamps; work date is `Asia/Jakarta`.
  Frontend formats punch times explicitly in that timezone.
- Check-in refuses an already recorded first-in and any locked period containing
  today's date. Check-out requires first-in and refuses an existing last-out.
  **Legacy check-out has no locked-period check; this is preserved.**
- Check-in resolves overrides, weekly patterns, calendars/holidays and legacy
  assignments through the unchanged resolver. Without a resolved shift, legacy
  permits attendance and records present. Always-present skips late calculation.
- With a shift, late minutes use shift start plus late tolerance. Check-in upserts
  the daily row; check-out updates last-out and note. Check-out does not calculate
  worked/early minutes; those remain for later HCGA calculation, as in legacy.
- Each successful punch inserts a web raw log with ESS-DESKTOP/ESS-MOBILE source,
  coordinates, accuracy and distance. Existing daily classifier/timestamp/permit
  triggers remain. No payroll function or table is invoked by these punches.
- Node serializes punches for the same user with a transaction advisory lock,
  covering the first-row race that legacy's row lock alone does not cover.
  Any function failure rolls back its transaction and context.

## API contract

All require Bearer JWT. Unknown query/body fields, including `employee_id`,
are rejected with 400 `INVALID_REQUEST`.

| Method/path | Input | Output |
| --- | --- | --- |
| GET `/api/me/attendance/today` | No parameters | date, timezone, first_in, last_out, status, recorded shift_name |
| GET `/api/me/attendance/history` | start/end ISO dates, end-start 0–92 days | items with own timestamps/status/shift/location and legacy attendance metrics/notes/correction flag |
| POST `/api/me/attendance/check-in` | latitude, longitude, accuracy_m, device_class | saved/time/geofence result, status/late_minutes |
| POST `/api/me/attendance/check-out` | Same | saved/time/geofence result |

Unlinked employee: 422; duplicate/missing punches or locked check-in: 409;
GPS accuracy/radius/unconfigured geofence: 422; unknown database errors: 500
`ATTENDANCE_UNAVAILABLE`, without raw SQL details. Auth retains 401/403 handling.
DTOs exclude employee selectors, payable-day/payroll/bank/tax/password fields.

Migration 006 requires local loopback `armada_ass_dev` as `postgres`. It revokes
baseline PUBLIC EXECUTE for employee/admin/calculation/schedule attendance
functions, then grants only the four employee functions to `armada_app_dev`.
It grants no tables, admin functions or payroll privileges and changes no RLS
policy/function body. Later admin slices need explicit grants and Node guards.

## DEV seed and verification

Fixture v2 adds one **fictional** geofence at latitude/longitude **0,0**, radius
100m. This is for API simulation, not a real office location. Browser punches
still use real geolocation and correctly fail outside that point. Do not bypass
geolocation or copy production geofences to make a local browser punch succeed.
No shift/calendar is seeded because legacy punch functions permit no shift.
Today shows a recorded shift when one exists; pre-punch schedule preview is deferred.

`node scripts/seed-dev.mjs` upgrades a complete v1 seed additively without password
rotation or credential-file changes. Reruns allow attendance/raw logs only for
fixture employee IDs and otherwise keep the strict unrelated-data checks.

Run backend `npm test`, frontend `npm run test:auth`, and frontend
`node node_modules/vite/bin/vite.js build --config vite.cpanel.config.ts`.
With both localhost services running, opt in to real synthetic integration:

```powershell
node scripts/verify-attendance-dev.mjs
```

This script guards the local DB, uses only ignored local credentials, checks
runtime privilege denial, SQL rollback/context reset, API auth/identity/GPS/
punch/duplicate/history/isolation behavior and Profile/Directory regression.
It retains the synthetic employee's daily record; reruns reuse existing punches
without delete/reset. Temporary HCGA punches are rolled back. No password/token
or raw database error is printed. Browser rendering/geolocation is not automated
by this API-level verification.

Next slice: employee correction submission and status through service requests,
then Leave self-service with independently audited balance/approval rules.
