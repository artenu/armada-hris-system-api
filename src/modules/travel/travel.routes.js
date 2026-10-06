import { routeTable, idParams } from '../../shared/domain.js'
import { uploadRoute } from '../../shared/files.js'
import { travel as service } from './travel.service.js'
import * as s from './travel.schema.js'

// Employee: own trips, cash advance, reimbursement, MoM and LPJ. Reviewers:
// director or HCGA (takeover) decide trips; HCGA processes cash advances and
// reimbursements; director approves entertainment above the legacy threshold.
// State transitions and financial rules remain in the legacy SQL functions.
export const travelRouteTable = [
  { method: 'GET', url: '/api/me/travel', access: 'self', handler: service.mine },
  { method: 'POST', url: '/api/me/travel/trips', access: 'self', body: s.tripSchema, handler: service.createTrip },
  { method: 'POST', url: '/api/me/travel/trips/:id/cash-advances', access: 'self', params: idParams, body: s.cashAdvanceSchema, handler: service.cashAdvance },
  { method: 'POST', url: '/api/me/travel/trips/:id/reimbursements', access: 'self', params: idParams, body: s.reimbursementSchema, handler: service.reimbursement },
  { method: 'POST', url: '/api/me/travel/trips/:id/meeting', access: 'self', params: idParams, body: s.meetingSchema, handler: service.meeting },
  { method: 'POST', url: '/api/me/travel/trips/:id/report', access: 'self', params: idParams, body: s.reportSchema, handler: service.report },
  { method: 'POST', url: '/api/travel/trips/:id/files/link', access: 'member', params: idParams, body: s.fileLinkSchema, handler: service.link },
  { method: 'GET', url: '/api/travel/workspace', access: 'view', handler: service.workspace },
  { method: 'POST', url: '/api/travel/trips/:id/approve', access: 'view', params: idParams, body: s.tripDecisionSchema, handler: service.decideTrip('approved') },
  { method: 'POST', url: '/api/travel/trips/:id/reject', access: 'view', params: idParams, body: s.tripDecisionSchema, handler: service.decideTrip('rejected') },
  { method: 'POST', url: '/api/travel/cash-advances/:id/disburse', access: 'hcga', params: idParams, handler: service.decideCashAdvance('disbursed') },
  { method: 'POST', url: '/api/travel/cash-advances/:id/reject', access: 'hcga', params: idParams, handler: service.decideCashAdvance('rejected') },
  { method: 'POST', url: '/api/travel/reimbursements/:id/pay', access: 'hcga', params: idParams, handler: service.decideReimbursement('paid') },
  { method: 'POST', url: '/api/travel/reimbursements/:id/reject', access: 'hcga', params: idParams, handler: service.decideReimbursement('rejected') },
  { method: 'POST', url: '/api/travel/reimbursements/:id/director-approve', access: 'director', params: idParams, handler: service.approveEntertain }
]

export async function travelRoutes(app) {
  routeTable(app, travelRouteTable, { unavailable: 'TRAVEL_UNAVAILABLE' })
  uploadRoute(app, { url: '/api/me/travel/trips/:id/files', access: 'self', params: idParams, headers: s.photoHeaders,
    maxBytes: s.PHOTO_MAX_BYTES, handler: service.upload, unavailable: 'TRAVEL_UNAVAILABLE' })
}
