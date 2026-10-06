import { z } from 'zod'

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
})
export const todaySchema = z.object({}).strict()
export const historySchema = z.object({ start: date, end: date }).strict().refine(({ start, end }) => {
  const days = (Date.parse(end) - Date.parse(start)) / 86400000
  return days >= 0 && days <= 92
})
export const punchSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  accuracy_m: z.number().finite().min(0),
  device_class: z.enum(['desktop', 'mobile'])
}).strict()
