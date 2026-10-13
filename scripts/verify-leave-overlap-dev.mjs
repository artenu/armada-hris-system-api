// Opt-in integration check. Run only against the local armada_ass_dev as
// postgres with PGPASSWORD supplied outside Git. Leaves no synthetic rows.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

assert.equal(process.env.DB_NAME, 'armada_ass_dev')
assert.ok(process.env.PGPASSWORD, 'PGPASSWORD is required')
const config = { host: '127.0.0.1', port: Number(process.env.DB_PORT || 5432),
  database: 'armada_ass_dev', user: 'postgres', password: process.env.PGPASSWORD,
  connectionTimeoutMillis: 5000 }
const first = new pg.Client(config)
const second = new pg.Client(config)
await Promise.all([first.connect(), second.connect()])
let committedId = null

async function insertLeave(client, employee, type, start, end, status = 'submitted') {
  const { rows } = await client.query(`
    INSERT INTO public.service_requests
      (request_no,request_type_id,requester_id,title,details,payload,status)
    VALUES ($1,$2,$3,'DEV overlap verification','DEV only',
      jsonb_build_object('leave_type','annual','start_date',$4::date,'end_date',$5::date,'days',1),
      $6::public.request_status) RETURNING id`,
    [`DEV-OVERLAP-${randomUUID()}`, type, employee, start, end, status])
  return rows[0].id
}

async function expectOverlap(promise) {
  await assert.rejects(promise, error => error.code === 'P0001' &&
    error.message === 'LEAVE_INTERVAL_OVERLAP')
}

try {
  const { rows: [identity] } = await first.query(
    'SELECT current_database() db,current_user role,host(inet_server_addr()) host')
  assert.deepEqual(identity, { db: 'armada_ass_dev', role: 'postgres', host: '127.0.0.1' })
  const { rows: [fixture] } = await first.query(`
    SELECT e.id employee_id,t.id type_id,
      (SELECT ur.user_id FROM public.user_roles ur JOIN public.app_users au ON au.user_id=ur.user_id
       WHERE ur.role='super_admin' AND au.status='active' LIMIT 1) admin_id
    FROM public.employees e CROSS JOIN public.request_types t
    WHERE t.code='LEAVE' AND NOT EXISTS
      (SELECT 1 FROM public.employee_leave_balances b WHERE b.employee_id=e.id AND b.leave_year=2098)
    ORDER BY e.id LIMIT 1`)
  assert.ok(fixture?.employee_id && fixture.type_id && fixture.admin_id)
  const { employee_id: employee, type_id: type, admin_id: admin } = fixture

  // Inclusive boundaries: touching dates conflict; the next day is valid.
  await first.query('BEGIN')
  await insertLeave(first, employee, type, '2098-01-10', '2098-01-12')
  await first.query('SAVEPOINT overlap')
  await expectOverlap(insertLeave(first, employee, type, '2098-01-12', '2098-01-13'))
  await first.query('ROLLBACK TO SAVEPOINT overlap')
  await insertLeave(first, employee, type, '2098-01-13', '2098-01-14')
  await first.query('ROLLBACK')

  // Rejection and cancellation remove the interval from active conflicts.
  await first.query('BEGIN')
  const rejected = await insertLeave(first, employee, type, '2098-01-20', '2098-01-22')
  await first.query("UPDATE public.service_requests SET status='rejected' WHERE id=$1", [rejected])
  const cancelled = await insertLeave(first, employee, type, '2098-01-21', '2098-01-23')
  await first.query("UPDATE public.service_requests SET status='cancelled' WHERE id=$1", [cancelled])
  await insertLeave(first, employee, type, '2098-01-22', '2098-01-24')
  await first.query('ROLLBACK')

  // The real approval function must debit exactly once. Duplicate approval
  // fails and the balance remains unchanged; all changes are rolled back.
  await first.query('BEGIN')
  await first.query(`INSERT INTO public.employee_leave_balances
    (employee_id,leave_year,opening_balance,reserved) VALUES ($1,2098,20,1)`, [employee])
  const approved = await insertLeave(first, employee, type, '2098-03-10', '2098-03-10')
  await first.query(`INSERT INTO public.approval_steps
    (request_id,step_no,approver_role,approver_employee_id)
    VALUES ($1,1,'DIRECT_MANAGER',$2)`, [approved, employee])
  await first.query("SELECT set_config('app.user_id',$1,true)", [admin])
  await first.query("SELECT public.decide_service_request($1,'approved','DEV verification')", [approved])
  const balance = () => first.query(`SELECT used,reserved FROM public.employee_leave_balances
    WHERE employee_id=$1 AND leave_year=2098`, [employee])
  assert.deepEqual((await balance()).rows[0], { used: '1.00', reserved: '0.00' })
  await first.query('SAVEPOINT duplicate')
  await assert.rejects(first.query("SELECT public.decide_service_request($1,'approved','duplicate')", [approved]))
  await first.query('ROLLBACK TO SAVEPOINT duplicate')
  assert.deepEqual((await balance()).rows[0], { used: '1.00', reserved: '0.00' })
  await first.query('ROLLBACK')

  // Simultaneous conflicting approvals: the second transaction waits for
  // the employee lock, then sees the committed winner and rolls back.
  await first.query('BEGIN')
  await second.query('BEGIN')
  committedId = await insertLeave(first, employee, type, '2098-04-10', '2098-04-12', 'approved')
  let settled = false
  const competing = insertLeave(second, employee, type, '2098-04-11', '2098-04-13', 'approved')
    .finally(() => { settled = true })
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(settled, false, 'competing approval must wait for employee lock')
  await first.query('COMMIT')
  await expectOverlap(competing)
  await second.query('ROLLBACK')
  const { rows: [count] } = await first.query(`SELECT count(*)::int n FROM public.service_requests
    WHERE id=$1 AND status='approved'`, [committedId])
  assert.equal(count.n, 1)
  console.log('Leave overlap DEV verification passed: boundary, cancellation, rejection, approval balance, concurrency')
} finally {
  await Promise.allSettled([first.query('ROLLBACK'), second.query('ROLLBACK')])
  if (committedId) await first.query('DELETE FROM public.service_requests WHERE id=$1', [committedId])
  await Promise.allSettled([first.end(), second.end()])
}
