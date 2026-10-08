import { z } from 'zod'
import { routeTable, encodedFileName } from '../../shared/domain.js'
import { operation } from '../../shared/ops.js'
import { uploadRoute, signedFileUrl } from '../../shared/files.js'
import { LoginError } from '../auth/auth.service.js'
import { storage as defaultStorage, safeFileName, assertObjectPath } from '../../storage/storage.js'

const BUCKET = 'office-vehicle-photos'
const op = (method, url, access, fn, args, extra = {}) => operation({ method, url, access, fn, args, ...extra })
const base = '/api/office-vehicles'
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const SIDES = ['depan', 'belakang', 'kiri', 'kanan']
// Legacy object layout: <vehicle>/{pakai|kembali|bbm|body/<stage>/<side>}/<ms>_<name>.
const usagePhoto = new RegExp(`^(${uuid})/(pakai|kembali|bbm|body/(pakai|kembali)/(depan|belakang|kiri|kanan))/[A-Za-z0-9][A-Za-z0-9._-]*$`)

// Photo references inside the usage payloads (checklist item photos, body
// sides, fuel receipt) must be objects stored under the same vehicle's folder.
export function usagePhotoPaths(values) {
  const paths = []
  for (const item of Array.isArray(values.checklist) ? values.checklist : []) {
    for (const photo of Array.isArray(item?.photos) ? item.photos : []) paths.push(photo)
  }
  const body = values.body_photos
  if (body && typeof body === 'object' && !Array.isArray(body)) for (const side of Object.values(body)) if (side?.photo) paths.push(side.photo)
  if (values.fuel_purchase_photo) paths.push(values.fuel_purchase_photo)
  return paths
}
function assertVehiclePhotos(values, vehicleId) {
  for (const path of usagePhotoPaths(values)) {
    const match = typeof path === 'string' ? usagePhoto.exec(path) : null
    if (!match || match[1] !== vehicleId) throw new LoginError(400, 'INVALID_REQUEST')
  }
}
const startGuard = ({ params, values }) => assertVehiclePhotos(values, params.id)
const endGuard = async ({ client, params, values }) => {
  const { rows } = await client.query('SELECT public.p3_office_usage_vehicle($1::uuid) AS result', [params.id])
  assertVehiclePhotos(values, rows[0].result)
}
const stnkGuard = ({ values }) => {
  if (values.stnk_photo === null) return
  try { assertObjectPath(BUCKET, values.stnk_photo) } catch { throw new LoginError(400, 'INVALID_REQUEST') }
  if (!values.stnk_photo.startsWith('stnk/')) throw new LoginError(400, 'INVALID_REQUEST')
}
const vehicleArgs = 'p_plate_number:text,p_brand_model:text,p_vehicle_year:integer,p_color:text,p_status:text,p_current_km:numeric,p_current_fuel_level:integer,p_notes:text,p_stnk_number:text,p_stnk_expiry:date,p_stnk_photo:text'

// Employees use vehicles for themselves; HCGA manages vehicles/oil changes and
// may record usage for others; HCGA/director read recaps. SQL repeats checks.
export const officeVehicleRouteTable = [
  op('GET', base + '/workspace', 'member', 'get_office_vehicle_workspace', ''),
  op('GET', base + '/employee-options', 'hcga', 'list_office_vehicle_employee_options', ''),
  op('POST', base, 'hcga', 'save_office_vehicle', 'p_id:uuid=null,' + vehicleArgs, { guard: stnkGuard }),
  op('PUT', base + '/:id', 'hcga', 'save_office_vehicle', 'p_id:uuid@id,' + vehicleArgs, { guard: stnkGuard }),
  op('GET', base + '/:id/notes', 'hcga', 'p3_office_vehicle_notes', 'p_id:uuid@id'),
  op('GET', base + '/:id/oil-changes', 'view', 'p3_office_oil_history', 'p_vehicle_id:uuid@id'),
  op('POST', base + '/:id/oil-changes', 'hcga', 'record_office_vehicle_oil_change', 'p_vehicle_id:uuid@id,p_changed_at:date,p_km_at_change:numeric,p_note:text'),
  op('PUT', base + '/oil-changes/:id', 'hcga', 'update_office_vehicle_oil_change', 'p_change_id:uuid@id,p_changed_at:date,p_km_at_change:numeric,p_note:text'),
  op('GET', base + '/history', 'member', 'get_office_vehicle_history', 'p_only_mine:boolean,p_year:integer,p_month:integer'),
  op('GET', base + '/recap', 'view', 'get_office_vehicle_monthly_recap', 'p_year:integer,p_month:integer'),
  op('GET', base + '/usage-batch', 'view', 'get_office_vehicle_usage_detail_batch', 'p_year:integer,p_month:integer'),
  op('GET', base + '/usages/:id', 'member', 'get_office_vehicle_usage_detail', 'p_usage_id:uuid@id'),
  op('POST', base + '/:id/usages', 'member', 'start_office_vehicle_usage',
    'p_vehicle_id:uuid@id,p_purpose:text,p_fuel_start:integer,p_tire_psi:jsonb,p_checklist:jsonb,p_employee_id:uuid,p_body_photos:jsonb', { guard: startGuard }),
  op('POST', base + '/usages/:id/end', 'member', 'end_office_vehicle_usage',
    'p_usage_id:uuid@id,p_km_end:numeric,p_fuel_end:integer,p_tire_psi:jsonb,p_checklist:jsonb,p_fuel_purchased:boolean,p_fuel_purchase_amount:numeric,p_fuel_purchase_photo:text,p_body_photos:jsonb', { guard: endGuard }),
  { method: 'POST', url: base + '/photos/link', access: 'member', body: z.object({ path: z.string().min(1).max(500) }).strict(),
    handler: async ({ client, body, request }) => {
      try { assertObjectPath(BUCKET, body.path) } catch { throw new LoginError(400, 'INVALID_REQUEST') }
      const { rows } = await client.query('SELECT public.p3_office_photo_access($1::text) AS result', [body.path])
      if (rows[0].result !== true) throw new LoginError(404, 'NOT_FOUND')
      const extension = /\.([a-z0-9]+)$/i.exec(body.path)?.[1]?.toLowerCase()
      const contentType = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', pdf: 'application/pdf' }[extension] ?? null
      return signedFileUrl(request, { bucket: BUCKET, path: body.path, fileName: body.path.split('/').pop(), contentType, ttlSeconds: 300 })
    } }
]

const photoHeaders = z.object({ 'x-file-name': encodedFileName.refine(name => !/[\\/]/.test(name) && /\.(jpe?g|png|gif|webp|bmp|heic|heif|pdf)$/i.test(name)),
  'x-file-type': z.string().regex(/^(image\/(jpeg|png|gif|webp|bmp|heic|heif)|application\/pdf)$/i) })
const folders = ['pakai', 'kembali', 'bbm', ...['pakai', 'kembali'].flatMap(stage => SIDES.map(side => `body.${stage}.${side}`))]
export function officeUpload({ stnk }, storage = defaultStorage, now = () => Date.now()) {
  return async ({ client, params, file, cleanup, request }) => {
    const { rows } = await client.query('SELECT public.p3_office_upload_allowed($1::uuid,$2::boolean) AS result', [stnk ? null : params.id, stnk])
    if (rows[0].result !== true) throw new LoginError(403, 'FORBIDDEN')
    const folder = stnk ? `stnk/${params.key}` : `${params.id}/${params.folder.split('.').join('/')}`
    const path = `${folder}/${now()}_${safeFileName(file.name)}`
    await storage.put(BUCKET, path, file.buffer)
    cleanup.push(() => storage.remove(BUCKET, path))
    // Short-lived preview for the uploader (drafts are not yet referenced by a
    // usage); persisted photos are opened through /photos/link.
    return { path, ...signedFileUrl(request, { bucket: BUCKET, path, fileName: file.name, contentType: file.type, ttlSeconds: 300 }) }
  }
}

export async function officeVehicleRoutes(app) {
  routeTable(app, officeVehicleRouteTable, { unavailable: 'OFFICE_VEHICLE_UNAVAILABLE' })
  uploadRoute(app, { url: base + '/:id/photos/:folder', access: 'member', headers: photoHeaders, maxBytes: 15 * 1024 * 1024,
    params: z.object({ id: z.uuid(), folder: z.enum(folders) }).strict(), handler: officeUpload({ stnk: false }), unavailable: 'OFFICE_VEHICLE_UNAVAILABLE' })
  uploadRoute(app, { url: base + '/stnk/:key/photos', access: 'hcga', headers: photoHeaders, maxBytes: 15 * 1024 * 1024,
    params: z.object({ key: z.union([z.uuid(), z.string().regex(/^baru-\d{10,16}$/)]) }).strict(), handler: officeUpload({ stnk: true }), unavailable: 'OFFICE_VEHICLE_UNAVAILABLE' })
}
