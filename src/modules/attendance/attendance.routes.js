import { authenticate } from '../../middleware/authenticate.js'
import { attendanceController } from './attendance.controller.js'
import { todaySchema, historySchema, punchSchema } from './attendance.schema.js'

export async function attendanceRoutes(app) {
  for (const action of ['today', 'history', 'check-in', 'check-out']) {
    app.route({ method: action.startsWith('check-') ? 'POST' : 'GET',
      url: '/api/me/attendance/' + action, preHandler: authenticate,
      handler: attendanceController(action, action === 'today' ? todaySchema : action === 'history' ? historySchema : punchSchema) })
  }
}
