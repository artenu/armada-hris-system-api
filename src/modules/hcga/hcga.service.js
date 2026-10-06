import { call as defaultCall } from './hcga.repository.js'

const instructionValues = (id, b) => [id, b.instruction_date, b.instruction_text, b.priority,
  b.pic_employee_id, b.target_date, b.instructed_by_employee_id]
const draftValues = (id, b) => [id, b.kind, b.note_date, b.receiver1_employee_id, b.receiver1_name,
  b.receiver1_role_or_org, b.receiver2_employee_id, b.receiver2_name, b.receiver2_role_or_org, JSON.stringify(b.items)]

export function hcgaService(call = defaultCall) {
  return {
    workWorkspace: ({ client }) => call(client, 'workWorkspace'),
    employeeOptions: async ({ client }) => ({ items: await call(client, 'employeeOptions') }),
    createWorkInstruction: async ({ client, body }) => ({ id: await call(client, 'saveWorkInstruction', instructionValues(null, body)) }),
    updateWorkInstruction: async ({ client, params, body }) => ({ id: await call(client, 'saveWorkInstruction', instructionValues(params.id, body)) }),
    addWorkStatus: async ({ client, params, body }) => ({ id: await call(client, 'addWorkStatus', [params.id, body.status, body.status_date, body.note]) }),
    deleteWorkInstruction: ({ client, params }) => call(client, 'deleteWorkInstruction', [params.id]),
    handoverWorkspace: ({ client }) => call(client, 'handoverWorkspace'),
    myHandoverWorkspace: ({ client }) => call(client, 'myHandoverWorkspace'),
    createHandoverDraft: async ({ client, body }) => ({ id: await call(client, 'saveHandoverDraft', draftValues(null, body)) }),
    updateHandoverDraft: async ({ client, params, body }) => ({ id: await call(client, 'saveHandoverDraft', draftValues(params.id, body)) }),
    finalizeHandover: async ({ client, params }) => ({ note_number: await call(client, 'finalizeHandover', [params.id]) }),
    cancelHandover: ({ client, params, body }) => call(client, 'cancelHandover', [params.id, body.reason]),
    deleteHandover: ({ client, params }) => call(client, 'deleteHandover', [params.id])
  }
}

export const hcga = hcgaService()
