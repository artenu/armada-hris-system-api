import { z } from 'zod'
import { routeTable, idParams, date, encodedFileName } from '../../shared/domain.js'
import { uploadRoute } from '../../shared/files.js'
import { LoginError } from '../auth/auth.service.js'
import { storage as defaultStorage } from '../../storage/storage.js'
import { regions } from '../profile/profile.workflow.js'
import { regionQuery } from '../profile/profile.schema.js'

// V17 HCGA "Profil Karyawan" (migration 028). Kept apart from the general
// Employee contracts: only this HCGA route reads/writes tax, BPJS and bank
// identity fields, exactly as the V17 EmployeeProfileEditor did.
const PHOTO_BUCKET = 'employee-photos'
const text = (max = 200) => z.string().max(max).nullable()
const digits = (max) => z.string().regex(/^\d*$/).max(max).nullable()
const optionalDate = date.nullable()
const payload = z.object({
  full_name: z.string().trim().min(1).max(200), company_id: z.uuid(), position_id: z.uuid(),
  work_location_id: z.uuid().nullable(), employment_type_id: z.uuid().nullable(), ptkp_code: z.enum(['TK/0', 'K/0', 'K/1', 'K/2', 'K/3']),
  join_date: optionalDate, work_email: z.email().max(254).nullable(), status: z.enum(['active', 'on_leave', 'inactive']),
  inactive_date: optionalDate, personal_email: z.email().max(254).nullable(), mobile_phone: text(40), birth_place: text(),
  birth_date: optionalDate, gender: z.enum(['male', 'female']).nullable(), marital_status: z.enum(['single', 'married', 'divorced']).nullable(),
  id_number: digits(16), npwp_number: digits(20), bpjs_health: digits(20), bpjs_employment: digits(20), bank_name: text(),
  bank_account_no: digits(40), bank_account_name: text(), address: text(1000), emergency_contact_name: text(),
  emergency_contact_phone: text(40), contract_start: optionalDate, contract_end: optionalDate
}).strict().refine(value => value.status !== 'inactive' || value.inactive_date !== null)
const code = z.string().max(20).nullable()
const address = z.object({ address_type: z.enum(['ktp', 'domicile']).optional(), street_address: z.string().max(1000).nullable(),
  province_code: code, city_code: code, district_code: code, village_code: code, postal_code: z.string().max(10).nullable(),
  same_as_ktp: z.boolean() }).strict()
const saveBody = z.object({ payload, ktp: address.nullable(), domicile: address.nullable() }).strict()
  // V17: deactivation may skip the address bundle; any other save requires both addresses.
  .refine(value => value.payload.status === 'inactive' || (value.ktp && value.domicile))
const photoTypes = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

export function employeeProfileRouteTable() {
  return [
    { method: 'GET', url: '/api/employees/:id/full-profile', access: 'hcga', params: idParams, handler: async ({ client, params }) =>
      ({ result: (await client.query('SELECT public.api_employee_full_profile($1::uuid) AS result', [params.id])).rows[0]?.result ?? null }) },
    { method: 'PUT', url: '/api/employees/:id/full-profile', access: 'hcga', params: idParams, body: saveBody, handler: async ({ client, params, body }) => {
      const result = body.payload.status === 'inactive'
        ? (await client.query('SELECT public.save_employee_full_profile($1::uuid,$2::jsonb) AS result', [params.id, JSON.stringify(body.payload)])).rows[0]?.result
        : (await client.query('SELECT public.save_employee_profile_bundle($1::uuid,$2::jsonb,$3::jsonb,$4::jsonb) AS result',
          [params.id, JSON.stringify(body.payload), JSON.stringify({ ...body.ktp, address_type: 'ktp' }), JSON.stringify({ ...body.domicile, address_type: 'domicile' })])).rows[0]?.result
      return { result: result ?? null }
    } },
    { method: 'PUT', url: '/api/employees/:id/hr-program-exclusion', access: 'hcga', params: idParams,
      body: z.object({ enabled: z.boolean(), reason: z.string().trim().max(1000).nullable() }).strict(),
      handler: async ({ client, params, body }) => ({ result: (await client.query('SELECT public.set_employee_hr_program_exclusion($1::uuid,$2::boolean,$3::text) AS result',
        [params.id, body.enabled, body.enabled ? body.reason : null])).rows[0]?.result ?? null }) },
    { method: 'GET', url: '/api/employees/regions', access: 'hcga', query: regionQuery, handler: async ({ client, query }) =>
      ({ items: (await client.query(regions[query.level], query.parent ? [query.parent] : [])).rows }) }
  ]
}

export async function employeeProfileRoutes(app, { storage = defaultStorage } = {}) {
  routeTable(app, employeeProfileRouteTable(), { unavailable: 'EMPLOYEE_UNAVAILABLE' })
  // Same object naming V17 used for HCGA uploads: <employee>/profile-<ms>.<ext>.
  uploadRoute(app, { url: '/api/employees/:id/photo', access: 'hcga', params: idParams, maxBytes: 3 * 1024 * 1024, unavailable: 'EMPLOYEE_UNAVAILABLE',
    headers: z.object({ 'x-file-name': encodedFileName.refine(name => !/[\\/]/.test(name)), 'x-file-type': z.enum(Object.keys(photoTypes)) }),
    handler: async ({ client, params, file, cleanup }) => {
      const path = `${params.id}/profile-${Date.now()}.${photoTypes[file.type]}`
      await storage.put(PHOTO_BUCKET, path, file.buffer)
      cleanup.push(() => storage.remove(PHOTO_BUCKET, path))
      const saved = (await client.query('SELECT public.api_set_employee_photo_path($1::uuid,$2::text) AS result', [params.id, path])).rows[0]?.result
      if (!saved) throw new LoginError(404, 'NOT_FOUND')
      return { path: saved }
    } })
}
