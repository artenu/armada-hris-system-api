import { authenticate } from '../../middleware/authenticate.js'
import { z } from 'zod'
import { domainController, routeTable } from '../../shared/domain.js'

// Projections of existing V17 functions. The full Director payload contains
// employee-level rows, which are intentionally not sent by this summary route.
export async function dashboardRoutes(app) {
  routeTable(app, [
    { method: 'GET', url: '/api/dashboard/people-radar', access: 'hcga',
      handler: async ({ client }) => (await client.query('SELECT public.api_get_people_radar() AS result')).rows[0]?.result ?? { birthdays: [], employment_reminders: [] } },
    { method: 'POST', url: '/api/dashboard/employment-reminders/:id/contract-followup', access: 'hcga',
      params: z.object({ id: z.uuid() }).strict(), body: z.object({
        action: z.enum(['EXTENDED', 'PROMOTED_PERMANENT', 'NOT_RENEWED']),
        note: z.string().trim().min(3).max(1000), new_end_date: z.iso.date().nullable()
      }).strict(), handler: async ({ client, params, body }) => ({ result: (await client.query(
        'SELECT public.record_contract_followup($1::uuid,$2::text,$3::text,$4::date) AS result',
        [params.id, body.action, body.note, body.new_end_date])).rows[0]?.result }) },
    { method: 'POST', url: '/api/dashboard/employees/:id/confirm-permanent', access: 'hcga',
      params: z.object({ id: z.uuid() }).strict(), body: z.object({ assessment_id: z.uuid(), note: z.string().trim().max(1000).nullable() }).strict(),
      handler: async ({ client, params, body }) => ({ result: (await client.query(
        'SELECT public.confirm_employee_permanent($1::uuid,$2::uuid,$3::text) AS result',
        [params.id, body.assessment_id, body.note])).rows[0]?.result }) }
  ], { unavailable: 'DASHBOARD_UNAVAILABLE' })
  app.get('/api/dashboard/director-summary', { preHandler: authenticate,
    handler: domainController({ access: 'director', unavailable: 'DASHBOARD_UNAVAILABLE',
      handler: async ({ client }) => {
        const { rows } = await client.query('SELECT public.get_director_dashboard(NULL::uuid) AS result')
        const data = rows[0]?.result ?? {}
        return { period_id: data.selected_period_id ?? null,
          headcount: data.headcount ?? null, attendance: data.attendance ?? null,
          pending_requests: Array.isArray(data.pending_requests) ? data.pending_requests.length : null }
      } }) })
  app.get('/api/dashboard/hcga-attendance', { preHandler: authenticate,
    handler: domainController({ access: 'hcga', unavailable: 'DASHBOARD_UNAVAILABLE',
      handler: async ({ client }) => {
        const { rows } = await client.query(`SELECT public.get_attendance_dashboard_detail(
          date_trunc('month',current_date)::date,current_date) AS result`)
        const items = Array.isArray(rows[0]?.result) ? rows[0].result : []
        return { period: 'current_month', recorded: items.length,
          present: items.filter(x => ['present', 'late', 'duty_outside'].includes(x.status)).length,
          late: items.filter(x => Number(x.late_minutes) > 0).length,
          absent: items.filter(x => x.status === 'absent').length,
          leave: items.filter(x => ['leave', 'permit', 'sick', 'maternity_leave'].includes(x.status)).length }
      } }) })
}
