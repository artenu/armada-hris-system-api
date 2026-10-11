import { z } from 'zod'
import { routeTable } from '../../shared/domain.js'
import { operation } from '../../shared/ops.js'
import { LoginError } from '../auth/auth.service.js'

// V17 "Organisasi" master and "Penugasan". Every route names one fixed SQL
// function (migration 025); task functions scope rows by my_employee_id(),
// manager and organization writes re-check HCGA/Super Admin in SQL.
const op = (method, url, access, fn, args, extra = {}) => operation({ method, url, access, fn, args, ...extra })
const text = (key, max) => ({ values }) => {
  if (typeof values[key] !== 'string' || !values[key].trim() || values[key].length > max) throw new LoginError(400, 'INVALID_REQUEST')
}
const note = ({ values }) => { if (values.note != null && values.note.length > 2000) throw new LoginError(400, 'INVALID_REQUEST') }

export const taskRouteTable = [
  op('GET', '/api/organization', 'view', 'api_organization_master'),
  { method: 'POST', url: '/api/organization/units', access: 'superAdmin',
    body: z.object({ kind: z.enum(['department', 'division', 'position']), parent_id: z.uuid(),
      code: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(200),
      grade_id: z.uuid().nullable().optional().transform(value => value ?? null) }).strict(),
    handler: async ({ client, body }) => ({ result: (await client.query(
      'SELECT public.api_create_organization_unit($1::text,$2::uuid,$3::text,$4::text,$5::uuid) AS result',
      [body.kind, body.parent_id, body.code, body.name, body.kind === 'position' ? body.grade_id : null])).rows[0]?.result ?? null }) },
  op('PUT', '/api/organization/employees/:id/manager', 'hcga', 'set_employee_manager', 'p_employee_id:uuid@id,p_manager_id:uuid'),
  op('GET', '/api/me/tasks', 'member', 'get_my_task_workspace'),
  op('POST', '/api/me/tasks', 'self', 'create_employee_task', 'p_assignee_id:uuid,p_title:text,p_description:text,p_priority:text,p_due_at:timestamptz',
    { guard: input => { text('title', 300)(input); text('description', 5000)(input)
      if (!input.values.assignee_id || !['low', 'normal', 'high', 'urgent'].includes(input.values.priority)) throw new LoginError(400, 'INVALID_REQUEST') } }),
  op('POST', '/api/me/tasks/:id/progress', 'self', 'update_my_task', 'p_task_id:uuid@id,p_status:text,p_progress:integer,p_note:text',
    { guard: input => { note(input); const { status, progress } = input.values
      if (!['read', 'in_progress', 'review', 'blocked'].includes(status) || !Number.isInteger(progress) || progress < 0 || progress > 100) throw new LoginError(400, 'INVALID_REQUEST') } }),
  op('POST', '/api/me/tasks/:id/review', 'self', 'review_employee_task', 'p_task_id:uuid@id,p_accept:boolean,p_note:text',
    { guard: input => { note(input); if (typeof input.values.accept !== 'boolean') throw new LoginError(400, 'INVALID_REQUEST') } }),
  op('POST', '/api/me/tasks/:id/cross-approval', 'member', 'approve_cross_division_task', 'p_task_id:uuid@id,p_approve:boolean,p_note:text',
    { guard: input => { note(input); if (typeof input.values.approve !== 'boolean') throw new LoginError(400, 'INVALID_REQUEST') } })
]

export async function taskRoutes(app) {
  routeTable(app, taskRouteTable, { unavailable: 'TASKS_UNAVAILABLE' })
}
