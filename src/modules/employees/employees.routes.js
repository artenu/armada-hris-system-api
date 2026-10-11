import { authenticate } from '../../middleware/authenticate.js'
import { employeeListController, referenceController, employeeDetailController, employeeCreateController, employeeUpdateController } from './employees.controller.js'
import { z } from 'zod'
import { domainController } from '../../shared/domain.js'

export async function employeeRoutes(app) {
  app.get('/api/employees/report', { preHandler: authenticate,
    handler: domainController({ access: 'hcga', unavailable: 'EMPLOYEE_REPORT_UNAVAILABLE',
      query: z.object({ dimension: z.enum(['company','department','division','position','education','gender','employment','location','ptkp','status']),
        group: z.string().min(1).max(200).optional(), page: z.coerce.number().int().min(1).max(10000).default(1),
        page_size: z.coerce.number().int().min(1).max(100).default(50) }).strict(),
      handler: async ({ client, query }) => (await client.query(
        'SELECT public.api_get_employee_dynamic_report($1::text,$2::text,$3::integer,$4::integer) AS result',
        [query.dimension, query.group ?? null, query.page, query.page_size])).rows[0]?.result }) })
  app.get('/api/employees', { preHandler: authenticate }, employeeListController)
  app.get('/api/employees/:id', { preHandler: authenticate }, employeeDetailController)
  app.post('/api/employees', { preHandler: authenticate }, employeeCreateController)
  app.patch('/api/employees/:id', { preHandler: authenticate }, employeeUpdateController)
  app.get('/api/reference/:kind', { preHandler: authenticate }, referenceController)
}
