import { routeTable, idParams } from '../../shared/domain.js'
import { recruitment as service } from './recruitment.service.js'
import * as s from './recruitment.schema.js'

const base = '/api/recruitment'
const publicBase = '/api/public/candidate'

// HCGA administers; the director view is read-only. Public candidate routes are
// token-scoped, rate-limited and never receive a JWT or user context.
export const recruitmentRouteTable = [
  { method: 'GET', url: base + '/workspace', access: 'view', handler: service.workspace },
  { method: 'GET', url: base + '/employee-options', access: 'view', handler: service.employeeOptions },
  { method: 'GET', url: base + '/reference/:kind', access: 'view', params: s.referenceParams, handler: service.reference },
  { method: 'GET', url: base + '/regions/:level', access: 'view', params: s.regionParams, query: s.regionQuery, handler: service.regions },
  { method: 'POST', url: base + '/requisitions', access: 'hcga', body: s.requisitionSchema, handler: service.createRequisition },
  { method: 'PUT', url: base + '/requisitions/:id', access: 'hcga', params: idParams, body: s.requisitionSchema, handler: service.updateRequisition },
  { method: 'POST', url: base + '/requisitions/:id/verify', access: 'hcga', params: idParams, handler: service.verifyRequisition },
  { method: 'POST', url: base + '/requisitions/:id/close', access: 'hcga', params: idParams, body: s.closeSchema, handler: service.closeRequisition },
  { method: 'POST', url: base + '/candidates', access: 'hcga', body: s.candidateSchema, handler: service.createCandidate },
  { method: 'PUT', url: base + '/candidates/:id', access: 'hcga', params: idParams, body: s.candidateSchema, handler: service.updateCandidate },
  { method: 'DELETE', url: base + '/candidates/:id', access: 'hcga', params: idParams, handler: service.deleteCandidate },
  { method: 'POST', url: base + '/candidates/:id/statuses', access: 'hcga', params: idParams, body: s.statusSchema, handler: service.addStatus },
  { method: 'PUT', url: base + '/candidates/:id/profile', access: 'hcga', params: idParams, body: s.profileSchema, handler: service.saveProfile },
  { method: 'POST', url: base + '/candidates/:id/self-fill-link', access: 'hcga', params: idParams, handler: service.selfFillLink },
  { method: 'POST', url: base + '/candidates/:id/test-session-link', access: 'hcga', params: idParams, handler: service.testSessionLink },
  { method: 'POST', url: base + '/candidates/:id/offline-tests', access: 'hcga', params: idParams, body: s.offlineTestSchema, handler: service.addOfflineTest },
  { method: 'DELETE', url: base + '/test-assignments/:id', access: 'hcga', params: idParams, handler: service.deleteTestAssignment },
  { method: 'PUT', url: base + '/candidates/:id/test-conclusion', access: 'hcga', params: idParams, body: s.conclusionSchema, handler: service.testConclusion },
  { method: 'PUT', url: base + '/document-checklist/:id', access: 'hcga', params: idParams, body: s.documentStatusSchema, handler: service.documentStatus },
  { method: 'POST', url: base + '/candidates/:id/interviews', access: 'hcga', params: idParams, body: s.interviewSchema, handler: service.createInterview },
  { method: 'PUT', url: base + '/interviews/:id', access: 'hcga', params: idParams, body: s.interviewSchema, handler: service.updateInterview },
  { method: 'PUT', url: base + '/interview-scores/:id', access: 'hcga', params: idParams, body: s.scoreSchema, handler: service.saveScore },
  { method: 'POST', url: base + '/interviews/:id/finalize', access: 'hcga', params: idParams, body: s.finalizeSchema, handler: service.finalizeInterview },
  { method: 'GET', url: base + '/interview-schedule', access: 'view', handler: service.interviewSchedule },
  { method: 'PUT', url: base + '/candidates/:id/interview-schedule', access: 'hcga', params: idParams, body: s.interviewScheduleSchema, handler: service.setInterviewSchedule },
  { method: 'PUT', url: base + '/candidates/:id/interview-outcome', access: 'hcga', params: idParams, body: s.interviewOutcomeSchema, handler: service.setInterviewOutcome },
  { method: 'PUT', url: base + '/interviews/:id/hr-notes', access: 'hcga', params: idParams, body: s.interviewHrNotesSchema, handler: service.saveInterviewHrNotes },
  { method: 'POST', url: base + '/candidates/:id/interview-letters', access: 'hcga', params: idParams, body: s.interviewLetterSchema, handler: service.interviewLetter },
  { method: 'POST', url: base + '/candidates/:id/offering-letters', access: 'hcga', params: idParams, body: s.offeringLetterSchema, handler: service.offeringLetter },
  { method: 'POST', url: base + '/offering-letters/:id/response', access: 'hcga', params: idParams, body: s.offerResponseSchema, handler: service.respondOffer },
  { method: 'POST', url: base + '/candidates/:id/recruit', access: 'hcga', params: idParams, body: s.recruitSchema, handler: service.recruit },

  { method: 'GET', url: publicBase + '/self-fill/:token', access: 'public', params: s.token, handler: service.selfFillForm },
  { method: 'POST', url: publicBase + '/self-fill/:token', access: 'public', rateMax: 10, params: s.token, body: s.selfFillSchema, handler: service.submitSelfFill },
  { method: 'GET', url: publicBase + '/self-fill/:token/regions/:level', access: 'public', rateMax: 120, params: s.publicRegionParams, query: s.regionQuery, handler: service.publicRegions },
  { method: 'GET', url: publicBase + '/tests/:token', access: 'public', params: s.token, handler: service.testSession },
  { method: 'GET', url: publicBase + '/tests/:token/modules/:moduleKey', access: 'public', params: s.moduleParams, handler: service.testModule },
  { method: 'POST', url: publicBase + '/tests/:token/modules/:moduleKey', access: 'public', rateMax: 20, params: s.moduleParams, body: s.answersSchema, handler: service.submitTestModule }
]

export async function recruitmentRoutes(app) {
  routeTable(app, recruitmentRouteTable, { unavailable: 'RECRUITMENT_UNAVAILABLE' })
}
