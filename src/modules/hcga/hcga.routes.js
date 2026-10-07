import { routeTable, idParams } from '../../shared/domain.js'
import { hcga as service } from './hcga.service.js'
import * as s from './hcga.schema.js'

// Work instructions: HCGA manages, director reads. Handover notes: the sender
// owns drafts/finalization (self); HCGA/director read all; owner or HCGA cancels;
// only HCGA deletes permanently. SQL repeats every ownership check.
export const hcgaRouteTable = [
  // UI convenience only (menu visibility); every route re-checks access server-side.
  { method: 'GET', url: '/api/me/capabilities', access: 'member', handler: ({ viewer }) => ({ hcga: viewer.hcga, director: viewer.director, employee_linked: Boolean(viewer.employee_id), fleet_view: viewer.fleet_view, fleet_editor: viewer.fleet_editor }) },
  { method: 'GET', url: '/api/hcga/work-instructions', access: 'view', handler: service.workWorkspace },
  { method: 'GET', url: '/api/hcga/employee-options', access: 'view', handler: service.employeeOptions },
  { method: 'POST', url: '/api/hcga/work-instructions', access: 'hcga', body: s.workInstructionSchema, handler: service.createWorkInstruction },
  { method: 'PUT', url: '/api/hcga/work-instructions/:id', access: 'hcga', params: idParams, body: s.workInstructionSchema, handler: service.updateWorkInstruction },
  { method: 'POST', url: '/api/hcga/work-instructions/:id/statuses', access: 'hcga', params: idParams, body: s.workStatusSchema, handler: service.addWorkStatus },
  { method: 'DELETE', url: '/api/hcga/work-instructions/:id', access: 'hcga', params: idParams, handler: service.deleteWorkInstruction },
  { method: 'GET', url: '/api/hcga/handover-notes', access: 'view', handler: service.handoverWorkspace },
  { method: 'DELETE', url: '/api/hcga/handover-notes/:id', access: 'hcga', params: idParams, handler: service.deleteHandover },
  { method: 'GET', url: '/api/me/handover-notes', access: 'self', handler: service.myHandoverWorkspace },
  { method: 'POST', url: '/api/me/handover-notes', access: 'self', body: s.handoverDraftSchema, handler: service.createHandoverDraft },
  { method: 'PUT', url: '/api/me/handover-notes/:id', access: 'self', params: idParams, body: s.handoverDraftSchema, handler: service.updateHandoverDraft },
  { method: 'POST', url: '/api/me/handover-notes/:id/finalize', access: 'self', params: idParams, handler: service.finalizeHandover },
  { method: 'POST', url: '/api/handover-notes/:id/cancel', access: 'member', params: idParams, body: s.cancelSchema, handler: service.cancelHandover }
]

export async function hcgaRoutes(app) {
  routeTable(app, hcgaRouteTable, { unavailable: 'HCGA_UNAVAILABLE' })
}
