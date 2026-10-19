// M2 tooling self-test on synthetic data only. Clones baseline A as a fake "fresh
// source" and the production-format Oct 2 import as a fake "Production", applies
// known mutations covering every merge class, then asserts the exact comparison
// classes and merge plan and runs the merge simulation both with user triggers
// disabled (expected PASS) and enabled (expected FAIL: business-trigger side effects).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isolatedCluster, parseArgs, workRoot } from './m2-lib.mjs'

const args = parseArgs(process.argv.slice(2), ['--work-root', '--port', '--cluster-id', '--baseline', '--production', '--suffix'])
const root = await workRoot(args.value('--work-root'))
const cluster = await isolatedCluster(root, { port: args.value('--port'), clusterId: args.value('--cluster-id') })
const common = ['--work-root', root, '--port', String(cluster.port), '--cluster-id', cluster.clusterId]
const suffix = args.value('--suffix') ?? '' // lets the self-test rerun without reusing earlier test databases
if (!/^[a-z0-9_]*$/.test(suffix)) throw new Error('--suffix [a-z0-9_]')
const B = `m2_synth_b${suffix}`, C = `m2_synth_c${suffix}`, label = `synth${suffix}`
await cluster.createDatabase(B, args.value('--baseline'))
await cluster.createDatabase(C, args.value('--production'))
const b = await cluster.connect(B), c = await cluster.connect(C)

const id = n => `a2000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const pid = n => `c2000000-0000-4000-8000-${String(n).padStart(12, '0')}`
// Copies an existing row with overrides through each database's own row type.
async function cloneRow(client, table, where, overrides, exclude = []) {
  const { rows } = await client.query(`SELECT string_agg(quote_ident(attname), ',' ORDER BY attnum) AS cols
    FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''
      AND attname <> ALL($2)`, [table, exclude])
  const cols = rows[0].cols
  return client.query(`INSERT INTO ${table} (${cols}) SELECT ${cols} FROM jsonb_populate_record(NULL::${table},
    (SELECT to_jsonb(x) || $1::jsonb FROM ${table} x WHERE ${where} LIMIT 1)) RETURNING *`, [JSON.stringify(overrides)])
}
const pick = async (sql) => (await b.query(sql)).rows.map(row => Object.values(row)[0])
const [x1, x2, x3, x4] = await pick('SELECT id::text FROM public.employees ORDER BY id LIMIT 4')
const [shortcut] = await pick('SELECT user_id::text FROM public.app_user_shortcuts ORDER BY user_id LIMIT 1')
const [read] = await pick(`SELECT announcement_id::text||','||employee_id::text FROM public.announcement_reads ORDER BY 1 LIMIT 1`)
const [user] = await pick('SELECT id::text FROM auth.users ORDER BY id LIMIT 1')
const [payroll] = await pick('SELECT id::text FROM public.payroll_employee_results ORDER BY id LIMIT 1')
const [attendance] = await pick('SELECT id::text FROM public.attendance_daily ORDER BY id LIMIT 1')

// ---- Source (Supabase) changes after the baseline, with normal triggers.
await cloneRow(b, 'public.employees', `id = '${x1}'`, { id: id(1), employee_no: 'M2-S1', work_email: 'm2-s1@example.invalid',
  manager_id: null, recruitment_candidate_id: null, full_name: 'M2 Source One' })
await cloneRow(b, 'public.employees', `id = '${x1}'`, { id: id(3), employee_no: 'M2-S3', work_email: 'm2-s3@example.invalid',
  manager_id: null, recruitment_candidate_id: null })
await cloneRow(b, 'public.employees', `id = '${x1}'`, { id: id(2), employee_no: 'M2-S2', work_email: 'm2-s2@example.invalid',
  manager_id: id(3), recruitment_candidate_id: null })
await cloneRow(b, 'public.employees', `id = '${x1}'`, { id: id(4), employee_no: 'M2-DUP', work_email: 'm2-dup-s@example.invalid',
  manager_id: null, recruitment_candidate_id: null })
await cloneRow(b, 'public.attendance_daily', `id = '${attendance}'`, { id: id(10), employee_id: id(1), attendance_date: '2026-10-10' })
await cloneRow(b, 'public.attendance_daily', `id = '${attendance}'`, { id: id(11), employee_id: id(4), attendance_date: '2026-10-10' })
await b.query(`UPDATE public.employees SET mobile_phone = '+62-0000-0001' WHERE id = '${x1}'`)
await b.query(`UPDATE public.employees SET full_name = 'M2 Source Name' WHERE id = '${x2}'`)
await b.query(`UPDATE public.app_user_shortcuts SET updated_at = updated_at + interval '1 second' WHERE user_id = '${shortcut}'`)
await b.query(`DELETE FROM public.announcement_reads WHERE announcement_id::text||','||employee_id::text = '${read}'`)
await b.query(`UPDATE public.payroll_employee_results SET calculation_note = 'M2 source note' WHERE id = '${payroll}'`)
await b.query(`UPDATE auth.users SET encrypted_password = '$2a$10$' || repeat('A', 53) WHERE id = '${user}'`)
const [leaveRow] = (await cloneRow(b, 'public.leave_ledger', 'true', { note: 'M2 source ledger', request_id: null }, ['id'])).rows
const [eventRow] = (await cloneRow(b, 'public.request_events', 'true', { note: 'M2 source event' }, ['id'])).rows
const [windowEvent] = (await cloneRow(b, 'public.request_events', 'true',
  { note: 'M2 in-window event', created_at: '2026-10-02T09:50:00Z' }, ['id'])).rows
await cloneRow(b, 'auth.users', `id = '${user}'`, { id: id(20), email: 'm2-new-user@example.invalid', phone: null,
  confirmation_token: '', recovery_token: '', email_change_token_new: '', email_change_token_current: '',
  reauthentication_token: '', phone_change_token: '' })
await cloneRow(b, 'public.app_users', `user_id = '${user}'`, { user_id: id(20), email: 'm2-new-user@example.invalid',
  employee_id: id(1) })
// Identical edit on both sides (fixture bypasses touch triggers to make the rows equal).
for (const client of [b, c]) {
  await client.query('BEGIN')
  await client.query('SET LOCAL session_replication_role = replica')
  await client.query(`UPDATE public.employees SET address = 'M2 Same Address', updated_at = '2026-10-10T00:00:00Z' WHERE id = '${x3}'`)
  await client.query('COMMIT')
}
// Evaluator ended and replaced in the source: the update frees the unique "current step" slot
// that the replacement takes, so both must be applied together and in that order.
const [evaluator] = await pick('SELECT id::text FROM public.kpi_evaluator_matrix WHERE effective_until IS NULL ORDER BY id LIMIT 1')
await b.query(`UPDATE public.kpi_evaluator_matrix SET effective_until = '2026-10-09' WHERE id = '${evaluator}'`)
await cloneRow(b, 'public.kpi_evaluator_matrix', `id = '${evaluator}'`, { id: id(30), effective_from: '2026-10-10',
  effective_until: null, note: 'M2 replacement evaluator' })
// A column both sides gained after the baseline: only the source writes a value into it.
const [interviewRow] = await pick('SELECT id::text FROM public.hcga_recruitment_interviews ORDER BY id LIMIT 1')
for (const client of [b, c]) await client.query('ALTER TABLE public.hcga_recruitment_interviews ADD COLUMN m2_new_note text')
await b.query(`UPDATE public.hcga_recruitment_interviews SET m2_new_note = 'M2 source-only value' WHERE id = '${interviewRow}'`)

// ---- Production (ASS standalone) changes after go-live, with normal triggers.
await cloneRow(c, 'public.employees', `id = '${x1}'`, { id: pid(1), employee_no: 'M2-P1', work_email: 'm2-p1@example.invalid',
  manager_id: null, recruitment_candidate_id: null })
await cloneRow(c, 'public.employees', `id = '${x1}'`, { id: pid(2), employee_no: 'M2-DUP', work_email: 'm2-dup-p@example.invalid',
  manager_id: null, recruitment_candidate_id: null })
await c.query(`UPDATE public.employees SET full_name = 'M2 Production Name' WHERE id = '${x2}'`)
await c.query(`UPDATE public.employees SET bank_name = 'M2 Production Bank' WHERE id = '${x4}'`)
await c.query(`DELETE FROM public.app_user_shortcuts WHERE user_id = '${shortcut}'`)
const [prodLeave] = (await cloneRow(c, 'public.leave_ledger', 'true', { note: 'M2 production ledger', request_id: null }, ['id'])).rows
const [prodEvent] = (await cloneRow(c, 'public.request_events', 'true', { note: 'M2 production event' }, ['id'])).rows
assert.equal(String(prodLeave.id), String(leaveRow.id), 'fixture: identity ids must collide')
assert.equal(String(prodEvent.id), String(eventRow.id), 'fixture: identity ids must collide')
await b.end()
await c.end()

const script = name => fileURLToPath(new URL(name, import.meta.url))
function node(name, extra, expectOk = true) {
  const result = spawnSync(process.execPath, [script(name), ...common, ...extra], { encoding: 'utf8', env: process.env })
  if (expectOk && result.status !== 0) throw new Error(`${name} failed: ${result.stderr || result.stdout}`.slice(0, 2000))
  return result
}
node('m2-compare.mjs', ['--baseline', args.value('--baseline'), '--source', B, '--production', C, '--label', label])
const detail = JSON.parse(await readFile(join(root, 'reports', `compare-${label}-detail.json`), 'utf8'))
const row = (table, k) => detail[table]?.rows.find(item => item.k === `{${k}}`)
const expectClass = (table, k, kind, flag) => {
  const found = row(table, k)
  assert.equal(found?.class, kind, `${table} ${k}`)
  if (flag) assert.ok(found.flags.some(f => f.startsWith(flag)), `${table} ${k} flag ${flag}`)
}
expectClass('public.employees', id(1), 'new_source')
expectClass('public.employees', id(2), 'new_source')
expectClass('public.employees', id(4), 'new_source', 'unique_collision')
expectClass('public.employees', pid(1), 'new_production')
expectClass('public.employees', x1, 'source_modified')
expectClass('public.employees', x2, 'both_modified_conflict')
expectClass('public.employees', x3, 'both_modified_identical')
expectClass('public.employees', x4, 'production_modified')
expectClass('public.app_user_shortcuts', shortcut, 'production_deleted_source_modified')
expectClass('public.announcement_reads', read, 'source_deleted')
expectClass('public.payroll_employee_results', payroll, 'source_modified')
expectClass('auth.users', user, 'source_modified')
expectClass('auth.users', id(20), 'new_source')
expectClass('public.leave_ledger', leaveRow.id, 'new_both_conflict', 'identity_collision')
expectClass('public.request_events', eventRow.id, 'new_both_conflict', 'identity_collision')
expectClass('public.request_events', windowEvent.id, 'new_source', 'uncertain_window')
expectClass('public.kpi_evaluator_matrix', evaluator, 'source_modified')
expectClass('public.kpi_evaluator_matrix', id(30), 'new_source', 'unique_collision')
assert.ok(row('public.kpi_evaluator_matrix', id(30)).collides_with.every(x => x.freed_in_source && x.key === `{${evaluator}}`))
expectClass('public.hcga_recruitment_interviews', interviewRow, 'source_modified', 'new_column_values')
assert.deepEqual(row('public.hcga_recruitment_interviews', interviewRow).changed_ab, ['m2_new_note'])

node('m2-merge-simulate.mjs', ['--compare', label, '--clone', `m2_synth_e${suffix}`, '--label', `${label}-merge`])
const out = join(root, 'simulation', `${label}-merge`)
const report = JSON.parse(await readFile(join(out, 'simulation-report.json'), 'utf8'))
assert.equal(report.result, 'PASS')
assert.deepEqual(report.plan.inserts, { 'public.employees': 3, 'public.attendance_daily': 1, 'public.leave_ledger': 1,
  'public.request_events': 1, 'public.kpi_evaluator_matrix': 1 })
assert.deepEqual(report.plan.updates, { 'public.employees': 1, 'public.kpi_evaluator_matrix': 1, 'public.hcga_recruitment_interviews': 1 })
assert.equal(report.plan.replacement_pairs, 1)
assert.deepEqual(report.conflicts_by_table, { 'public.employees': 2, 'public.app_user_shortcuts': 1 })
const reviewed = JSON.parse(await readFile(join(out, 'review.json'), 'utf8'))
for (const [table, k] of [['auth.users', id(20)], ['public.app_users', id(20)], ['public.payroll_employee_results', payroll],
  ['public.request_events', windowEvent.id], ['public.attendance_daily', id(11)]]) {
  assert.ok(reviewed.some(item => item.table === table && item.k === `{${k}}`), `review ${table} ${k}`)
}
const merge = await readFile(join(out, 'merge.sql'), 'utf8')
assert.ok(merge.indexOf(id(3)) < merge.indexOf(`'${id(2)}'::uuid`), 'manager inserted before report')
assert.ok(merge.indexOf(`update public.kpi_evaluator_matrix {${evaluator}}`) < merge.indexOf(`'${id(30)}'::uuid`),
  'predecessor evaluator ended before its replacement is inserted')
assert.ok(!/\bDELETE\s+FROM\b|\bTRUNCATE\b|\bDROP\s+(TABLE|SCHEMA|DATABASE|INDEX|TRIGGER|FUNCTION|VIEW|CONSTRAINT|COLUMN)\b|DISABLE\s+TRIGGER\s+ALL|session_replication_role/i
  .test(merge), 'merge.sql is non-destructive')

const enabled = node('m2-merge-simulate.mjs', ['--compare', label, '--clone', `m2_synth_t${suffix}`, '--label', `${label}-merge-triggers`,
  '--triggers', 'enabled'], false)
const triggerReport = JSON.parse(await readFile(join(root, 'simulation', `${label}-merge-triggers`, 'simulation-report.json'), 'utf8'))
assert.equal(triggerReport.result, 'FAIL', 'business triggers must be detected as side effects')
console.log(JSON.stringify({ selftest: 'PASS', merge_plan: report.plan, checks: Object.fromEntries(Object.entries(report.checks)
  .map(([name, value]) => [name, value.ok])), triggers_enabled_failures: triggerReport.failures,
  triggers_enabled_samples: triggerReport.checks.planned_rows_equal_source?.samples?.slice(0, 3) ?? enabled.stderr.slice(0, 300) }, null, 1))
