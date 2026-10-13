import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'
import cors from '@fastify/cors'

import { healthRoutes } from './modules/health/health.routes.js'
import { authRoutes } from './modules/auth/auth.routes.js'
import { profileRoutes } from './modules/profile/profile.routes.js'
import { employeeRoutes } from './modules/employees/employees.routes.js'
import { employeeProfileRoutes } from './modules/employees/employeeProfile.routes.js'
import { attendanceRoutes } from './modules/attendance/attendance.routes.js'
import { attendanceAdminRoutes } from './modules/attendance/attendanceAdmin.routes.js'
import { operationsRoutes } from './modules/operations/operations.routes.js'
import { recruitmentRoutes } from './modules/recruitment/recruitment.routes.js'
import { hcgaRoutes } from './modules/hcga/hcga.routes.js'
import { inventoryRoutes } from './modules/inventory/inventory.routes.js'
import { trainingRoutes } from './modules/training/training.routes.js'
import { travelRoutes } from './modules/travel/travel.routes.js'
import { fleetRoutes } from './modules/fleet/fleet.routes.js'
import { officeVehicleRoutes } from './modules/office-vehicle/officeVehicle.routes.js'
import { kpiRoutes } from './modules/kpi/kpi.routes.js'
import { assessmentRoutes } from './modules/assessment/assessment.routes.js'
import { payrollRoutes } from './modules/payroll/payroll.routes.js'
import { depositRoutes } from './modules/deposits/deposits.routes.js'
import { dashboardRoutes } from './modules/dashboard/dashboard.routes.js'
import { accountRoutes } from './modules/accounts/accounts.routes.js'
import { taskRoutes } from './modules/tasks/tasks.routes.js'
import { announcementRoutes } from './modules/announcements/announcements.routes.js'
import { essRoutes } from './modules/ess/ess.routes.js'
import { storageRoutes } from './storage/storage.routes.js'
import { pool } from './database/pool.js'
import { env } from './config/env.js'

export const AUTH_LOG_REDACTIONS = [
  'req.headers.authorization', 'req.headers.cookie', 'res.headers.set-cookie',
  'password', 'new_password', 'encrypted_password', 'passwordHash', 'token_hash',
  'pin', 'current_pin', 'new_pin', 'p_pin', 'p_current_pin', 'p_new_pin',
  'token', 'accessToken', 'refreshToken', 'access_token', 'refresh_token'
]

export const trustApprovedProxy = trustedProxyIps =>
  (address, hop) => hop === 0 && trustedProxyIps.includes(address)

export function buildApp({ trustedProxyIps = env.TRUSTED_PROXY_IPS } = {}) {
  const app = Fastify({
    // Only the immediate, explicitly configured proxy may supply a client IP.
    trustProxy: trustApprovedProxy(trustedProxyIps),
    logger: {
      redact: AUTH_LOG_REDACTIONS,
      serializers: {
        req: (request) => ({ method: request.method })
      }
    }
  })

  app.register(cookie)
  app.register(cors, {
    origin: env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']
  })
  if (env.JWT_ACCESS_SECRET) {
    app.register(jwt, { secret: env.JWT_ACCESS_SECRET })
  }
  app.register(rateLimit, { global: false })
  app.register(healthRoutes)
  app.register(authRoutes)
  app.register(profileRoutes)
  app.register(employeeRoutes)
  app.register(employeeProfileRoutes)
  app.register(attendanceRoutes)
  app.register(attendanceAdminRoutes)
  app.register(operationsRoutes)
  app.register(recruitmentRoutes)
  app.register(hcgaRoutes)
  app.register(inventoryRoutes)
  app.register(trainingRoutes)
  app.register(travelRoutes)
  app.register(fleetRoutes)
  app.register(officeVehicleRoutes)
  app.register(kpiRoutes)
  app.register(assessmentRoutes)
  app.register(payrollRoutes)
  app.register(depositRoutes)
  app.register(dashboardRoutes)
  app.register(accountRoutes)
  app.register(taskRoutes)
  app.register(announcementRoutes)
  app.register(essRoutes)
  app.register(storageRoutes)

  app.addHook('onClose', async () => {
    await pool.end()
  })

  return app
}
