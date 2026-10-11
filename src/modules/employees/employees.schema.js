import { z } from 'zod'

export const directoryQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  company_id: z.uuid().optional(),
  department_id: z.uuid().optional(),
  division_id: z.uuid().optional(),
  position_id: z.uuid().optional(),
  work_location_id: z.uuid().optional(),
  employment_type_id: z.uuid().optional(),
  status: z.enum(['active', 'inactive', 'on_leave']).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  page_size: z.coerce.number().int().min(1).max(50).default(20)
}).strict()

export const referenceKinds = [
  'companies', 'departments', 'divisions', 'positions',
  'work-locations', 'employment-types'
]

export const employeeIdSchema = z.object({ id: z.uuid() }).strict()
const optionalDate = z.iso.date().nullable().optional()
const optionalEmail = z.email().max(254).nullable().optional()
const employeeBaseSchema = z.object({
  employee_no: z.string().trim().min(1).max(40),
  full_name: z.string().trim().min(1).max(200),
  position_id: z.uuid(), work_location_id: z.uuid(), employment_type_id: z.uuid(),
  join_date: optionalDate, work_email: optionalEmail
}).strict()

const education = z.enum(['SD','SMP','SMA/SMK','D1','D2','D3','D4','S1','S2','S3']).nullable()
export const employeeCreateSchema = employeeBaseSchema.extend({
  employment_relationship: z.enum(['pkwtt','pkwt']).optional(),
  ptkp_code: z.string().trim().min(1).max(10).nullable().optional(),
  probation_end: optionalDate, contract_start: optionalDate, contract_end: optionalDate,
  contract_no: z.string().trim().max(100).nullable().optional(), education_level: education.optional()
}).strict().superRefine((value, context) => {
  if (!value.employment_relationship) return
  if (value.employment_relationship === 'pkwtt' && !value.probation_end) context.addIssue({ code: 'custom', path: ['probation_end'], message: 'Required for PKWTT' })
  if (value.employment_relationship === 'pkwt' && (!value.contract_start || !value.contract_end)) context.addIssue({ code: 'custom', path: ['contract_end'], message: 'Required for PKWT' })
})

export const employeeUpdateSchema = employeeBaseSchema.omit({ employee_no: true }).extend({
  join_date: z.iso.date().nullable(),
  work_email: z.email().max(254).nullable(),
  status: z.enum(['active', 'inactive', 'on_leave']),
  inactive_date: optionalDate,
  note: z.string().trim().max(1000).nullable().optional(),
  education_level: education.optional()
}).strict()
