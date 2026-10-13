import { authenticate } from '../../middleware/authenticate.js'
import { loginController, meController, refreshController, logoutController, changeRequiredPasswordController, changeOwnPasswordController } from './auth.controller.js'
import { createLoginLimiter } from './login-rate-limit.js'

export async function authRoutes(app) {
  app.decorateRequest('authUserId', null)
  app.post('/api/auth/login', {
    preValidation: createLoginLimiter()
  }, loginController)
  app.get('/api/auth/me', { preHandler: authenticate }, meController)
  app.post('/api/auth/refresh', refreshController)
  app.post('/api/auth/logout', logoutController)
  app.post('/api/auth/change-required-password', {
    preHandler: authenticate
  }, changeRequiredPasswordController)
  app.post('/api/auth/change-password', {
    preHandler: authenticate, config: { rateLimit: { max: 5, timeWindow: '1 minute' } }
  }, changeOwnPasswordController)
}
