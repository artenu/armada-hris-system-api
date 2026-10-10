import { authenticate } from '../../middleware/authenticate.js'
import { profileController } from './profile.controller.js'
import { registerProfileWorkflow } from './profile.workflow.js'

export async function profileRoutes(app) {
  app.get('/api/me/profile', { preHandler: authenticate }, profileController)
  registerProfileWorkflow(app)
}
