import { call as defaultCall } from './inventory.repository.js'

const item = b => [b.item_type, b.item_type_other, b.item_name, b.brand, b.model, b.serial_number, b.specification, b.condition_current]

// The self route returns only the caller's own items and receipts, even when the
// caller is HCGA (the legacy workspace adds admin collections for HCGA).
export function selfInventory(workspace, employeeId) {
  const own = rows => (rows ?? []).filter(row => row.employee_id === undefined || row.employee_id === employeeId)
  return { admin: false, me: workspace?.me ?? null, employees: [], work_locations: [], assets: [], handovers: [],
    my_items: workspace?.my_items ?? [], receipts: own(workspace?.receipts), return_receipts: own(workspace?.return_receipts) }
}

export function inventoryService(call = defaultCall) {
  return {
    mine: async ({ client, viewer }) => selfInventory(await call(client, 'workspace'), viewer.employee_id),
    workspace: ({ client }) => call(client, 'workspace'),
    register: ({ client, body }) => call(client, 'register', [...item(body), body.work_location_id]),
    update: ({ client, params, body }) => call(client, 'update', [params.id, ...item(body), body.dxdiag_text]),
    delete: ({ client, params }) => call(client, 'delete', [params.id]),
    assign: ({ client, params, body }) => call(client, 'assign', [params.id, body.employee_id]),
    cancelAssignment: ({ client, params }) => call(client, 'cancelAssignment', [params.id]),
    createAssign: ({ client, body }) => call(client, 'createAssign', [body.employee_id, ...item(body), body.dxdiag_text]),
    receipt: ({ client, params }) => call(client, 'receipt', [params.employeeId]),
    return: ({ client, params, body }) => call(client, 'return', [params.id, body.return_condition, body.return_note, body.work_location_id]),
    writeOff: ({ client, params, body }) => call(client, 'writeOff', [params.id, body.reason, body.estimated_value]),
    verify: ({ client, params, body }) => call(client, 'verify', [params.id, body.note, body.dxdiag_text])
  }
}

export const inventory = inventoryService()
