export { withUserContext } from '../../database/transaction.js'
const queries = {
 lock: 'SELECT pg_advisory_xact_lock(hashtextextended($1,0)) AS result',
 types: 'SELECT public.ops_request_types() AS result',
 list: 'SELECT public.ops_requests($1,$2,$3) AS result',
 schedule: 'SELECT public.ops_attendance_schedule($1::date) AS result',
 summary: 'SELECT public.get_my_leave_summary($1) AS result',
 canReview: 'SELECT public.ops_can_review_leave() AS result',
 preview: 'SELECT public.preview_my_leave_range($1::date,$2::date) AS result',
 leave: 'SELECT public.create_leave_request_v2($1,$2::date,$3::date,$4,NULL) AS result',
 correction: 'SELECT public.ops_submit_correction($1::date,$2::time,$3::time,$4::public.attendance_day_status,$5) AS result',
 request: 'SELECT public.ops_create_request($1,$2,$3) AS result',
 decision: 'SELECT public.ops_decide_request($1::uuid,$2,$3,$4,$5) AS result',
 cancel: 'SELECT public.ops_cancel_leave($1::uuid,$2) AS result'
}
export async function call(client, operation, values = []) {
 if (!Object.hasOwn(queries, operation)) throw new Error('Unsupported operation')
 const { rows } = await client.query(queries[operation], values)
 return rows[0].result
}
