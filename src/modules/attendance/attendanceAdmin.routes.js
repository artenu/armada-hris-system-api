import { z } from 'zod'
import { routeTable, date, time, idParams, empty } from '../../shared/domain.js'
import { operation } from '../../shared/ops.js'
import { LoginError } from '../auth/auth.service.js'

// V17 HCGA Pusat Absensi. Reads are HCGA-checked projections (migration 023);
// every mutation names one audited V17 function that re-checks HCGA in SQL.
const op = (method, url, fn, args, extra = {}) => operation({ method, url, access: 'hcga', fn, args, ...extra })
const base = '/api/attendance/admin'
const statuses = ['present', 'late', 'absent', 'leave', 'permit', 'sick', 'holiday', 'off',
  'duty_outside', 'maternity_leave', 'dispensation', 'paid_off']
const cell = (max = 200) => z.string().max(max)
const nullableTime = time.nullable().optional().transform(value => value ?? null)
const optionalDate = date.nullable().optional().transform(value => value ?? null)
const reason = z.string().trim().min(1).max(2000)
const minutes = z.number().int().min(0).max(1440)
const addDays = (value, days) => {
  const result = new Date(value + 'T00:00:00Z'); result.setUTCDate(result.getUTCDate() + days)
  return result.toISOString().slice(0, 10)
}

// V17 sends at most 150 normalized machine rows per call; employee matching and
// the "fill blanks only" rules stay in import_attendance_fill_blanks().
const importBody = z.object({ rows: z.array(z.object({
  employee_no: cell(40), fingerprint_no: cell(40).optional(), attendance_date: date,
  first_in: cell(20), last_out: cell(20), status: z.enum(statuses), source_note: cell(500)
}).strict()).min(1).max(150) }).strict()
const manualBody = z.object({ employee_id: z.uuid(), date, first_in: nullableTime, last_out: nullableTime,
  status: z.enum(statuses), reason, duty_in: z.boolean(), duty_out: z.boolean() }).strict()
const manualRangeBody = z.object({ employee_id: z.uuid(), start_date: date, end_date: date, first_in: nullableTime,
  last_out: nullableTime, status: z.enum(statuses), reason }).strict()
  .refine(b => b.end_date >= b.start_date && b.end_date <= addDays(b.start_date, 92))
const shiftBody = z.object({ code: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(120),
  start_time: time, end_time: time, late_tolerance_minutes: minutes, break_minutes: minutes }).strict()
const shiftVersionBody = z.object({ name: z.string().trim().min(1).max(120), start_time: time, end_time: time,
  late_tolerance_minutes: minutes, break_minutes: minutes, effective_from: date,
  recalculate_from: optionalDate, recalculate_to: optionalDate }).strict()

// Fixed SQL with explicit time/enum casts, which the generic operation helper does not provide.
const sql = (method, url, body, fn, args, values, bodyLimit) => ({ method, url, access: 'hcga', body, bodyLimit,
  params: url.includes(':id') ? idParams : empty,
  handler: async ({ client, body: input, params }) => ({ result: (await client.query(
    `SELECT public.${fn}(${args}) AS result`, values(input, params?.id))).rows[0]?.result ?? null }) })
const required = (...keys) => ({ values }) => {
  if (keys.some(key => values[key] === null || values[key] === undefined || (Array.isArray(values[key]) && !values[key].length)))
    throw new LoginError(400, 'INVALID_REQUEST')
}

export const attendanceAdminRouteTable = [
  op('GET', `${base}/settings`, 'api_attendance_admin_settings'),
  op('GET', `${base}/roster`, 'api_attendance_admin_roster'),
  op('GET', `${base}/daily`, 'api_attendance_admin_daily', 'p_from:date,p_to:date', { guard: required('from', 'to') }),
  op('GET', `${base}/periods/:id/calendar`, 'api_attendance_admin_period_calendar', 'p_period_id:uuid@id'),
  op('POST', `${base}/periods`, 'open_monthly_operational_period', 'p_period_month:date', { guard: ({ values }) => {
    if (!values.period_month?.endsWith('-01')) throw new LoginError(400, 'INVALID_REQUEST')
  } }),
  sql('POST', `${base}/import`, importBody, 'import_attendance_fill_blanks', 'p_rows=>$1::jsonb',
    b => [JSON.stringify(b.rows)], 512 * 1024),
  sql('POST', `${base}/manual`, manualBody, 'manual_attendance_correction',
    'p_employee_id=>$1::uuid,p_date=>$2::date,p_first_in=>$3::time,p_last_out=>$4::time,p_status=>$5::public.attendance_day_status,p_reason=>$6::text,p_duty_in=>$7::boolean,p_duty_out=>$8::boolean',
    b => [b.employee_id, b.date, b.first_in, b.last_out, b.status, b.reason, b.duty_in, b.duty_out]),
  sql('POST', `${base}/manual-range`, manualRangeBody, 'manual_attendance_range',
    'p_employee_id=>$1::uuid,p_start_date=>$2::date,p_end_date=>$3::date,p_first_in=>$4::time,p_last_out=>$5::time,p_status=>$6::public.attendance_day_status,p_reason=>$7::text',
    b => [b.employee_id, b.start_date, b.end_date, b.first_in, b.last_out, b.status, b.reason]),
  sql('POST', `${base}/shifts`, shiftBody, 'api_create_shift',
    'p_code=>$1::text,p_name=>$2::text,p_start_time=>$3::time,p_end_time=>$4::time,p_late_tolerance_minutes=>$5::integer,p_break_minutes=>$6::integer',
    b => [b.code, b.name, b.start_time, b.end_time, b.late_tolerance_minutes, b.break_minutes]),
  sql('PUT', `${base}/shifts/:id`, shiftVersionBody, 'update_shift_version',
    'p_shift_id=>$1::uuid,p_name=>$2::text,p_start_time=>$3::time,p_end_time=>$4::time,p_late_tolerance_minutes=>$5::integer,p_break_minutes=>$6::integer,p_effective_from=>$7::date,p_recalculate_from=>$8::date,p_recalculate_to=>$9::date',
    (b, id) => [id, b.name, b.start_time, b.end_time, b.late_tolerance_minutes, b.break_minutes, b.effective_from, b.recalculate_from, b.recalculate_to]),
  op('POST', `${base}/shift-assignments`, 'assign_employee_shift',
    'p_employee_id:uuid,p_shift_id:uuid,p_calendar_id:uuid,p_effective_from:date,p_effective_until:date',
    { guard: required('employee_id', 'shift_id', 'calendar_id', 'effective_from') }),
  op('POST', `${base}/weekly-patterns`, 'save_weekly_shift_pattern', 'p_id:uuid=null,p_code:text,p_name:text,p_description:text,p_days:jsonb',
    { guard: ({ values }) => { if (!values.code?.trim() || !values.name?.trim() || !Array.isArray(values.days) || values.days.length !== 7) throw new LoginError(400, 'INVALID_REQUEST') } }),
  op('POST', `${base}/pattern-assignments`, 'assign_weekly_pattern',
    'p_employee_ids:uuid[],p_pattern_id:uuid,p_calendar_id:uuid,p_effective_from:date,p_effective_until:date',
    { guard: required('employee_ids', 'pattern_id', 'effective_from') }),
  op('POST', `${base}/schedule-overrides`, 'create_schedule_override',
    'p_employee_ids:uuid[],p_start_date:date,p_end_date:date,p_shift_id:uuid,p_is_off:boolean,p_reason:text',
    { guard: input => { required('employee_ids', 'start_date', 'end_date', 'is_off', 'reason')(input)
      if (input.values.end_date < input.values.start_date) throw new LoginError(400, 'INVALID_REQUEST') } }),
  op('POST', `${base}/recalculate`, 'recalculate_attendance_after_schedule', 'p_start:date,p_end:date', { guard: input => {
    required('start', 'end')(input); if (input.values.end < input.values.start) throw new LoginError(400, 'INVALID_REQUEST')
  } }),
  // Attendance points (migration 053): list with location coverage, change history,
  // and the validated V17 upsert that now records who changed what.
  op('GET', `${base}/geofences`, 'api_attendance_geofences'),
  op('GET', `${base}/geofences/:id/history`, 'api_attendance_geofence_history', 'p_geofence_id:uuid@id'),
  op('POST', `${base}/geofences`, 'upsert_geofence',
    'p_id:uuid,p_code:text,p_name:text,p_work_location_id:uuid,p_latitude:numeric,p_longitude:numeric,p_radius_m:integer,p_is_active:boolean',
    { guard: input => {
      required('code', 'name', 'work_location_id', 'latitude', 'longitude', 'radius_m', 'is_active')(input)
      const { latitude, longitude, radius_m: radius } = input.values
      if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || radius < 50 || radius > 1000) throw new LoginError(400, 'INVALID_REQUEST')
    } })
]

export async function attendanceAdminRoutes(app) {
  routeTable(app, attendanceAdminRouteTable, { unavailable: 'ATTENDANCE_UNAVAILABLE' })
}
