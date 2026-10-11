import { z } from 'zod'
import { routeTable } from '../../shared/domain.js'
import { profileDraft, profileReview, regionQuery } from './profile.schema.js'

const id = z.object({ id: z.uuid() }).strict()
const read = async client => (await client.query('SELECT public.api_get_my_profile_edit() AS result')).rows[0]?.result

export const regions = {
  provinces: 'SELECT code, name FROM public.indonesia_provinces WHERE is_active = true ORDER BY name',
  cities: 'SELECT code, name FROM public.indonesia_cities WHERE is_active = true AND province_code = $1 ORDER BY name',
  districts: 'SELECT code, name FROM public.indonesia_districts WHERE is_active = true AND city_code = $1 ORDER BY name',
  villages: 'SELECT code, name, postal_code FROM public.indonesia_villages WHERE is_active = true AND district_code = $1 ORDER BY name'
}

export const profileWorkflowRoutes = [
  { method: 'GET', url: '/api/me/profile/edit', access: 'self', handler: async ({ client }) => ({ data: await read(client) }) },
  { method: 'GET', url: '/api/me/profile/regions', access: 'self', query: regionQuery,
    handler: async ({ client, query }) => ({ items: (await client.query(regions[query.level], query.parent ? [query.parent] : [])).rows }) },
  { method: 'PUT', url: '/api/me/profile/draft', access: 'self', body: profileDraft,
    handler: async ({ client, body }) => {
      await client.query('SELECT public.save_my_employee_profile($1::jsonb)', [JSON.stringify(body.employee)])
      await client.query('SELECT public.save_my_employee_addresses_draft($1::jsonb,$2::jsonb)', [JSON.stringify(body.ktp), JSON.stringify(body.domicile)])
      return { data: await read(client) }
    } },
  { method: 'POST', url: '/api/me/profile/submit', access: 'self', handler: async ({ client }) => {
    const result = (await client.query('SELECT public.submit_my_profile_for_verification() AS result')).rows[0]?.result
    return { status: result?.status ?? 'submitted' }
  } },
  { method: 'GET', url: '/api/profile-reviews', access: 'hcga', handler: async ({ client }) => {
    const rows = (await client.query('SELECT public.get_profile_review_inbox() AS result')).rows[0]?.result ?? []
    return { items: rows.map(row => ({
      employee_id: row.employee_id, employee_no: row.employee_no, full_name: row.full_name,
      position: row.position, company: row.company, status: row.profile_status,
      missing_fields: row.missing_fields, employee_submitted_at: row.employee_submitted_at,
      verification_note: row.verification_note, personal_email: row.personal_email,
      mobile_phone: row.mobile_phone, id_number: row.id_number, npwp_number: row.npwp_number,
      bpjs_health: row.bpjs_health, bpjs_employment: row.bpjs_employment,
      bank_account_no: row.bank_account_no
    })) }
  } },
  { method: 'POST', url: '/api/profile-reviews/:id/decision', access: 'hcga', params: id, body: profileReview,
    handler: async ({ client, params, body }) => {
      const result = (await client.query('SELECT public.review_employee_profile($1::uuid,$2::text,$3::jsonb,$4::text) AS result',
        [params.id, body.result, JSON.stringify(body.missing_fields), body.note])).rows[0]?.result
      return { employee_id: params.id, status: result?.status ?? body.result }
    } }
]

export function registerProfileWorkflow(app) {
  routeTable(app, profileWorkflowRoutes, { unavailable: 'PROFILE_UNAVAILABLE' })
}
