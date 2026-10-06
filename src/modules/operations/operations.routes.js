import { authenticate } from '../../middleware/authenticate.js'
import { operationController } from './operations.controller.js'
import { empty, scheduleSchema, summarySchema, rangeSchema, leaveSchema, correctionSchema, requestSchema, decisionSchema, cancelSchema } from './operations.schema.js'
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
}
