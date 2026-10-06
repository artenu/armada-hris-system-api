import { beforeAll,beforeEach,afterAll,it,expect,vi } from 'vitest'
const operate=vi.hoisted(()=>vi.fn())
vi.mock('../src/modules/operations/operations.service.js',async original=>({...await original(),operate}))
const id='00000000-0000-4000-8000-000000000001'
let app;const previous=process.env.JWT_ACCESS_SECRET
beforeAll(async()=>{process.env.JWT_ACCESS_SECRET='operations-test-only-jwt-secret-value';const {buildApp}=await import('../src/app.js');app=buildApp();await app.ready()})
beforeEach(()=>{operate.mockReset();operate.mockResolvedValue({items:[]})})
afterAll(async()=>{await app?.close();if(previous===undefined)delete process.env.JWT_ACCESS_SECRET;else process.env.JWT_ACCESS_SECRET=previous})
const auth=()=>({authorization:'Bearer '+app.jwt.sign({sub:id})})
it.each([
 ['GET','/api/me/attendance/schedule'],['GET','/api/me/attendance/corrections'],['POST','/api/me/attendance/corrections'],
 ['GET','/api/attendance/corrections'],['POST',`/api/attendance/corrections/${id}/approve`],['POST',`/api/attendance/corrections/${id}/reject`],
 ['GET','/api/me/leave/summary'],['POST','/api/me/leave/preview'],['GET','/api/me/leave/requests'],['POST','/api/me/leave/requests'],
 ['POST',`/api/me/leave/requests/${id}/cancel`],['GET','/api/leave/requests'],['POST',`/api/leave/requests/${id}/approve`],['POST',`/api/leave/requests/${id}/reject`],
 ['GET','/api/me/requests/types'],['GET','/api/me/requests'],['POST','/api/me/requests'],['GET','/api/requests'],['POST',`/api/requests/${id}/approve`],['POST',`/api/requests/${id}/reject`]
])('%s %s requires JWT',async(method,url)=>{expect((await app.inject({method,url})).statusCode).toBe(401);expect(operate).not.toHaveBeenCalled()})
it('rejects employee selector and crafted generic workflow payload',async()=>{
 expect((await app.inject({url:'/api/me/leave/summary?year=2026&employee_id='+id,headers:auth()})).statusCode).toBe(400);
 expect((await app.inject({method:'POST',url:'/api/me/requests',headers:auth(),payload:{type_code:'DEV_SERVICE',title:'DEV',details:'DEV',payload:{leave_type:'annual'}}})).statusCode).toBe(400);
 expect(operate).not.toHaveBeenCalled();
})
it('passes only verified JWT identity and validated inputs',async()=>{
 expect((await app.inject({url:'/api/me/leave/summary?year=2026',headers:auth()})).statusCode).toBe(200);
 expect(operate).toHaveBeenCalledWith(id,{action:'summary'},{year:2026});
})
it('defaults summary and schedule to the current Jakarta work date',async()=>{
 const date=new Date(Date.now()+7*3600000).toISOString().slice(0,10)
 expect((await app.inject({url:'/api/me/leave/summary',headers:auth()})).statusCode).toBe(200);
 expect(operate).toHaveBeenLastCalledWith(id,{action:'summary'},{year:Number(date.slice(0,4))});
 expect((await app.inject({url:'/api/me/attendance/schedule',headers:auth()})).statusCode).toBe(200);
 expect(operate).toHaveBeenLastCalledWith(id,{action:'schedule'},{date});
})
it('rejects malformed request ids',async()=>{expect((await app.inject({url:'/api/me/requests/not-a-uuid',headers:auth()})).statusCode).toBe(400);expect(operate).not.toHaveBeenCalled()})
it('never exposes unexpected SQL errors',async()=>{operate.mockRejectedValue(new Error('private SQL connection detail'));const r=await app.inject({url:'/api/me/requests',headers:auth()});expect(r.statusCode).toBe(500);expect(r.json()).toEqual({error:'OPERATIONS_UNAVAILABLE'})})
