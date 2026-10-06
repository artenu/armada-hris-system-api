import { z } from 'zod'
import { money, optionalText, optionalUuid, text } from '../../shared/domain.js'

const itemFields = {
  item_type: z.enum(['laptop', 'handphone', 'tas_kerja', 'seragam', 'kartu_akses', 'lainnya']),
  item_type_other: optionalText(100), item_name: text(300), brand: optionalText(200), model: optionalText(200),
  serial_number: optionalText(200), specification: optionalText(5000), condition_current: text(100)
}
const dxdiag = optionalText(2000000)
export const registerSchema = z.object({ ...itemFields, work_location_id: optionalUuid }).strict()
export const updateSchema = z.object({ ...itemFields, dxdiag_text: dxdiag }).strict()
export const createAssignSchema = z.object({ ...itemFields, employee_id: z.uuid(), dxdiag_text: dxdiag }).strict()
export const assignSchema = z.object({ employee_id: z.uuid() }).strict()
export const returnSchema = z.object({ return_condition: text(100), return_note: optionalText(5000), work_location_id: z.uuid() }).strict()
export const writeOffSchema = z.object({ reason: text(5000), estimated_value: money }).strict()
export const verifySchema = z.object({ note: optionalText(5000), dxdiag_text: dxdiag }).strict()
export const employeeParams = z.object({ employeeId: z.uuid() }).strict()
