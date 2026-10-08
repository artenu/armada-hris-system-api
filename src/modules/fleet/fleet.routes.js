import { z } from 'zod'
import { routeTable, idParams, encodedFileName } from '../../shared/domain.js'
import { operation } from '../../shared/ops.js'
import { uploadRoute, signedFileUrl, contentTypeFor } from '../../shared/files.js'
import { LoginError } from '../auth/auth.service.js'
import { storage as defaultStorage, safeFileName, assertObjectPath } from '../../storage/storage.js'

const BUCKET = 'fleet-asset-docs'
const fileTypes = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
const documentHeaders = z.object({
  'x-file-name': encodedFileName.refine(name => !/[\\/]/.test(name) && Object.hasOwn(fileTypes, name.split('.').pop()?.toLowerCase())),
  'x-file-type': z.string().min(1).max(100)
}).superRefine((value, ctx) => {
  if (fileTypes[value['x-file-name'].split('.').pop()?.toLowerCase()] !== value['x-file-type'])
    ctx.addIssue({ code: 'custom', path: ['x-file-type'], message: 'MIME does not match file extension' })
})
const op = (method, url, access, fn, args, extra = {}) => operation({ method, url, access, fn, args, ...extra })
const base = '/api/fleet'

// Asset documents may only reference objects uploaded for the same owner.
function documentFileGuard({ values }) {
  const doc = values.doc
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw new LoginError(400, 'INVALID_REQUEST')
  if (doc.file_path === undefined || doc.file_path === null) return
  try { assertObjectPath(BUCKET, doc.file_path) } catch { throw new LoginError(400, 'INVALID_REQUEST') }
  if (typeof doc.owner_type !== 'string' || typeof doc.owner_id !== 'string' || !doc.file_path.startsWith(`${doc.owner_type}/${doc.owner_id}/`)) throw new LoginError(400, 'INVALID_REQUEST')
}

// Access mirrors the legacy SQL guards: fleetView = fleet_can_view() (HCGA,
// FULL fleet grant, director); fleetEdit = fleet_is_editor(); access grants and
// KPI evidence are HCGA-only. Every function repeats its own check.
export const fleetRouteTable = [
  op('GET', '/api/me/fleet-access', 'member', 'get_my_fleet_access', ''),
  op('GET', base + '/workspace', 'fleetView', 'get_fleet_workspace', ''),
  op('GET', base + '/employee-options', 'fleetView', 'p3_fleet_employee_options', ''),
  op('GET', base + '/documents', 'fleetView', 'list_fleet_asset_documents', 'p_owner_type:text,p_owner_id:uuid'),
  op('GET', base + '/damage-types', 'fleetView', 'list_fleet_damage_types', ''),
  op('GET', base + '/service-workspace', 'fleetView', 'get_fleet_service_workspace', 'p_unit_id:uuid,p_date_from:date,p_date_to:date'),
  op('GET', base + '/tire-workspace', 'fleetView', 'get_fleet_tire_workspace', 'p_unit_id:uuid'),
  op('GET', base + '/service-dashboard', 'fleetView', 'get_fleet_service_dashboard_monthly', 'p_year:integer'),
  op('GET', base + '/service-cards', 'fleetView', 'get_fleet_service_cards', ''),
  op('GET', base + '/repair-time-estimates', 'fleetView', 'list_fleet_repair_time_estimates', ''),
  op('GET', base + '/repair-calendar', 'fleetView', 'get_fleet_repair_calendar', 'p_date_from:date,p_date_to:date'),
  op('GET', base + '/inspection-schedule', 'fleetView', 'get_fleet_inspection_schedule', 'p_date_from:date,p_date_to:date'),
  op('GET', base + '/mechanics', 'fleetView', 'list_fleet_mechanics', 'p_position_filter:text'),
  op('GET', base + '/inspection-forms', 'fleetView', 'list_fleet_inspection_forms', 'p_unit_id:uuid,p_date_from:date,p_date_to:date,p_status:text'),
  op('GET', base + '/inspection-forms/:id', 'fleetView', 'get_fleet_inspection_form', 'p_id:uuid@id'),
  op('GET', base + '/inspection-cycle-checklist', 'fleetView', 'get_fleet_inspection_cycle_checklist', 'p_cycle_offset:integer'),
  op('GET', base + '/tires/:id/history', 'fleetView', 'get_fleet_tire_history', 'p_tire_id:uuid@id'),

  op('GET', base + '/access-grants', 'hcga', 'list_fleet_access_grants', ''),
  op('PUT', base + '/access-grants/:id', 'hcga', 'set_fleet_access_grant', 'p_employee_id:uuid@id,p_grant:boolean'),
  op('GET', base + '/employees/:id/kpi-items', 'hcga', 'list_employee_active_kpi_items', 'p_employee_id:uuid@id'),
  op('POST', base + '/service-orders/:id/kpi-evidence', 'hcga', 'record_service_kpi_evidence', 'p_service_order_id:uuid@id,p_target_item_id:uuid'),

  op('POST', base + '/units', 'fleetEdit', 'save_fleet_unit', 'p_id:uuid=null,p_unit:jsonb'),
  op('PUT', base + '/units/:id', 'fleetEdit', 'save_fleet_unit', 'p_id:uuid@id,p_unit:jsonb'),
  op('PUT', base + '/units/:id/status', 'fleetEdit', 'set_fleet_unit_status', 'p_id:uuid@id,p_status:text'),
  op('DELETE', base + '/units/:id', 'fleetEdit', 'delete_fleet_unit', 'p_id:uuid@id'),
  op('POST', base + '/units/:id/release-assignment', 'fleetEdit', 'p3_release_unit_assignment', 'p_unit_id:uuid@id'),
  op('POST', base + '/drivers', 'fleetEdit', 'save_fleet_driver', 'p_id:uuid=null,p_driver:jsonb,p_guarantor:jsonb'),
  op('PUT', base + '/drivers/:id', 'fleetEdit', 'save_fleet_driver', 'p_id:uuid@id,p_driver:jsonb,p_guarantor:jsonb'),
  op('PUT', base + '/drivers/:id/status', 'fleetEdit', 'set_fleet_driver_status', 'p_id:uuid@id,p_status:text'),
  op('DELETE', base + '/drivers/:id', 'fleetEdit', 'delete_fleet_driver', 'p_id:uuid@id'),
  op('POST', base + '/assignments', 'fleetEdit', 'assign_unit_to_driver', 'p_unit_id:uuid,p_driver_id:uuid,p_notes:text'),
  op('POST', base + '/inspection-period-units', 'fleetEdit', 'set_fleet_inspection_period_units', 'p_cycle_start:date,p_include_unit_ids:uuid[]'),
  op('POST', base + '/inspection-schedule', 'fleetEdit', 'save_fleet_inspection_schedule', 'p_id:uuid=null,p_item:jsonb'),
  op('PUT', base + '/inspection-schedule/:id', 'fleetEdit', 'save_fleet_inspection_schedule', 'p_id:uuid@id,p_item:jsonb'),
  op('POST', base + '/inspection-forms', 'fleetEdit', 'start_fleet_inspection_form', 'p_schedule_id:uuid,p_unit_id:uuid'),
  op('PUT', base + '/inspection-forms/:id', 'fleetEdit', 'save_fleet_inspection_form',
    'p_id:uuid@id,p_form:jsonb,p_results:jsonb,p_tire_readings:jsonb,p_battery_readings:jsonb,p_findings:jsonb,p_submit:boolean', { bodyLimit: 2 * 1024 * 1024 }),
  op('POST', base + '/findings/:id/repair', 'fleetEdit', 'start_repair_from_finding', 'p_finding_id:uuid@id'),
  op('POST', base + '/service-orders', 'fleetEdit', 'save_fleet_service_order', 'p_id:uuid=null,p_order:jsonb,p_parts:jsonb,p_mechanics:jsonb'),
  op('PUT', base + '/service-orders/:id', 'fleetEdit', 'save_fleet_service_order', 'p_id:uuid@id,p_order:jsonb,p_parts:jsonb,p_mechanics:jsonb'),
  op('DELETE', base + '/service-orders/:id', 'fleetEdit', 'delete_fleet_service_order', 'p_id:uuid@id'),
  op('POST', base + '/service-orders/:id/start', 'fleetEdit', 'start_fleet_service_repair', 'p_id:uuid@id'),
  op('POST', base + '/service-orders/:id/finish', 'fleetEdit', 'finish_fleet_service_repair', 'p_id:uuid@id'),
  op('POST', base + '/tires', 'fleetEdit', 'save_fleet_tire', 'p_id:uuid=null,p_tire:jsonb'),
  op('PUT', base + '/tires/:id', 'fleetEdit', 'save_fleet_tire', 'p_id:uuid@id,p_tire:jsonb'),
  op('POST', base + '/tire-events', 'fleetEdit', 'record_tire_event', 'p_event:jsonb'),
  op('POST', base + '/tire-inspections', 'fleetEdit', 'add_tire_inspection', 'p_inspection:jsonb'),
  op('POST', base + '/documents', 'fleetEdit', 'save_fleet_asset_document', 'p_id:uuid=null,p_doc:jsonb', { guard: documentFileGuard }),
  op('PUT', base + '/documents/:id', 'fleetEdit', 'save_fleet_asset_document', 'p_id:uuid@id,p_doc:jsonb', { guard: documentFileGuard }),
  op('DELETE', base + '/documents/:id', 'fleetEdit', 'delete_fleet_asset_document', 'p_id:uuid@id'),
  { method: 'POST', url: base + '/documents/:id/link', access: 'fleetView', params: idParams, body: z.object({ download: z.boolean().optional() }).strict(),
    handler: async ({ client, params, body, request }) => {
      const { rows } = await client.query('SELECT public.p3_fleet_document_file($1::uuid) AS result', [params.id])
      const file = rows[0].result
      return signedFileUrl(request, { bucket: BUCKET, path: file.file_path, fileName: file.file_name || file.file_path.split('/').pop(),
        contentType: contentTypeFor(file.file_path), ttlSeconds: 300, download: body.download === true })
    } }
]

const uploadParams = z.object({ ownerType: z.enum(['UNIT', 'DRIVER', 'ASSET']), ownerId: z.uuid() }).strict()
export function fleetUpload(storage = defaultStorage, now = () => Date.now()) {
  return async ({ params, file, cleanup }) => {
    const path = `${params.ownerType}/${params.ownerId}/${now()}_${safeFileName(file.name)}`
    await storage.put(BUCKET, path, file.buffer)
    cleanup.push(() => storage.remove(BUCKET, path))
    return { path, file_name: file.name }
  }
}

export async function fleetRoutes(app) {
  routeTable(app, fleetRouteTable, { unavailable: 'FLEET_UNAVAILABLE' })
  uploadRoute(app, { url: base + '/documents/files/:ownerType/:ownerId', access: 'fleetEdit', params: uploadParams,
    headers: documentHeaders,
    maxBytes: 25 * 1024 * 1024, handler: fleetUpload(), unavailable: 'FLEET_UNAVAILABLE' })
}
