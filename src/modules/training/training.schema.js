import { z } from 'zod'
import { date, encodedFileName, optionalText, text, time } from '../../shared/domain.js'

const optionalTime = time.nullable().optional().transform(value => value ?? null)
export const sessionSchema = z.object({
  category_id: z.uuid(), topic: text(500), description: optionalText(5000), target_audience: optionalText(500),
  session_date: date, start_time: optionalTime, end_time: optionalTime, location: optionalText(500),
  trainer_name: optionalText(300), status: z.enum(['planned', 'ongoing', 'completed', 'cancelled']), notes: optionalText(5000)
}).strict()
export const participantsSchema = z.object({ employee_ids: z.array(z.uuid()).min(1).max(500) }).strict()
export const attendanceSchema = z.object({ status: z.enum(['registered', 'attended', 'absent', 'excused']) }).strict()
export const visibilitySchema = z.object({ visible: z.boolean() }).strict()
export const MATERIAL_MAX_BYTES = 50 * 1024 * 1024
// The legacy material input accepts .pdf/.ppt/.pptx only.
export const uploadHeaders = z.object({
  'x-file-name': encodedFileName.refine(name => !/[\\/]/.test(name) && /\.(pdf|pptx?)$/i.test(name)),
  'x-file-type': z.string().max(100).regex(/^$|^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i).optional()
}).superRefine((value, ctx) => {
  const mime = { pdf: 'application/pdf', ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }[value['x-file-name'].split('.').pop()?.toLowerCase()]
  if (value['x-file-type'] && value['x-file-type'] !== mime)
    ctx.addIssue({ code: 'custom', path: ['x-file-type'], message: 'MIME does not match file extension' })
})
