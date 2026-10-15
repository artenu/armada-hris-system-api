// Explicit opt-in real local DEV verification; no production URLs or resets.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import pg from 'pg'
import dotenv from 'dotenv'
import { backendRoot,credentialsPath,fixturePath,validateTarget, verifyTargetConfig,validateFixture,assertIgnoredCredentialPath } from './seed-dev.mjs'
let stage='local guards'
async function main() {
 assert.equal(process.argv.length,2)
 dotenv.config({path:join(backendRoot,'.env'),quiet:true})
 validateTarget(verifyTargetConfig())
 assert.equal(process.env.DB_USER,'armada_app_dev');assert.ok(!process.env.DATABASE_URL);assertIgnoredCredentialPath()
 const f=JSON.parse(await readFile(fixturePath,'utf8'));validateFixture(f)
 const lines=(await readFile(credentialsPath,'utf8')).split(/\r?\n/)
 const password=name=>lines[lines.indexOf(name)+1]
 const tokens=[]
 const api=process.env.DEV_API_BASE_URL??'http://localhost:3001'
 assert.match(api,/^http:\/\/localhost:30\d\d$/)
 async function request(path,token,body) {
  const r=await fetch(api+path,{method:body===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})})
  return {status:r.status,body:r.status===204?null:await r.json()}
 }
 const get=async(path,token)=>{const r=await request(path,token);assert.equal(r.status,200);return r.body}
 const post=async(path,token,body)=>{const r=await request(path,token,body);assert.equal(r.status,200);return r.body}
 stage='synthetic login'
 for(const path of ['/api/me/leave/summary?year=2026','/api/me/requests','/api/me/attendance/corrections'])assert.equal((await request(path)).status,401)
 const employee=(await post('/api/auth/login',null,{identifier:'dev.employee',password:password('dev.employee')})).access_token;tokens.push(employee)
 const hcga=(await post('/api/auth/login',null,{identifier:'dev.hcga',password:password('dev.hcga')})).access_token;tokens.push(hcga)
 assert.equal((await request('/api/auth/login',null,{identifier:'dev.disabled',password:password('dev.disabled')})).status,401)
 try {
  stage='account and V1 regression'
  await get('/health');await get('/api/me/profile',employee);await get('/api/employees',hcga)
  assert.equal((await request('/api/employees',employee)).status,403)
  let today=await get('/api/me/attendance/today',employee)
  const point={latitude:0,longitude:0,accuracy_m:10,device_class:'desktop'}
  if(!today.first_in)await post('/api/me/attendance/check-in',employee,point)
  if(!today.last_out)await post('/api/me/attendance/check-out',employee,point)
  today=await get('/api/me/attendance/today',employee)
  const schedule=await get('/api/me/attendance/schedule?date='+today.date,employee)
  assert.ok(schedule.schedule?.shift_name);assert.equal(schedule.calendar.name,'DEV Work Calendar')
  for(const path of ['/api/attendance/corrections','/api/leave/requests','/api/requests'])assert.equal((await request(path,employee)).status,403)
  assert.equal((await request('/api/me/leave/summary?year=2026&employee_id='+f.tables['public.employees'][1].id,employee)).status,400)
  const historyPath='/api/me/attendance/history?start='+today.date+'&end='+today.date
  assert.equal((await get(historyPath,employee)).items.length,1)

  stage='Attendance correction approval'
  const corrections=(await get('/api/me/attendance/corrections',employee)).items
  const reason='DEV Phase1 approved correction '+today.date
  let correction=corrections.find(r=>r.details===reason)
  if(!correction) {
   const original=await get('/api/me/attendance/today',employee)
   const created=await post('/api/me/attendance/corrections',employee,{date:today.date,first_in:'08:05',last_out:'17:00',status:'present',reason})
   correction=(await get('/api/me/attendance/corrections/'+created.id,employee)).request
   assert.equal(correction.status,'submitted');assert.equal(correction.payload.applied_at,null)
   assert.deepEqual(await get('/api/me/attendance/today',employee),original)
   const duplicate=await request('/api/me/attendance/corrections',employee,{date:today.date,first_in:'08:00',last_out:null,status:'present',reason:'DEV duplicate correction'})
   assert.equal(duplicate.status,409);assert.equal(duplicate.body.error,'CORRECTION_ALREADY_PENDING')
  }
  assert.equal((await request('/api/attendance/corrections/'+correction.id+'/approve',employee,{})).status,403)
  assert.equal((await request('/api/me/attendance/corrections/'+correction.id,hcga)).status,404)
  if(correction.status==='submitted') {
   assert.ok((await get('/api/attendance/corrections',hcga)).items.some(r=>r.id===correction.id))
   await get('/api/attendance/corrections/'+correction.id,hcga)
   await post('/api/attendance/corrections/'+correction.id+'/approve',hcga,{note:'DEV Phase1 correction approved'})
  }
  const approved=(await get('/api/me/attendance/corrections/'+correction.id,employee)).request
  assert.equal(approved.status,'approved');assert.ok(approved.payload.applied_at)
  assert.equal((await request('/api/attendance/corrections/'+correction.id+'/approve',hcga,{})).status,409)
  assert.ok(approved.timeline.some(ev=>ev.event.endsWith('approved')))
  const corrected=(await get(historyPath,employee)).items[0]
  assert.ok(corrected.is_corrected);assert.equal(Date.parse(corrected.first_in),Date.parse(today.date+'T08:05:00+07:00'))

  stage='Attendance correction rejection'
  const rejectReason='DEV Phase1 rejected correction '+today.date
  let rejected=(await get('/api/me/attendance/corrections',employee)).items.find(r=>r.details===rejectReason)
  if(!rejected) rejected=await post('/api/me/attendance/corrections',employee,{date:today.date,first_in:'08:15',last_out:'17:00',status:'late',reason:rejectReason})
  const beforeReject=await get('/api/me/attendance/today',employee)
  if(rejected.status==='submitted')await post('/api/attendance/corrections/'+rejected.id+'/reject',hcga,{note:'DEV Phase1 rejection'})
  assert.equal((await get('/api/me/attendance/corrections/'+rejected.id,employee)).request.status,'rejected')
  assert.deepEqual(await get('/api/me/attendance/today',employee),beforeReject)

  stage='Leave calendar and summary'
  const future=new Date(today.date+'T00:00:00Z');future.setUTCDate(future.getUTCDate()+7)
  while(future.getUTCDay()!==1)future.setUTCDate(future.getUTCDate()+1)
  const dateAt=n=>{const d=new Date(future);d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
  const year=Number(dateAt(0).slice(0,4));const summaryPath='/api/me/leave/summary?year='+year
  const initial=await get(summaryPath,employee);assert.equal(initial.opening,12);assert.equal(initial.can_approve,false)
  const preview=await post('/api/me/leave/preview',employee,{start_date:dateAt(0),end_date:dateAt(6)})
  assert.equal(preview.chargeable_days,5);assert.equal(preview.excluded_dates.length,2)
  const off=await request('/api/me/leave/requests',employee,{leave_type:'annual',start_date:dateAt(5),end_date:dateAt(6),reason:'DEV off-only'})
  assert.equal(off.status,422);assert.equal(off.body.error,'NO_WORK_DAYS')
  const cross=await request('/api/me/leave/requests',employee,{leave_type:'annual',start_date:year+'-12-31',end_date:(year+1)+'-01-01',reason:'DEV cross-year'})
  assert.equal(cross.body.error,'ANNUAL_LEAVE_CROSSES_YEAR')
  const insufficient=await request('/api/me/leave/requests',employee,{leave_type:'annual',start_date:year+'-01-01',end_date:year+'-12-31',reason:'DEV insufficient balance'})
  assert.equal(insufficient.body.error,'INSUFFICIENT_LEAVE_BALANCE')
  assert.deepEqual(await get(summaryPath,employee),initial)

  stage='Leave approval, rejection and cancellation'
  for(const [offset,decision] of [[0,'approve'],[1,'reject'],[2,'cancel']]) {
   const details='DEV Phase1 '+decision+' leave '+dateAt(offset)
   let leave=(await get('/api/me/leave/requests',employee)).items.find(r=>r.details===details)
   const before=await get(summaryPath,employee)
   if(!leave) {
    leave=await post('/api/me/leave/requests',employee,{leave_type:'annual',start_date:dateAt(offset),end_date:dateAt(offset),reason:details})
    assert.equal(leave.status,'submitted');assert.equal(leave.days,1)
    assert.equal((await get(summaryPath,employee)).reserved,before.reserved+1)
   }
   assert.equal((await request('/api/leave/requests/'+leave.id+'/approve',employee,{})).status,403)
   assert.equal((await request('/api/me/leave/requests/'+leave.id,hcga)).status,404)
   if(leave.status==='submitted') {
    if(decision==='cancel')await post('/api/me/leave/requests/'+leave.id+'/cancel',employee,{reason:'DEV Phase1 employee cancellation'})
    else {assert.ok((await get('/api/leave/requests',hcga)).items.some(r=>r.id===leave.id));await post('/api/leave/requests/'+leave.id+'/'+decision,hcga,{note:'DEV Phase1 decision'});}
   }
   const final=(await get('/api/me/leave/requests/'+leave.id,employee)).request
   assert.equal(final.status,{approve:'approved',reject:'rejected',cancel:'cancelled'}[decision])
   assert.ok(final.timeline.length>=2)
  }
  const finalBalance=await get(summaryPath,employee);assert.equal(finalBalance.reserved,0)
  const leaveAttendance=(await get('/api/me/attendance/history?start='+dateAt(0)+'&end='+dateAt(0),employee)).items
  assert.equal(leaveAttendance[0].status,'leave')
  assert.equal((await request('/api/me/leave/requests/'+(await get('/api/me/leave/requests',employee)).items.find(r=>r.status==='approved').id+'/cancel',employee,{reason:'DEV unauthorized approved cancel'})).status,403)

  stage='Generic request submit and review'
  const types=(await get('/api/me/requests/types',employee)).items
  assert.ok(types.some(t=>t.code==='DEV_SERVICE'));assert.ok(!types.some(t=>['LEAVE','ATT_CORR'].includes(t.code)))
  assert.equal((await request('/api/me/requests',employee,{type_code:'LEAVE',title:'DEV crafted',details:'DEV crafted'})).body.error,'REQUEST_TYPE_UNAVAILABLE')
  for(const decision of ['approve','reject']) {
   const details='DEV Phase1 '+decision+' service '+today.date
   let record=(await get('/api/me/requests',employee)).items.find(r=>r.details===details)
   if(!record)record=await post('/api/me/requests',employee,{type_code:'DEV_SERVICE',title:'DEV Service Request',details})
   assert.equal((await request('/api/me/requests/'+record.id,hcga)).status,404)
   assert.equal((await request('/api/requests/'+record.id+'/'+decision,employee,{})).status,403)
   if(record.status==='submitted') {assert.ok((await get('/api/requests',hcga)).items.some(r=>r.id===record.id));await get('/api/requests/'+record.id,hcga);await post('/api/requests/'+record.id+'/'+decision,hcga,{note:'DEV Phase1 decision'});}
   const final=(await get('/api/me/requests/'+record.id,employee)).request
   assert.equal(final.status,decision==='approve'?'approved':'rejected');assert.ok(final.timeline.length>=2);assert.deepEqual(final.payload,{})
  }
  stage='Real PostgreSQL rollback and privileges'
  const client=new pg.Client({host:'localhost',port:5432,database:process.env.DB_NAME,user:'armada_app_dev',password:process.env.DB_PASSWORD});await client.connect()
  try {
   const identity=(await client.query('SELECT current_database() db,current_user role,host(inet_server_addr()) address')).rows[0]
   assert.ok(identity.db===process.env.DB_NAME&&identity.role==='armada_app_dev'&&['127.0.0.1','::1'].includes(identity.address))
   const rights=(await client.query(`SELECT has_table_privilege(current_user,'public.attendance_daily','SELECT,INSERT,UPDATE,DELETE') direct,
    has_table_privilege(current_user,'public.payroll_runs','SELECT,INSERT,UPDATE,DELETE') payroll,
    has_function_privilege(current_user,'public.create_service_request(text,text,text,jsonb)','EXECUTE') raw_create,
    has_function_privilege(current_user,'public.decide_service_request(uuid,text,text)','EXECUTE') raw_decide,
    has_function_privilege(current_user,'public.process_attendance_range(date,date)','EXECUTE') bulk`)).rows[0]
   assert.ok(Object.values(rights).every(value=>value===false))
   const rls=(await client.query(`SELECT count(*)::int count,bool_and(relrowsecurity) enabled FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[])`,[
     ['employees','attendance_daily','attendance_raw_logs','attendance_corrections','service_requests','approval_steps','request_types','request_events','employee_leave_balances','leave_ledger','user_notifications','work_calendars','weekly_shift_patterns','weekly_shift_pattern_days','employee_pattern_assignments']
    ])).rows[0]
   assert.equal(rls.count,15);assert.equal(rls.enabled,true)
   const before=(await get('/api/me/requests',employee)).items.length
   await client.query('BEGIN')
   try {
    await client.query("SELECT set_config('app.user_id',$1,true)",[f.logins[0].user_id])
    // Migration 033 rejects leave that overlaps an active one (the approved leave
    // on dateAt(0) above); the failed transaction must still roll back cleanly.
    await assert.rejects(client.query("SELECT public.create_leave_request_v2('permit',$1::date,$1::date,'DEV rollback overlap',NULL)",[dateAt(0)]),
     error=>error.code==='P0001'&&error.message==='LEAVE_INTERVAL_OVERLAP')
   } finally {await client.query('ROLLBACK')}
   assert.equal((await get('/api/me/requests',employee)).items.length,before)
   assert.deepEqual(await get(summaryPath,employee),finalBalance)
   assert.equal((await client.query("SELECT nullif(current_setting('app.user_id',true),'') context")).rows[0].context,null)
  } finally {await client.end()}
  const content=JSON.stringify((await get('/api/me/requests',employee)).items)
  assert.ok(!/encrypted_password|bank_account|base_salary|payable_day|npwp/.test(content))
  assert.equal((await fetch(process.env.DEV_FRONTEND_URL??'http://localhost:5173')).status,200)
  console.log('Phase1 E2E PASS: Attendance correction approval/rejection; Leave preview/balance/approval/rejection/cancellation; Request approval/rejection; isolation, auth, rollback/context, privileges and regressions.')
  console.log('Repeat-safe: finalized requests are reused; no deletes, resets, password rotation, remote access or deployments.')
 } finally {for(const token of tokens)await request('/api/auth/logout',token,{})}
}
main().catch(error=>{console.error('Phase1 E2E FAILED at '+stage+'. Secret values and raw SQL errors are suppressed.');if(process.env.VERIFY_DEBUG==='1')console.error(String(error?.message).slice(0,300));process.exitCode=1})
