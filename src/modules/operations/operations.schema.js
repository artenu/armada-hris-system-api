import { z } from 'zod'
export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
 const parsed = new Date(value + 'T00:00:00Z')
 return !value.startsWith('0000-') && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === value
})
const reason = z.string().trim().min(5).max(5000)
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional()
export const empty = z.object({}).strict()
export const idSchema = z.object({ id: z.uuid() }).strict()
const workDate = () => new Date(Date.now()+7*3600000).toISOString().slice(0,10)
export const scheduleSchema = z.object({ date:date.default(workDate) }).strict()
export const summarySchema = z.object({ year: z.coerce.number().int().min(1).max(9999).default(()=>Number(workDate().slice(0,4))) }).strict()
export const rangeSchema = z.object({ start_date: date, end_date: date }).strict().refine(v => v.end_date >= v.start_date)
export const leaveSchema = z.object({ leave_type: z.enum(['annual','permit','sick','unpaid','special']),
 start_date: date, end_date: date, reason: z.string().trim().min(1).max(5000) }).strict().refine(v => v.end_date >= v.start_date)
export const correctionSchema = z.object({ date, first_in: time, last_out: time,
 status: z.enum(['present','late','duty_outside','sick','permit','absent']), reason }).strict()
export const requestSchema = z.object({ type_code: z.string().regex(/^[A-Z0-9_-]{1,64}$/),
 title: z.string().trim().min(1).max(500), details: z.string().trim().min(1).max(5000) }).strict()
export const decisionSchema = z.object({ note: z.string().max(5000).nullable().optional(),
 takeover_reason: z.string().max(5000).nullable().optional() }).strict()
export const cancelSchema = z.object({ reason }).strict()
