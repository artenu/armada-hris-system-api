import { expect,it,vi } from 'vitest'
import { operate,operationError } from '../src/modules/operations/operations.service.js'
import { correctionSchema,leaveSchema,rangeSchema,requestSchema } from '../src/modules/operations/operations.schema.js'
import { call } from '../src/modules/operations/operations.repository.js'
const userId='00000000-0000-4000-8000-000000000001'
const id='00000000-0000-4000-8000-000000000002'
const user={ employee_id:id,roles:[{role:'employee'}] }
const hcga={...user,roles:[{role:'function_admin',function_code:'HCGA'}]}
function repo() { return { withUserContext:vi.fn(async(_user,fn)=>fn({})),call:vi.fn(async(_client,action)=>{
 if(action==='list')return [{id,can_decide:true}];if(action==='canReview')return false;
 if(action==='types')return [{code:'DEV_SERVICE'}];return {status:'submitted',available:12};
 }) } }
it('uses verified identity and transaction context for own data',async()=>{
 const db=repo();expect(await operate(userId,{action:'list',domain:'leave'},{},db,async()=>user)).toEqual({items:[{id,can_decide:true}]});
 expect(db.withUserContext).toHaveBeenCalledWith(userId,expect.any(Function));expect(db.call).toHaveBeenCalledWith({},'list',['leave',false,null]);
})
it.each(['attendance','requests','leave'])('denies employee %s inbox and decisions',async domain=>{
 const db=repo();await expect(operate(userId,{action:'list',domain,inbox:true},{},db,async()=>user)).rejects.toMatchObject({statusCode:403,code:'FORBIDDEN'});
 await expect(operate(userId,{action:'decision',domain,inbox:true,decision:'approved'},{id},db,async()=>user)).rejects.toMatchObject({statusCode:403});
 expect(db.call.mock.calls.some(([,action])=>action==='decision')).toBe(false);
})
it('permits the assigned employee approver without an HCGA role',async()=>{
 const db=repo();db.call.mockImplementation(async(_client,action)=>action==='canReview'?true:action==='list'?[{id,can_decide:true}]:{status:'approved'});
 expect(await operate(userId,{action:'decision',domain:'leave',inbox:true,decision:'approved'},{id},db,async()=>user)).toEqual({status:'approved'});
 expect(db.call).toHaveBeenLastCalledWith({},'decision',[id,'leave','approved',null,null]);
})
it('denies an approver a request outside their actionable scope',async()=>{
 const db=repo();db.call.mockImplementation(async(_client,action)=>action==='canReview'?true:[]);
 await expect(operate(userId,{action:'decision',domain:'leave',inbox:true,decision:'approved'},{id},db,async()=>user)).rejects.toMatchObject({statusCode:403});
 expect(db.call.mock.calls.some(([,action])=>action==='decision')).toBe(false);
})
it('reports stale decisions as state conflicts and serializes leave balance reservation',async()=>{
 const db=repo();db.call.mockResolvedValue([{id,status:'approved',can_decide:false}]);
 await expect(operate(userId,{action:'decision',domain:'leave',inbox:true,decision:'approved'},{id},db,async()=>hcga)).rejects.toMatchObject({statusCode:409,code:'REQUEST_STATE_CONFLICT'});
 const writes=repo();await operate(userId,{action:'leave'},{leave_type:'annual',start_date:'2026-10-01',end_date:'2026-10-01',reason:'DEV'},writes,async()=>user);
 expect(writes.call).toHaveBeenNthCalledWith(1,{},'lock',['leave:'+id]);
 expect(writes.call).toHaveBeenNthCalledWith(2,{},'leave',['annual','2026-10-01','2026-10-01','DEV']);
})
it.each(['approved','rejected'])('routes HCGA correction %s through the shared workflow',async decision=>{
 const db=repo();await operate(userId,{action:'decision',domain:'attendance',inbox:true,decision},{id,note:'DEV note'},db,async()=>hcga);
 expect(db.call).toHaveBeenLastCalledWith({},'decision',[id,'attendance',decision,'DEV note',null]);
})
it.each([
 [{action:'summary'},{year:2026},'summary',[2026]],
 [{action:'preview'},{start_date:'2026-10-01',end_date:'2026-10-02'},'preview',['2026-10-01','2026-10-02']],
 [{action:'leave'},{leave_type:'annual',start_date:'2026-10-01',end_date:'2026-10-02',reason:'DEV leave'},'leave',['annual','2026-10-01','2026-10-02','DEV leave']],
 [{action:'correction'},{date:'2026-10-01',first_in:'08:00',last_out:null,status:'present',reason:'DEV correction'},'correction',['2026-10-01','08:00',null,'present','DEV correction']],
 [{action:'cancel'},{id,reason:'DEV cancellation'},'cancel',[id,'DEV cancellation']],
 [{action:'request'},{type_code:'DEV_SERVICE',title:'DEV title',details:'DEV details'},'request',['DEV_SERVICE','DEV title','DEV details']],
 [{action:'schedule'},{date:'2026-10-01'},'schedule',['2026-10-01']]
])('passes only purpose-specific arguments for $action',async(descriptor,input,action,values)=>{
 const db=repo();await operate(userId,descriptor,input,db,async()=>user);expect(db.call).toHaveBeenCalledWith({},action,values);
})
it('returns 404 rather than another employee request',async()=>{
 const db=repo();db.call.mockResolvedValue([]);
 await expect(operate(userId,{action:'detail',domain:'leave'},{id},db,async()=>user)).rejects.toMatchObject({statusCode:404});
})
it.each([{...user,employee_id:null},{...user,must_change_password:true}])('blocks incomplete account state before database access',async account=>{
 const db=repo();await expect(operate(userId,{action:'types'},{},db,async()=>account)).rejects.toBeDefined();expect(db.withUserContext).not.toHaveBeenCalled();
})
it.each([
 ['Masih ada pengajuan koreksi aktif untuk tanggal ini',409,'CORRECTION_ALREADY_PENDING'],
 ['Saldo cuti tidak mencukupi',422,'INSUFFICIENT_LEAVE_BALANCE'],
 ['LEAVE_INTERVAL_OVERLAP',409,'LEAVE_INTERVAL_OVERLAP'],
 ['Rentang hanya berisi hari OFF/libur; tidak ada hari kerja yang diajukan',422,'NO_WORK_DAYS'],
 ['Cuti tahunan lintas tahun harus dibuat sebagai dua pengajuan',422,'ANNUAL_LEAVE_CROSSES_YEAR'],
 ['Pengajuan sudah diproses',409,'REQUEST_STATE_CONFLICT'],
 ['Alasan ambil alih wajib diisi',422,'TAKEOVER_REASON_REQUIRED'],
 ['OPS_FORBIDDEN',403,'FORBIDDEN'],['OPS_NOT_FOUND',404,'NOT_FOUND']
])('normalizes rule errors without raw SQL: %s',async(message,statusCode,code)=>{
 const db=repo();db.call.mockRejectedValue(Object.assign(new Error(message),{code:'P0001'}));
 await expect(operate(userId,{action:'preview'},{},db,async()=>user)).rejects.toMatchObject({statusCode,code});
})
it('reports a correction for a day without attendance data as ATTENDANCE_DAY_MISSING, not NOT_FOUND',()=>{
 expect(operationError(Object.assign(new Error('Data absensi pada tanggal tersebut belum tersedia'),{code:'P0001'}))).toMatchObject({statusCode:422,code:'ATTENDANCE_DAY_MISSING'})
 expect(operationError(Object.assign(new Error('Pengajuan tidak ditemukan'),{code:'P0001'}))).toMatchObject({statusCode:404,code:'NOT_FOUND'})
})
it('suppresses unknown SQL errors',()=>{expect(operationError(Object.assign(new Error('private SQL payroll/password detail'),{code:'23505'}))).toMatchObject({statusCode:500,code:'OPERATIONS_UNAVAILABLE'});})
it('rejects identities, raw payloads, invalid dates and out-of-range times',()=>{
 expect(requestSchema.safeParse({type_code:'DEV_SERVICE',title:'DEV',details:'DEV',payload:{leave_type:'annual'}}).success).toBe(false);
 expect(leaveSchema.safeParse({leave_type:'annual',start_date:'2026-02-30',end_date:'2026-03-01',reason:'DEV'}).success).toBe(false);
 expect(rangeSchema.safeParse({start_date:'2026-10-02',end_date:'2026-10-01'}).success).toBe(false);
 expect(correctionSchema.safeParse({date:'2026-10-01',first_in:'25:00',status:'present',reason:'DEV correction'}).success).toBe(false);
 expect(correctionSchema.safeParse({date:'2026-10-01',status:'present',reason:'DEV correction',employee_id:id}).success).toBe(false);
})
it('uses fixed parameterized SQL and rejects arbitrary function selection',async()=>{
 const client={query:vi.fn(async()=>({rows:[{result:{}}]}))};await call(client,'request',['DEV_SERVICE','DEV title','DEV details']);
 expect(client.query).toHaveBeenCalledWith('SELECT public.ops_create_request($1,$2,$3) AS result',['DEV_SERVICE','DEV title','DEV details']);
 await expect(call(client,'payroll',[])).rejects.toThrow('Unsupported operation');
})
