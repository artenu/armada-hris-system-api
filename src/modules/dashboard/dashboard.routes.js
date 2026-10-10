import { authenticate } from '../../middleware/authenticate.js'
import { domainController } from '../../shared/domain.js'

// Projections of existing V17 functions. The full Director payload contains
// employee-level rows, which are intentionally not sent by this summary route.
export async function dashboardRoutes(app) {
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
