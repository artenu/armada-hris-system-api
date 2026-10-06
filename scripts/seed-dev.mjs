import { randomBytes } from 'node:crypto'
import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import pg from 'pg'
import bcrypt from 'bcrypt'
import dotenv from 'dotenv'
import { changeRequiredPasswordSchema, normalizeLoginIdentifier } from '../src/modules/auth/auth.schema.js'

export const backendRoot = fileURLToPath(new URL('../', import.meta.url))
export const fixturePath = join(backendRoot, 'database/seeds/dev-fixtures.json')
export const credentialsPath = join(backendRoot, 'database/private/dev-seed-credentials.local.txt')
export const PASSWORD_COST = 12
export const columns = {
  'public.companies': ['id', 'code', 'name', 'is_active'],
  'public.departments': ['id', 'company_id', 'code', 'name', 'is_active'],
  'public.divisions': ['id', 'department_id', 'code', 'name', 'is_active'],
  'public.positions': ['id', 'division_id', 'grade_id', 'code', 'name', 'is_active'],
  'public.work_locations': ['id', 'code', 'name', 'city', 'latitude', 'longitude', 'checkout_radius_m'],
  'public.employment_types': ['id', 'code', 'name'],
  'public.employees': ['id', 'employee_no', 'full_name', 'company_id', 'position_id', 'employment_type_id', 'work_location_id', 'status', 'employment_relationship', 'lifecycle_status', 'work_email'],
  'public.employee_addresses': ['id', 'employee_id', 'address_type', 'street_address', 'province_code', 'city_code', 'district_code', 'village_code', 'postal_code', 'same_as_ktp'],
  'auth.users': ['id', 'email', 'created_at', 'email_confirmed_at', 'deleted_at', 'banned_until', 'is_anonymous'],
  'public.app_users': ['user_id', 'employee_id', 'email', 'full_name', 'status', 'must_change_password', 'mfa_required'],
  'public.user_roles': ['id', 'user_id', 'role', 'function_code', 'company_id', 'valid_from', 'valid_until', 'granted_by'],
  'public.attendance_geofences': ['id', 'code', 'name', 'work_location_id', 'latitude', 'longitude', 'radius_m', 'is_active'],
  'public.shifts': ['id','code','name','start_time','end_time','crosses_midnight','late_tolerance_minutes','break_minutes','is_active','logical_code','version_effective_from','is_off'],
  'public.work_calendars': ['id','code','name','work_location_id','weekdays','effective_from','effective_until','is_active'],
  'public.weekly_shift_patterns': ['id','code','name','description','is_active','created_by'],
  'public.weekly_shift_pattern_days': ['pattern_id','weekday','shift_id','is_off'],
  'public.employee_pattern_assignments': ['id','employee_id','pattern_id','calendar_id','effective_from','effective_until','assigned_by'],
  'public.request_types': ['id','code','name','description','icon_code','sla_hours','requires_attachment','is_active'],
  'public.training_categories': ['id','code','name','description','sort_order','is_active']
}
const operationsTables = ['public.shifts','public.work_calendars','public.weekly_shift_patterns','public.weekly_shift_pattern_days','public.employee_pattern_assignments','public.request_types']
const usernames = ['dev.employee', 'dev.hcga', 'dev.disabled']
const environmentKeys = ['DEV_SEED_EMPLOYEE_PASSWORD', 'DEV_SEED_HCGA_PASSWORD', 'DEV_SEED_DISABLED_PASSWORD']
const expectedCounts = [2, 1, 1, 1, 1, 1, 2, 2, 3, 3, 2, 1, 1, 1, 1, 7, 2, 3, 1]
// Fixture v4 (Phase 2) rows: a DEV training category and a fictional company with
// the code the unchanged recruit_hcga_candidate_as_employee() requires ('ALI').
const phase2RowIds = fixture => new Set([...fixture.tables['public.companies'].filter(row => row.code === 'ALI'), ...fixture.tables['public.training_categories']].map(row => row.id))
// Phase 2 workflow rows created through the API must stay synthetic: DEV-named
// records, or rows owned by fixture employees. Counter tables hold only sequences.
const devCandidates = "SELECT id FROM public.hcga_recruitment_candidates WHERE candidate_name LIKE 'DEV %'"
const ownTrips = 'SELECT id FROM public.dinas_trips WHERE employee_id = ANY($1::uuid[])'
const devSessions = "SELECT id FROM public.training_sessions WHERE topic LIKE 'DEV %'"
export const phase2Ownership = {
  'public.hcga_recruitment_requisitions': "x.position_title LIKE 'DEV %'",
  'public.hcga_recruitment_candidates': "x.candidate_name LIKE 'DEV %'",
  'public.hcga_recruitment_candidate_profiles': 'x.candidate_id IN (' + devCandidates + ') AND x.id_number IS NULL AND x.npwp_number IS NULL AND x.bank_account_no IS NULL',
  'public.hcga_recruitment_document_checklist': 'x.candidate_id IN (' + devCandidates + ')',
  'public.hcga_recruitment_interviews': 'x.candidate_id IN (' + devCandidates + ')',
  'public.hcga_recruitment_interview_scores': 'x.interview_id IN (SELECT id FROM public.hcga_recruitment_interviews WHERE candidate_id IN (' + devCandidates + '))',
  'public.hcga_recruitment_interview_letters': 'x.candidate_id IN (' + devCandidates + ')',
  'public.hcga_recruitment_offering_letters': 'x.candidate_id IN (' + devCandidates + ')',
  'public.hcga_recruitment_status_history': 'x.candidate_id IN (' + devCandidates + ')',
  'public.hcga_recruitment_test_assignments': 'x.candidate_id IN (' + devCandidates + ')',
  'public.hcga_letter_number_counters': 'true',
  'public.hcga_work_instructions': "x.instruction_text LIKE 'DEV %'",
  'public.hcga_work_instruction_status_history': "x.instruction_id IN (SELECT id FROM public.hcga_work_instructions WHERE instruction_text LIKE 'DEV %')",
  'public.handover_notes': 'x.sender_employee_id = ANY($1::uuid[])',
  'public.handover_note_items': 'x.note_id IN (SELECT id FROM public.handover_notes WHERE sender_employee_id = ANY($1::uuid[]))',
  'public.handover_note_sequence': 'true',
  'public.employee_inventory_assets': "x.item_name LIKE 'DEV %'",
  'public.employee_inventory_handovers': "x.employee_id = ANY($1::uuid[]) AND x.asset_id IN (SELECT id FROM public.employee_inventory_assets WHERE item_name LIKE 'DEV %')",
  'public.employee_inventory_receipts': 'x.employee_id = ANY($1::uuid[])',
  'public.employee_inventory_return_receipts': 'x.employee_id = ANY($1::uuid[])',
  'public.employee_inventory_asset_sequences': 'true',
  'public.employee_inventory_receipt_sequence': 'true',
  'public.training_sessions': "x.topic LIKE 'DEV %'",
  'public.training_participants': 'x.employee_id = ANY($1::uuid[]) AND x.session_id IN (' + devSessions + ')',
  'public.training_materials': 'x.session_id IN (' + devSessions + ')',
  'public.dinas_trips': 'x.employee_id = ANY($1::uuid[])',
  'public.dinas_cash_advances': 'x.trip_id IN (' + ownTrips + ')',
  'public.dinas_reimbursements': 'x.trip_id IN (' + ownTrips + ')',
  'public.dinas_meetings': 'x.trip_id IN (' + ownTrips + ')',
  'public.dinas_reports': 'x.trip_id IN (' + ownTrips + ')'
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const requiredRls = ['public.app_users', 'public.user_roles', 'public.employees', 'public.employee_addresses', 'public.attendance_geofences', 'public.attendance_daily', 'public.attendance_raw_logs']

export class SeedError extends Error {
  constructor(code) { super(code); this.code = code }
}
function requireCondition(condition, code) {
  if (!condition) throw new SeedError(code)
}
export function validateTarget(config) {
  requireCondition(config.nodeEnv === 'development', 'DEV_ONLY')
  requireCondition(config.host === 'localhost', 'LOCALHOST_ONLY')
  requireCondition(Number(config.port) === 5432, 'LOCAL_PORT_ONLY')
  requireCondition(config.database === 'armada_ass_dev', 'DEV_DATABASE_ONLY')
  requireCondition(config.user === 'postgres', 'LOCAL_ADMIN_REQUIRED')
}
export function validateFixture(fixture) {
  requireCondition(fixture?.version === 4 && Array.isArray(fixture.logins), 'INVALID_FIXTURE')
  requireCondition(isDeepStrictEqual(Object.keys(fixture).sort(), ['logins', 'operations', 'tables', 'version']), 'INVALID_FIXTURE')
  requireCondition(isDeepStrictEqual(Object.keys(fixture.tables).sort(), Object.keys(columns).sort()), 'INVALID_FIXTURE_TABLES')
  for (const [index, [table, keys]] of Object.entries(columns).entries()) {
    const rows = fixture.tables[table]
    requireCondition(Array.isArray(rows) && rows.length === expectedCounts[index], 'INVALID_FIXTURE_COUNTS')
    const ids = new Set()
    for (const row of rows) {
      requireCondition(isDeepStrictEqual(Object.keys(row).sort(), [...keys].sort()), 'INVALID_FIXTURE_COLUMNS')
      const primaryId = table==='public.weekly_shift_pattern_days' ? row.pattern_id+':'+row.weekday : row.id ?? row.user_id
      requireCondition((table==='public.weekly_shift_pattern_days' || uuid.test(primaryId)) && !ids.has(primaryId), 'INVALID_FIXTURE_UUID')
      ids.add(primaryId)
      for (const [key, value] of Object.entries(row)) {
        if ((key === 'id' || key.endsWith('_id')) && value !== null) requireCondition(uuid.test(value), 'INVALID_FIXTURE_UUID')
        requireCondition(value === null || ['string', 'boolean', 'number'].includes(typeof value) ||
          (table==='public.work_calendars' && key==='weekdays' && isDeepStrictEqual(value,[1,2,3,4,5])), 'INVALID_FIXTURE_VALUE')
        if (key.endsWith('_at') || key === 'valid_from') requireCondition(value === null || Number.isFinite(Date.parse(value)), 'INVALID_FIXTURE_DATE')
        if (key === 'code' || key === 'employee_no') requireCondition(value.startsWith('DEV-') ||
          (table==='public.request_types' && ['LEAVE','ATT_CORR','DEV_SERVICE'].includes(value)) ||
          (table==='public.companies' && value==='ALI' && row.name.startsWith('DEV ')), 'SYNTHETIC_CODES_REQUIRED')
      }
    }
  }
  requireCondition(fixture.logins.length === 3, 'INVALID_LOGINS')
  const byId = (table, id) => fixture.tables[table].find(row => (row.id ?? row.user_id) === id)
  const references = {
    'public.departments': { company_id: 'public.companies' },
    'public.divisions': { department_id: 'public.departments' },
    'public.positions': { division_id: 'public.divisions' },
    'public.employees': { company_id: 'public.companies', position_id: 'public.positions', work_location_id: 'public.work_locations', employment_type_id: 'public.employment_types' },
    'public.employee_addresses': { employee_id: 'public.employees' },
    'public.app_users': { user_id: 'auth.users' },
    'public.user_roles': { user_id: 'public.app_users' },
    'public.attendance_geofences': { work_location_id: 'public.work_locations' },
    'public.work_calendars': { work_location_id: 'public.work_locations' },
    'public.weekly_shift_pattern_days': { pattern_id: 'public.weekly_shift_patterns',shift_id:'public.shifts' },
    'public.employee_pattern_assignments': { employee_id:'public.employees',pattern_id:'public.weekly_shift_patterns',calendar_id:'public.work_calendars' }
  }
  for (const [table, mapping] of Object.entries(references)) {
    for (const row of fixture.tables[table]) {
      for (const [key, target] of Object.entries(mapping)) requireCondition((table==='public.weekly_shift_pattern_days' && key==='shift_id' && row.is_off && row[key]===null) || Boolean(byId(target, row[key])), 'BROKEN_FIXTURE_LINK')
    }
  }
  for (const [index, login] of fixture.logins.entries()) {
    requireCondition(isDeepStrictEqual(Object.keys(login).sort(), ['user_id', 'username']), 'INVALID_LOGINS')
    requireCondition(login.username === usernames[index], 'INVALID_LOGINS')
    const auth = byId('auth.users', login.user_id)
    const account = byId('public.app_users', login.user_id)
    requireCondition(auth && account && auth.email === normalizeLoginIdentifier(login.username) && account.email === auth.email, 'BROKEN_ACCOUNT_LINK')
    requireCondition(account.status === (index === 2 ? 'disabled' : 'active') && !account.must_change_password && !account.mfa_required, 'INVALID_ACCOUNT_STATE')
    requireCondition(!auth.is_anonymous && auth.deleted_at === null && auth.banned_until === null, 'INVALID_AUTH_STATE')
    requireCondition(index === 2 ? account.employee_id === null : Boolean(byId('public.employees', account.employee_id)), 'BROKEN_EMPLOYEE_LINK')
    const roles = fixture.tables['public.user_roles'].filter(row => row.user_id === login.user_id)
    requireCondition(index === 2 ? roles.length === 0 : roles.length === 1, 'INVALID_ROLE')
    if (index < 2) {
      const role = roles[0]
      requireCondition(role.role === (index === 0 ? 'employee' : 'function_admin') && role.function_code === (index === 0 ? null : 'HCGA'), 'INVALID_ROLE')
      requireCondition(role.company_id === (index === 0 ? null : fixture.tables['public.companies'][0].id) && role.valid_until === null && role.granted_by === null && Date.parse(role.valid_from) <= Date.now(), 'INVALID_ROLE_SCOPE')
    }
  }
  requireCondition(new Set(fixture.tables['public.app_users'].map(row => row.employee_id).filter(Boolean)).size === 2, 'BROKEN_EMPLOYEE_LINK')
  for (const row of fixture.tables['public.employees']) {
    requireCondition(row.status === 'active' && row.employment_relationship === 'pkwtt' && row.lifecycle_status === 'permanent' && row.full_name.startsWith('DEV ') && row.work_email.endsWith('@example.test'), 'INVALID_EMPLOYEE_STATE')
  }
  requireCondition(fixture.tables['public.positions'][0].grade_id === null, 'NO_GRADE_SEED')
  requireCondition(fixture.tables['public.companies'][0].code.startsWith('DEV-') && fixture.tables['public.companies'].filter(row => row.code === 'ALI' && row.is_active && row.name.startsWith('DEV ')).length === 1, 'INVALID_PHASE2_FIXTURE')
  requireCondition(fixture.tables['public.training_categories'].every(row => row.name.startsWith('DEV ') && row.is_active), 'INVALID_PHASE2_FIXTURE')
  const geofence = fixture.tables['public.attendance_geofences'][0]
  requireCondition(geofence.name.startsWith('DEV ') && geofence.latitude === '0.0000000' && geofence.longitude === '0.0000000' && geofence.radius_m === 100 && geofence.is_active === true, 'FICTIONAL_GEOFENCE_REQUIRED')
  const employeeIds = fixture.tables['public.employees'].map(row=>row.id)
  requireCondition(isDeepStrictEqual(fixture.operations,{ employees: employeeIds.map((id,index)=>({ id,manager_id:index===0?employeeIds[1]:null,join_date:'2024-01-01' })) }), 'INVALID_OPERATIONS_RELATIONSHIP')
  requireCondition(fixture.tables['public.request_types'].every(row=>row.name.startsWith('DEV ') && row.is_active && !row.requires_attachment), 'FICTIONAL_REQUEST_TYPES_REQUIRED')
  requireCondition(fixture.tables['public.weekly_shift_pattern_days'].every(row=>row.is_off===(row.weekday>5) && row.weekday>=1 && row.weekday<=7), 'INVALID_WORK_WEEK')
  for (const row of fixture.tables['public.employee_addresses']) {
    requireCondition(row.address_type === 'domicile' && row.same_as_ktp === false && row.street_address.startsWith('DEV ') && ['province_code', 'city_code', 'district_code', 'village_code', 'postal_code'].every(key => row[key] === null), 'INVALID_ADDRESS')
  }
}
export function generatePasswords(environment = {}) {
  return Object.fromEntries(usernames.map((username, index) => {
    const password = environment[environmentKeys[index]] ?? ('aA1!' + randomBytes(24).toString('base64url'))
    requireCondition(changeRequiredPasswordSchema.safeParse({ new_password: password }).success, 'INVALID_LOCAL_PASSWORD')
    return [username, password]
  }))
}
const quoteIdentifier = value => '"' + value.replaceAll('"', '""') + '"'
const quoteTable = table => table.split('.').map(quoteIdentifier).join('.')
function canonical(value) {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  return value
}
function sameRows(actual, expected) {
  const normalize = rows => rows.map(row => JSON.stringify(canonical(row))).sort()
  return isDeepStrictEqual(normalize(actual), normalize(expected))
}
async function assertIdentity(client) {
  const { rows } = await client.query('SELECT current_database() AS database, current_user AS username, host(inet_server_addr()) AS address')
  const identity = rows[0]
  requireCondition(identity?.database === 'armada_ass_dev' && identity.username === 'postgres' && ['127.0.0.1', '::1'].includes(identity.address), 'UNEXPECTED_SERVER_IDENTITY')
}
async function inspectState(client, fixture) {
  const catalog = await client.query("SELECT n.nspname || '.' || c.relname AS table_name, c.relrowsecurity AS rls FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','auth') AND c.relkind IN ('r','p') ORDER BY 1")
  const present = new Map(catalog.rows.map(row => [row.table_name, row.rls]))
  requireCondition([...Object.keys(columns), 'auth.refresh_sessions'].every(table => present.has(table)) && requiredRls.every(table => present.get(table) === true), 'BOOTSTRAP_REQUIRED')
  const runtime = await client.query("SELECT (NOT r.rolsuper AND NOT r.rolcreatedb AND NOT r.rolcreaterole AND NOT r.rolreplication AND NOT r.rolbypassrls AND r.rolinherit AND r.rolcanlogin AND pg_has_role('armada_app_dev','authenticated','MEMBER') AND has_schema_privilege('armada_app_dev','auth','USAGE') AND has_function_privilege('armada_app_dev','public.complete_required_password_change()','EXECUTE')) AS runtime_safe FROM pg_roles r WHERE r.rolname='armada_app_dev'")
  requireCondition(runtime.rows[0]?.runtime_safe === true, 'UNSAFE_RUNTIME_ROLE')
  const knownUsers = fixture.logins.map(login => login.user_id)
  const knownEmployees = fixture.tables['public.employees'].map(row => row.id)
  const phase2Ids = phase2RowIds(fixture)
  let phase2Present = true
  let phase2Absent = true
  let empty = true
  let matches = true
  let baseMatches = true
  let geofenceEmpty = false
  let operationsEmpty = true
  let operationsMatch = true
  let geofenceMatches = false
  for (const { table_name: table } of catalog.rows) {
    if (Object.hasOwn(columns, table)) {
      const result = await client.query('SELECT ' + columns[table].map(key=>['effective_from','effective_until','version_effective_from'].includes(key)?quoteIdentifier(key)+'::text AS '+quoteIdentifier(key):quoteIdentifier(key)).join(',') + ' FROM ' + quoteTable(table))
      // Employees recruited through the DEV recruitment flow are verified below.
      const rows = table === 'public.employees' ? result.rows.filter(row => knownEmployees.includes(row.id)) : result.rows
      const isPhase2 = row => phase2Ids.has(row.id)
      const actual = rows.filter(row => !isPhase2(row))
      const expected = fixture.tables[table].filter(row => !isPhase2(row))
      phase2Present &&= sameRows(rows.filter(isPhase2), fixture.tables[table].filter(isPhase2))
      phase2Absent &&= !rows.some(isPhase2)
      empty &&= rows.length === 0
      matches &&= sameRows(actual, expected)
      if (table === 'public.attendance_geofences') { geofenceEmpty = actual.length === 0; geofenceMatches=sameRows(actual,expected) }
      else if (operationsTables.includes(table)) { operationsEmpty &&= actual.length===0; operationsMatch &&= sameRows(actual,expected) }
      else baseMatches &&= sameRows(actual, expected)
    } else if (table === 'auth.refresh_sessions') {
      const result = await client.query('SELECT EXISTS (SELECT 1 FROM auth.refresh_sessions WHERE NOT (user_id = ANY($1::uuid[]))) AS occupied', [knownUsers])
      requireCondition(!result.rows[0].occupied, 'NON_SYNTHETIC_DATA')
    } else if (table === 'public.authorization_audit_log') {
      const result = await client.query('SELECT EXISTS (SELECT 1 FROM public.authorization_audit_log WHERE target_user_id IS NULL OR NOT (target_user_id = ANY($1::uuid[])) OR (actor_user_id IS NOT NULL AND NOT (actor_user_id = ANY($1::uuid[])))) AS occupied', [knownUsers])
      requireCondition(!result.rows[0].occupied, 'NON_SYNTHETIC_DATA')
    } else if (table === 'public.attendance_daily' || table === 'public.attendance_raw_logs') {
      const result = await client.query('SELECT EXISTS (SELECT 1 FROM ' + quoteTable(table) + ' WHERE employee_id IS NULL OR NOT (employee_id = ANY($1::uuid[]))) AS occupied', [knownEmployees])
      requireCondition(!result.rows[0].occupied, 'NON_SYNTHETIC_DATA')
    } else if (['public.employee_leave_balances','public.leave_ledger','public.service_requests'].includes(table)) {
      const field=table==='public.service_requests'?'requester_id':'employee_id'
      const result=await client.query('SELECT EXISTS (SELECT 1 FROM '+quoteTable(table)+' WHERE '+field+' IS NULL OR NOT ('+field+' = ANY($1::uuid[]))) AS occupied',[knownEmployees])
      requireCondition(!result.rows[0].occupied,'NON_SYNTHETIC_DATA')
    } else if (table==='public.user_notifications') {
      const result=await client.query('SELECT EXISTS (SELECT 1 FROM public.user_notifications WHERE NOT (user_id = ANY($1::uuid[]))) AS occupied',[knownUsers])
      requireCondition(!result.rows[0].occupied,'NON_SYNTHETIC_DATA')
    } else if (['public.approval_steps','public.request_events','public.attendance_corrections'].includes(table)) {
      const field=table==='public.attendance_corrections'?'service_request_id':'request_id'
      const result=await client.query('SELECT EXISTS (SELECT 1 FROM '+quoteTable(table)+' x LEFT JOIN public.service_requests r ON r.id=x.'+field+' WHERE r.id IS NULL OR NOT (r.requester_id = ANY($1::uuid[]))) AS occupied',[knownEmployees])
      requireCondition(!result.rows[0].occupied,'NON_SYNTHETIC_DATA')
    } else if (Object.hasOwn(phase2Ownership, table)) {
      const result = await client.query('SELECT EXISTS (SELECT 1 FROM ' + quoteTable(table) + ' x WHERE NOT (' + phase2Ownership[table] + ')) AS occupied', phase2Ownership[table].includes('$1') ? [knownEmployees] : [])
      requireCondition(!result.rows[0].occupied, 'NON_SYNTHETIC_DATA')
    } else {
      const result = await client.query('SELECT EXISTS (SELECT 1 FROM ' + quoteTable(table) + ') AS occupied')
      requireCondition(!result.rows[0].occupied, 'NON_SYNTHETIC_DATA')
    }
  }
  const sensitive = await client.query('SELECT EXISTS (SELECT 1 FROM public.employees WHERE id_number IS NOT NULL OR npwp_number IS NOT NULL OR bpjs_health IS NOT NULL OR bpjs_employment IS NOT NULL OR bank_name IS NOT NULL OR bank_account_no IS NOT NULL OR bank_account_name IS NOT NULL OR ptkp_code IS NOT NULL) AS unsafe_employee_data')
  requireCondition(!sensitive.rows[0].unsafe_employee_data, 'NON_SYNTHETIC_DATA')
  const recruited = await client.query("SELECT EXISTS (SELECT 1 FROM public.employees e WHERE NOT (e.id = ANY($1::uuid[])) AND NOT (e.employee_no LIKE 'DEV-%' AND e.full_name LIKE 'DEV %' AND e.source_ref = 'Rekrutmen ASS' AND e.recruitment_candidate_id IN (" + devCandidates + "))) AS recruited_outside_fixture", [knownEmployees])
  requireCondition(!recruited.rows[0].recruited_outside_fixture, 'NON_SYNTHETIC_DATA')
  const opsRows=(await client.query('SELECT id,manager_id,join_date::text AS join_date FROM public.employees ORDER BY id')).rows.filter(row => knownEmployees.includes(row.id))
  const opsMatch=sameRows(opsRows,fixture.operations.employees)
  const legacyOps=sameRows(opsRows,fixture.operations.employees.map(row=>({ id:row.id,manager_id:null,join_date:null })))
  const allMatch=matches && opsMatch
  const upgrade=baseMatches && geofenceMatches && operationsEmpty && legacyOps
  const attendanceUpgrade=baseMatches && geofenceEmpty && opsMatch && operationsMatch
  requireCondition(empty || (allMatch && (phase2Present || phase2Absent)) || ((upgrade || attendanceUpgrade) && phase2Absent), 'EXISTING_DATA_OR_FIXTURE_DRIFT')
  if (empty) return 'empty'
  if (allMatch) return phase2Present ? 'seeded' : 'phase2-upgrade'
  return upgrade ? 'operations-upgrade' : 'attendance-upgrade'
}

// Callers supply a credential writer which must create its file exclusively.
// No production module imports, database resets, schema edits, or password updates.
export async function seedDevelopmentDatabase({ client, config, fixture, passwords, writeCredentials, hashPassword = password => bcrypt.hash(password, PASSWORD_COST) }) {
  validateTarget(config)
  validateFixture(fixture)
  await assertIdentity(client)
  let committed = false
  let commitAttempted = false
  let removeCredentials
  await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE')
  try {
    await client.query('SELECT pg_advisory_xact_lock($1)', [731904621])
    await assertIdentity(client)
    const state = await inspectState(client, fixture)
    if (state === 'seeded') {
      await client.query('COMMIT')
      committed = true
      return { status: 'already-seeded' }
    }
    if (state === 'attendance-upgrade' || state==='operations-upgrade' || state==='phase2-upgrade') {
      await assertIdentity(client)
      const phase2Ids = phase2RowIds(fixture)
      async function insertRows(table, rows) {
        const keys=columns[table]
        for (const row of rows) await client.query('INSERT INTO ' + quoteTable(table) + ' (' + keys.map(quoteIdentifier).join(',') + ') VALUES (' + keys.map((_, index) => '$' + (index + 1)).join(',') + ')', keys.map(key => row[key]))
      }
      const targets=state==='attendance-upgrade'?['public.attendance_geofences']:state==='operations-upgrade'?operationsTables:[]
      for (const table of targets) await insertRows(table, fixture.tables[table])
      if (state==='operations-upgrade') for (const row of fixture.operations.employees) await client.query('UPDATE public.employees SET manager_id=$2,join_date=$3::date WHERE id=$1',[row.id,row.manager_id,row.join_date])
      // Every upgrade path ends with the v4 Phase 2 reference rows.
      for (const table of Object.keys(columns)) await insertRows(table, fixture.tables[table].filter(row => phase2Ids.has(row.id)))
      requireCondition(await inspectState(client, fixture) === 'seeded', 'POST_SEED_VERIFICATION_FAILED')
      commitAttempted = true
      await client.query('COMMIT')
      committed = true
      return { status: state==='attendance-upgrade'?'attendance-upgraded':state==='operations-upgrade'?'operations-upgraded':'phase2-upgraded' }
    }
    requireCondition(typeof writeCredentials === 'function', 'CREDENTIAL_WRITER_REQUIRED')
    for (const username of usernames) {
      requireCondition(changeRequiredPasswordSchema.safeParse({ new_password: passwords?.[username] }).success, 'INVALID_LOCAL_PASSWORD')
    }
    const hashes = new Map()
    for (const login of fixture.logins) hashes.set(login.user_id, await hashPassword(passwords[login.username]))
    // Identity is checked again immediately before the single insertion batch.
    await assertIdentity(client)
    for (const [table, keys] of Object.entries(columns)) {
      for (const row of fixture.tables[table]) {
        const insertKeys = table === 'auth.users' ? [...keys, 'encrypted_password'] : keys
        const values = keys.map(key => row[key])
        if (table === 'auth.users') values.push(hashes.get(row.id))
        await client.query('INSERT INTO ' + quoteTable(table) + ' (' + insertKeys.map(quoteIdentifier).join(',') + ') VALUES (' + insertKeys.map((_, index) => '$' + (index + 1)).join(',') + ')', values)
      }
    }
    for (const row of fixture.operations.employees) await client.query('UPDATE public.employees SET manager_id=$2,join_date=$3::date WHERE id=$1',[row.id,row.manager_id,row.join_date])
    requireCondition(await inspectState(client, fixture) === 'seeded', 'POST_SEED_VERIFICATION_FAILED')
    removeCredentials = await writeCredentials(passwords, fixture.logins)
    commitAttempted = true
    await client.query('COMMIT')
    committed = true
    return { status: 'seeded' }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    // Keep credentials if COMMIT outcome is ambiguous; never lose a possible
    // committed account's only generated password. A rerun verifies the DB.
    if (!committed && !commitAttempted && removeCredentials) await removeCredentials()
    throw error instanceof SeedError ? error : new SeedError(commitAttempted ? 'COMMIT_OUTCOME_REQUIRES_VERIFICATION' : 'SEED_ROLLED_BACK')
  }
}

export function assertIgnoredCredentialPath(path = credentialsPath) {
  requireCondition(path === credentialsPath, 'PRIVATE_CREDENTIAL_PATH_REQUIRED')
  try {
    execFileSync('git', ['check-ignore', '--quiet', '--', path], { cwd: backendRoot, stdio: 'ignore' })
  } catch { throw new SeedError('CREDENTIAL_FILE_MUST_BE_GITIGNORED') }
}
export async function writeLocalCredentials(passwords, logins) {
  assertIgnoredCredentialPath()
  await mkdir(dirname(credentialsPath), { recursive: true })
  const content = 'LOCAL DEV ONLY - localhost:5432/armada_ass_dev\n\n' + logins.map(login => login.username + '\n' + passwords[login.username]).join('\n\n') + '\n'
  let created = false
  try {
    await writeFile(credentialsPath, content, { flag: 'wx', mode: 0o600 })
    created = true
    if (process.platform === 'win32') {
      const identity = execFileSync('whoami', [], { encoding: 'utf8' }).trim()
      execFileSync('icacls', [credentialsPath, '/inheritance:r', '/grant:r', identity + ':F'], { stdio: 'ignore' })
    }
  } catch {
    if (created) await unlink(credentialsPath)
    throw new SeedError('LOCAL_CREDENTIAL_FILE_FAILED')
  }
  return () => unlink(credentialsPath)
}

async function main() {
  requireCondition(process.argv.length === 2, 'NO_COMMAND_LINE_CREDENTIALS')
  dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
  requireCondition(!process.env.DATABASE_URL, 'DATABASE_URL_NOT_SUPPORTED')
  const config = { nodeEnv: process.env.NODE_ENV, host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: 'postgres' }
  validateTarget(config)
  assertIgnoredCredentialPath()
  const fixture = JSON.parse(await readFile(fixturePath, 'utf8'))
  validateFixture(fixture)
  const password = process.env.DEV_SEED_ADMIN_PASSWORD ?? (await readFile(join(backendRoot, 'database/private/admin-password.txt'), 'utf8')).trim()
  const client = new pg.Client({ host: config.host, port: Number(config.port), database: config.database, user: config.user, password, connectionTimeoutMillis: 5000 })
  try {
    await client.connect()
    const result = await seedDevelopmentDatabase({ client, config, fixture, passwords: generatePasswords(process.env), writeCredentials: writeLocalCredentials })
    console.log('DEV seed: ' + result.status + '. Target: localhost:5432/armada_ass_dev.')
    console.log('Usernames: ' + usernames.join(', ') + '. Local credential file: ' + credentialsPath)
  } finally { await client.end() }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('DEV seed stopped: ' + (error instanceof SeedError ? error.code : 'LOCAL_SETUP_ERROR') + '. No secrets are logged.')
    process.exitCode = 1
  })
}
