import { authenticate } from '../../middleware/authenticate.js'
import { z } from 'zod'
import { domainController } from '../../shared/domain.js'
import { operationController } from './operations.controller.js'
import { empty, idSchema, scheduleSchema, summarySchema, rangeSchema, leaveSchema, correctionSchema, requestSchema, decisionSchema, cancelSchema } from './operations.schema.js'
export async function operationsRoutes(app) {
 const add = (method,url,descriptor,schema=empty,id=false) => app.route({ method,url,preHandler:authenticate,handler:operationController(descriptor,schema,id) })
 add('GET','/api/me/attendance/schedule',{ action:'schedule' },scheduleSchema)
 add('GET','/api/me/leave/summary',{ action:'summary' },summarySchema)
 add('POST','/api/me/leave/preview',{ action:'preview' },rangeSchema)
 add('GET','/api/me/requests/types',{ action:'types' })
 for (const [domain,path,create,schema] of [['attendance','attendance/corrections','correction',correctionSchema],['leave','leave/requests','leave',leaveSchema],['requests','requests','request',requestSchema]]) {
  add('GET','/api/me/'+path,{ action:'list',domain:domain==='requests'?'all':domain })
  add('GET','/api/me/'+path+'/:id',{ action:'detail',domain:domain==='requests'?'all':domain },empty,true)
  add('POST','/api/me/'+path,{ action:create,domain },schema)
  add('GET','/api/'+path,{ action:'list',domain,inbox:true })
  add('GET','/api/'+path+'/:id',{ action:'detail',domain,inbox:true },empty,true)
  for (const [suffix,decision] of [['approve','approved'],['reject','rejected']]) {
   add('POST','/api/'+path+'/:id/'+suffix,{ action:'decision',domain,inbox:true,decision },decisionSchema,true)
  }
 }
 add('POST','/api/me/leave/requests/:id/cancel',{ action:'cancel' },cancelSchema,true)
 const reportYear = z.object({ year: z.coerce.number().int().min(1900).max(2100) }).strict()
 app.get('/api/leave/balances', { preHandler:authenticate, handler:domainController({ access:'hcga', query:reportYear,
   handler:async ({ client,query }) => (await client.query('SELECT public.get_all_leave_balances($1::integer) AS result',[query.year])).rows[0].result }) })
 app.get('/api/leave/employees/:id/card', { preHandler:authenticate, handler:domainController({ access:'hcga',
   params:idSchema, query:reportYear, handler:async ({ client,params,query }) =>
     (await client.query('SELECT public.get_employee_leave_card($1::uuid,$2::integer) AS result',[params.id,query.year])).rows[0].result }) })
 // HCGA cancels an approved leave (migration 053): restores annual balance, recalculates
 // the leave days from recorded punches; refused for locked periods or approved payroll.
 app.get('/api/leave/approved', { preHandler:authenticate, handler:domainController({ access:'hcga', query:reportYear,
   handler:async ({ client,query }) => ({ result:(await client.query('SELECT public.api_hcga_approved_leaves($1::integer) AS result',[query.year])).rows[0].result }) }) })
 const hcgaCancel = z.object({ reason: z.string().trim().min(5).max(2000) }).strict()
 app.post('/api/leave/requests/:id/hcga-cancel', { preHandler:authenticate, handler:domainController({ access:'hcga',
   params:idSchema, body:hcgaCancel, handler:async ({ client,params,body }) =>
     ({ result:(await client.query('SELECT public.ops_hcga_cancel_leave($1::uuid,$2::text) AS result',[params.id,body.reason])).rows[0].result }) }) })
}
