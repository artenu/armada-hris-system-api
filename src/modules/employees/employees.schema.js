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
