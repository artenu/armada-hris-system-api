import { z } from 'zod'
import { date, encodedFileName, optionalDate, optionalText, text, time } from '../../shared/domain.js'

// Amounts may arrive as numbers or plain digit strings (legacy form values).
const amount = z.union([z.number().finite().min(0).max(1e13), z.string().regex(/^\d{1,13}(\.\d{1,2})?$/)])
  .transform(value => Number(value))
const optionalAmount = amount.nullable().optional().transform(value => value ?? null)
const optionalTime = time.nullable().optional().transform(value => value ?? null)
const costItems = z.array(z.object({ label: z.string().max(500), amount: z.number().finite().min(0).max(1e13) }).strict()).max(100)
const bank = { bank_name: optionalText(200), bank_account_no: optionalText(64), bank_account_name: optionalText(200) }

export const tripSchema = z.discriminatedUnion('trip_type', [
  z.object({ trip_type: z.literal('LUAR_KOTA'), destination_city: text(300), purpose: text(5000), start_date: date, end_date: date,
    transport_mode: optionalText(100), estimated_total_cost: optionalAmount, entertain_planned: z.boolean(),
    estimated_entertain_amount: optionalAmount, notes: optionalText(5000) }).strict(),
  z.object({ trip_type: z.literal('LOKAL'), trip_date: date, out_time: time, return_time: optionalTime, destination_local: text(500),
    needs_surat_tugas: z.boolean(), entertain_planned: z.boolean(), estimated_entertain_amount: optionalAmount,
    purpose: optionalText(5000), notes: optionalText(5000) }).strict()
])
export const cashAdvanceSchema = z.object({ amount_requested: z.number().finite().min(0).max(1e13),
  payment_method: z.enum(['TRANSFER', 'TUNAI']), ...bank }).strict()
export const reimbursementSchema = z.object({ category: z.enum(['PERJALANAN_DINAS', 'ENTERTAIN_KLIEN']), cost_items: costItems, ...bank }).strict()
export const meetingSchema = z.object({ meeting_date: optionalDate, meeting_time: optionalTime, location: optionalText(500),
  attendees: z.array(z.object({ name: z.string().max(300) }).strict()).max(100),
  discussion_points: z.array(z.string().max(2000)).max(100),
  action_items: z.array(z.object({ item: z.string().max(2000) }).strict()).max(100),
  entertain_planned: z.boolean(), documentation_confirmed: z.boolean() }).strict()
export const reportSchema = z.object({ activity_summary: text(10000), obstacles: optionalText(10000), follow_up: optionalText(10000),
  documentation_photos: z.array(z.string().max(500)).max(50), cost_items: costItems,
  reconciliation: z.enum(['RETURN_TO_COMPANY', 'REIMBURSE_EMPLOYEE']).nullable().optional().transform(value => value ?? null) }).strict()
export const tripDecisionSchema = z.object({ note: optionalText(5000), takeover_reason: optionalText(5000) }).strict()
export const fileLinkSchema = z.object({ path: z.string().min(1).max(500) }).strict()
export const PHOTO_MAX_BYTES = 15 * 1024 * 1024
export const photoHeaders = z.object({
  'x-file-name': encodedFileName.refine(name => !/[\\/]/.test(name) && /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i.test(name)),
  // Legacy LPJ input accepts image/* only; active SVG content is excluded.
  'x-file-type': z.string().regex(/^image\/(jpeg|png|gif|webp|bmp|heic|heif)$/i)
})
