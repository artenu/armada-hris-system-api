import { authenticate } from '../../middleware/authenticate.js'
import { employeeListController, referenceController } from './employees.controller.js'

export async function employeeRoutes(app) {
  app.get('/api/employees', { preHandler: authenticate }, employeeListController)
  app.get('/api/reference/:kind', { preHandler: authenticate }, referenceController)
}
