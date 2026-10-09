import { authenticate } from '../../middleware/authenticate.js'
import { employeeListController, referenceController, employeeDetailController, employeeCreateController, employeeUpdateController } from './employees.controller.js'

export async function employeeRoutes(app) {
  app.get('/api/employees', { preHandler: authenticate }, employeeListController)
  app.get('/api/employees/:id', { preHandler: authenticate }, employeeDetailController)
  app.post('/api/employees', { preHandler: authenticate }, employeeCreateController)
  app.patch('/api/employees/:id', { preHandler: authenticate }, employeeUpdateController)
  app.get('/api/reference/:kind', { preHandler: authenticate }, referenceController)
}
