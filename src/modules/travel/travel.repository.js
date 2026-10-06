import { createCaller } from '../../shared/domain.js'

export const queries = {
  mine: 'SELECT public.get_my_business_trips() AS result',
  workspace: 'SELECT public.get_business_trip_workspace() AS result',
  saveTrip: 'SELECT public.save_business_trip($1::jsonb) AS result',
  decideTrip: 'SELECT public.decide_business_trip($1::uuid,$2::text,$3::text,$4::text) AS result',
  cashAdvance: 'SELECT public.request_cash_advance($1::uuid,$2::jsonb) AS result',
  decideCashAdvance: 'SELECT public.decide_cash_advance($1::uuid,$2::text) AS result',
  reimbursement: 'SELECT public.submit_reimbursement($1::uuid,$2::jsonb) AS result',
  decideReimbursement: 'SELECT public.decide_reimbursement($1::uuid,$2::text) AS result',
  approveEntertain: 'SELECT public.approve_entertain_reimbursement($1::uuid) AS result',
  meeting: 'SELECT public.submit_business_trip_meeting($1::uuid,$2::jsonb) AS result',
  report: 'SELECT public.submit_business_trip_report($1::uuid,$2::jsonb) AS result',
  tripAccess: 'SELECT public.p2_travel_trip_access($1::uuid) AS result'
}

export const call = createCaller(queries)
