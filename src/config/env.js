import 'dotenv/config'
import { z } from 'zod'
import { isIP } from 'node:net'
import { isAbsolute, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const backendRoot = resolve(fileURLToPath(new URL('../../', import.meta.url))).toLowerCase()
const localProductionRoot = value => Boolean(value && isAbsolute(value)
  && resolve(value).toLowerCase() !== backendRoot
  && !resolve(value).toLowerCase().startsWith(backendRoot + sep))

const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),

  HOST: z.string().default('127.0.0.1'),

  PORT: z.coerce
    .number()
    .int()
    .positive()
    .default(3000),

  DB_HOST: z.string().min(1),

  DB_PORT: z.coerce
    .number()
    .int()
    .positive()
    .default(5432),

  DB_NAME: z.string().min(1),

  DB_USER: z.string().min(1),

  DB_PASSWORD: z.string().min(1),

  DB_POOL_MAX: z.coerce
    .number()
    .int()
    .positive()
    .default(10),

  JWT_ACCESS_SECRET: z.string().min(32).optional(),
  JWT_ACCESS_TTL: z.string().regex(/^[1-9]\d*[smhd]$/).default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  REFRESH_COOKIE_NAME: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).default('refresh_token'),
  FRONTEND_ORIGIN: z.string().url().optional(),
  TRUSTED_PROXY_IPS: z.string().default('')
    .transform(value => value.split(',').map(ip => ip.trim()).filter(Boolean))
    .refine(ips => ips.every(ip => isIP(ip) !== 0), 'Use exact proxy IP addresses'),
  STORAGE_DRIVER: z.enum(['local', 'nas']).default('local'),
  STORAGE_LOCAL_ROOT: z.string().min(1).optional(),
  STORAGE_NAS_ROOT: z.string().min(1).optional(),
  STORAGE_NAS_VOLUME_ID: z.string().min(8).optional(),
  STORAGE_SIGNING_SECRET: z.string().min(32).optional(),
  PUBLIC_API_ORIGIN: z.string().url().optional()
}).refine((value) => value.NODE_ENV !== 'production' || Boolean(value.FRONTEND_ORIGIN), {
  path: ['FRONTEND_ORIGIN'], message: 'Required in production'
}).refine((value) => value.STORAGE_DRIVER !== 'nas' || Boolean(value.STORAGE_NAS_ROOT), {
  path: ['STORAGE_NAS_ROOT'], message: 'Required for NAS provider'
}).refine((value) => value.STORAGE_DRIVER !== 'nas' || Boolean(value.STORAGE_NAS_VOLUME_ID), {
  path: ['STORAGE_NAS_VOLUME_ID'], message: 'Required for NAS provider'
}).refine((value) => value.NODE_ENV !== 'production' || value.STORAGE_DRIVER !== 'local'
  || localProductionRoot(value.STORAGE_LOCAL_ROOT), {
  path: ['STORAGE_LOCAL_ROOT'], message: 'Production local storage requires an absolute root outside the backend release'
})

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
  console.error(
    'Invalid environment configuration:',
    parsed.error.flatten().fieldErrors
  )

  process.exit(1)
}

export const env = parsed.data
