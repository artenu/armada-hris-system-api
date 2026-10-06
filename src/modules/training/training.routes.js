import { routeTable, idParams } from '../../shared/domain.js'
import { uploadRoute } from '../../shared/files.js'
import { training as service } from './training.service.js'
import * as s from './training.schema.js'

// Session/participant/attendance/material administration is HCGA-only; the
// director reads the workspace; employees read their own training view and open
// visible, unlocked materials through short-lived signed links.
export const trainingRouteTable = [
  { method: 'GET', url: '/api/me/training', access: 'self', handler: service.mine },
  { method: 'GET', url: '/api/training/workspace', access: 'view', handler: service.workspace },
  { method: 'GET', url: '/api/training/sessions/:id', access: 'hcga', params: idParams, handler: service.detail },
  { method: 'POST', url: '/api/training/sessions', access: 'hcga', body: s.sessionSchema, handler: service.createSession },
  { method: 'PUT', url: '/api/training/sessions/:id', access: 'hcga', params: idParams, body: s.sessionSchema, handler: service.updateSession },
  { method: 'DELETE', url: '/api/training/sessions/:id', access: 'hcga', params: idParams, handler: service.deleteSession },
  { method: 'GET', url: '/api/training/employee-options', access: 'hcga', handler: service.employeeOptions },
  { method: 'POST', url: '/api/training/sessions/:id/participants', access: 'hcga', params: idParams, body: s.participantsSchema, handler: service.addParticipants },
  { method: 'DELETE', url: '/api/training/participants/:id', access: 'hcga', params: idParams, handler: service.removeParticipant },
  { method: 'PUT', url: '/api/training/participants/:id/attendance', access: 'hcga', params: idParams, body: s.attendanceSchema, handler: service.attendance },
  { method: 'PUT', url: '/api/training/materials/:id/visibility', access: 'hcga', params: idParams, body: s.visibilitySchema, handler: service.visibility },
  { method: 'DELETE', url: '/api/training/materials/:id', access: 'hcga', params: idParams, handler: service.deleteMaterial },
  { method: 'POST', url: '/api/training/materials/:id/link', access: 'member', params: idParams, handler: service.link }
]

export async function trainingRoutes(app) {
  routeTable(app, trainingRouteTable, { unavailable: 'TRAINING_UNAVAILABLE' })
  uploadRoute(app, { url: '/api/training/sessions/:id/materials', access: 'hcga', params: idParams, headers: s.uploadHeaders,
    maxBytes: s.MATERIAL_MAX_BYTES, handler: service.upload, unavailable: 'TRAINING_UNAVAILABLE' })
}
