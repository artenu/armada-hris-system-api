import { routeTable, idParams } from '../../shared/domain.js'
import { inventory as service } from './inventory.service.js'
import * as s from './inventory.schema.js'

// Lifecycle administration is HCGA-only; employees read and verify their own
// handovers. Permissions are not broadened beyond the legacy SQL checks.
export const inventoryRouteTable = [
  { method: 'GET', url: '/api/me/inventory', access: 'self', handler: service.mine },
  { method: 'POST', url: '/api/me/inventory/handovers/:id/verify', access: 'self', params: idParams, body: s.verifySchema, bodyLimit: 4 * 1024 * 1024, handler: service.verify },
  { method: 'GET', url: '/api/inventory/workspace', access: 'hcga', handler: service.workspace },
  { method: 'POST', url: '/api/inventory/assets', access: 'hcga', body: s.registerSchema, handler: service.register },
  { method: 'PUT', url: '/api/inventory/assets/:id', access: 'hcga', params: idParams, body: s.updateSchema, bodyLimit: 4 * 1024 * 1024, handler: service.update },
  { method: 'DELETE', url: '/api/inventory/assets/:id', access: 'hcga', params: idParams, handler: service.delete },
  { method: 'POST', url: '/api/inventory/assets/:id/assign', access: 'hcga', params: idParams, body: s.assignSchema, handler: service.assign },
  { method: 'POST', url: '/api/inventory/assets/:id/cancel-assignment', access: 'hcga', params: idParams, handler: service.cancelAssignment },
  { method: 'POST', url: '/api/inventory/assets/:id/return', access: 'hcga', params: idParams, body: s.returnSchema, handler: service.return },
  { method: 'POST', url: '/api/inventory/assets/:id/write-off', access: 'hcga', params: idParams, body: s.writeOffSchema, handler: service.writeOff },
  { method: 'POST', url: '/api/inventory/assignments', access: 'hcga', body: s.createAssignSchema, bodyLimit: 4 * 1024 * 1024, handler: service.createAssign },
  { method: 'POST', url: '/api/inventory/employees/:employeeId/receipts', access: 'hcga', params: s.employeeParams, handler: service.receipt }
]

export async function inventoryRoutes(app) {
  routeTable(app, inventoryRouteTable, { unavailable: 'INVENTORY_UNAVAILABLE' })
}
