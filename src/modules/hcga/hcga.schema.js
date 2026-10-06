import { z } from 'zod'
import { date, optionalDate, optionalText, optionalUuid, text } from '../../shared/domain.js'

export const workInstructionSchema = z.object({
  instruction_date: date, instruction_text: text(5000), priority: z.enum(['penting', 'sedang', 'normal']),
  pic_employee_id: optionalUuid, target_date: optionalDate, instructed_by_employee_id: optionalUuid
}).strict()
export const workStatusSchema = z.object({
  status: z.enum(['pending', 'berjalan', 'terkendala', 'finalisasi', 'selesai']), status_date: date, note: optionalText(5000)
}).strict()

const item = z.object({
  item_name: text(500), quantity: z.number().finite().min(0).max(1e9), unit: z.string().max(50),
  document_owner_name: optionalText(300), note: optionalText(2000)
}).strict()
export const handoverDraftSchema = z.object({
  kind: z.enum(['barang', 'dokumen']), note_date: date,
  receiver1_employee_id: optionalUuid, receiver1_name: optionalText(300), receiver1_role_or_org: optionalText(300),
  receiver2_employee_id: optionalUuid, receiver2_name: optionalText(300), receiver2_role_or_org: optionalText(300),
  items: z.array(item).min(1).max(200)
}).strict()
export const cancelSchema = z.object({ reason: text(5000) }).strict()
