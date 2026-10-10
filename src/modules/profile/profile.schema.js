import { z } from 'zod'

const short = z.string().trim().max(254).nullable()
const digits = z.string().regex(/^\d*$/).max(40).nullable()
const address = z.object({
  street_address: z.string().trim().max(500).nullable(),
  province_code: z.string().max(20).nullable(), city_code: z.string().max(20).nullable(),
  district_code: z.string().max(20).nullable(), village_code: z.string().max(20).nullable(),
  postal_code: z.string().max(10).nullable(), same_as_ktp: z.boolean()
}).strict()

export const profileDraft = z.object({
  employee: z.object({
    personal_email: z.email().max(254).nullable(), mobile_phone: z.string().trim().max(40).nullable(),
    birth_place: short, birth_date: z.iso.date().nullable(),
    gender: z.enum(['male', 'female']).nullable(),
    marital_status: z.enum(['single', 'married', 'divorced', 'widowed']).nullable(),
    id_number: digits.refine(value => value === null || value.length === 0 || value.length === 16),
    npwp_number: digits, bpjs_health: digits, bpjs_employment: digits,
    bank_name: short, bank_account_no: digits, bank_account_name: short,
    address: z.string().trim().max(1000).nullable(),
    emergency_contact_name: short, emergency_contact_phone: z.string().trim().max(40).nullable()
  }).strict(),
  ktp: address, domicile: address
}).strict()

export const profileReview = z.object({
  result: z.enum(['verified_complete', 'verified_incomplete', 'revision_requested']),
  missing_fields: z.array(z.string().trim().min(1).max(100)).max(30),
  note: z.string().trim().max(1000).nullable()
}).strict()

export const regionQuery = z.object({
  level: z.enum(['provinces', 'cities', 'districts', 'villages']),
  parent: z.string().min(1).max(20).optional()
}).strict().refine(value => value.level === 'provinces' || Boolean(value.parent))
