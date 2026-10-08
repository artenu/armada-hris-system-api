import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { readFile, writeFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { runAuthorized, domainError, createCaller } from '../src/shared/domain.js'
import { createLocalProvider, createNasProvider, assertObjectPath, safeFileName, signObjectLink, verifyObjectLink } from '../src/storage/storage.js'
import { selfInventory } from '../src/modules/inventory/inventory.service.js'
import { queries as recruitmentQueries } from '../src/modules/recruitment/recruitment.repository.js'
import { PROFILE_FIELDS, profileSchema, selfFillSchema, offeringLetterSchema } from '../src/modules/recruitment/recruitment.schema.js'
import { tripSchema } from '../src/modules/travel/travel.schema.js'

const userId = '00000000-0000-4000-8000-000000000001'
const deps = viewer => ({
  authorize: vi.fn(async () => ({ must_change_password: false })),
  withUserContext: vi.fn(async (_id, operation) => operation({})),
  readViewer: vi.fn(async () => viewer)
})
const viewer = patch => ({ employee_id: userId, hcga: false, director: false, super_admin: false, ...patch })

describe('access levels', () => {
  it.each([
    ['self', viewer({}), true], ['self', viewer({ employee_id: null, hcga: true }), false],
    ['member', viewer({ employee_id: null, hcga: true }), true], ['hcga', viewer({}), false], ['hcga', viewer({ hcga: true }), true],
    ['view', viewer({ director: true }), true], ['view', viewer({}), false],
    ['director', viewer({ hcga: true }), false], ['director', viewer({ super_admin: true }), true], ['director', viewer({ director: true }), true]
  ])('%s grants=%s', async (access, value, allowed) => {
    const operation = vi.fn(async () => 'done')
    const run = runAuthorized(userId, access, operation, deps(value))
    if (allowed) await expect(run).resolves.toBe('done'); else await expect(run).rejects.toMatchObject({ statusCode: expect.any(Number) })
    expect(operation).toHaveBeenCalledTimes(allowed ? 1 : 0)
  })
  it('requires a linked employee for self-service and blocks password-change accounts', async () => {
    await expect(runAuthorized(userId, 'self', vi.fn(), deps(viewer({ employee_id: null })))).rejects.toMatchObject({ statusCode: 422, code: 'EMPLOYEE_NOT_LINKED' })
    const blocked = deps(viewer({})); blocked.authorize.mockResolvedValue({ must_change_password: true })
    await expect(runAuthorized(userId, 'self', vi.fn(), blocked)).rejects.toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED' })
    expect(blocked.withUserContext).not.toHaveBeenCalled()
    await expect(runAuthorized(userId, 'everyone', vi.fn(), deps(viewer({})))).rejects.toMatchObject({ code: 'ACCESS_NOT_DECLARED' })
  })
})

describe('error normalization', () => {
  it.each([
    ['Hanya HCGA yang dapat memproses reimbursement', 403, 'FORBIDDEN'],
    ['Hanya aset yang masih di stock (belum pernah diserahkan) yang dapat dihapus', 409, 'STATE_CONFLICT'],
    ['Akun belum terhubung ke data karyawan', 422, 'EMPLOYEE_NOT_LINKED'],
    ['Tautan sudah kedaluwarsa. Hubungi HCGA untuk tautan baru.', 410, 'LINK_EXPIRED'],
    ['Tautan tidak valid', 404, 'LINK_INVALID'],
    ['Data aset tidak ditemukan', 404, 'NOT_FOUND'],
    ['Minute of Meeting hanya untuk perjalanan dinas lokal', 422, 'BUSINESS_RULE']
  ])('%s', (message, statusCode, code) => {
    expect(domainError(Object.assign(new Error(message), { code: 'P0001' }))).toEqual({ statusCode, body: { error: code, message } })
  })
  it('never forwards non-business database text', () => {
    for (const code of ['23505', '23503', '23502', '23514', '22P02', '42501', 'XX000', undefined]) {
      const safe = domainError(Object.assign(new Error('relation "secret_table" column password_hash'), { code, detail: 'Key (x)=(y)' }), 'X_UNAVAILABLE')
      expect(JSON.stringify(safe)).not.toMatch(/secret_table|password_hash|Key \(/)
    }
  })
  it('only runs fixed queries', async () => {
    const call = createCaller({ ok: 'SELECT 1 AS result' })
    await expect(call({ query: vi.fn() }, 'public.drop_everything')).rejects.toThrow('Unsupported operation')
  })
})

describe('storage provider and signed links', () => {
  it('rejects traversal, unknown buckets and unsafe names', () => {
    for (const [bucket, path] of [['training-materials', '../x'], ['training-materials', 'a/../../b'], ['training-materials', '/abs'], ['other', 'a/b'], ['dinas-files', 'a//b'], ['dinas-files', 'a\\b']]) {
      expect(() => assertObjectPath(bucket, path)).toThrow()
    }
    expect(safeFileName('../../etc/passwd')).toBe('etc_passwd')
    expect(safeFileName('Laporan Q1..final.pdf')).toBe('Laporan_Q1.final.pdf')
  })
  it('writes exclusively under its root and removes idempotently', async () => {
    const root = mkdtempSync(join(tmpdir(), 'armada-provider-'))
    try {
      const provider = createLocalProvider(root)
      expect(await provider.health()).toEqual({ status: 'ok' })
      await provider.put('dinas-files', 'trip/lpj/1_a.jpg', Buffer.from('x'))
      expect(await provider.exists('dinas-files', 'trip/lpj/1_a.jpg')).toBe(true)
      expect((await provider.metadata('dinas-files', 'trip/lpj/1_a.jpg')).size).toBe(1)
      await expect(provider.put('dinas-files', 'trip/lpj/1_a.jpg', Buffer.from('y'))).rejects.toThrow()
      await provider.move('dinas-files', 'trip/lpj/1_a.jpg', 'trip/lpj/2_a.jpg')
      expect(await provider.exists('dinas-files', 'trip/lpj/1_a.jpg')).toBe(false)
      expect(await provider.exists('dinas-files', 'trip/lpj/2_a.jpg')).toBe(true)
      await provider.move('dinas-files', 'trip/lpj/2_a.jpg', 'trip/lpj/1_a.jpg')
      expect(await readFile(join(root, 'dinas-files', 'trip', 'lpj', '1_a.jpg'), 'utf8')).toBe('x')
      await provider.remove('dinas-files', 'trip/lpj/1_a.jpg'); await provider.remove('dinas-files', 'trip/lpj/1_a.jpg')
      await expect(provider.open('dinas-files', 'trip/lpj/1_a.jpg')).rejects.toMatchObject({ code: 'OBJECT_NOT_FOUND' })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  it('verifies signature and expiry', () => {
    const key = Buffer.alloc(32, 7)
    const token = signObjectLink({ bucket: 'training-materials', path: 's/1_a.pdf', fileName: 'a.pdf', contentType: 'application/pdf', ttlSeconds: 60 }, 1_000_000, key)
    expect(verifyObjectLink(token, 1_000_000, key)).toEqual({ bucket: 'training-materials', path: 's/1_a.pdf', fileName: 'a.pdf', contentType: 'application/pdf' })
    expect(verifyObjectLink(token, 1_000_000 + 61_000, key)).toBeNull()
    expect(verifyObjectLink(token, 1_000_000, Buffer.alloc(32, 8))).toBeNull()
    const [payload, signature] = token.split('.')
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), p: 'other/secret.pdf' })).toString('base64url')
    expect(verifyObjectLink(forged + '.' + signature, 1_000_000, key)).toBeNull()
  })
  it('NAS provider refuses reads and writes if the expected volume marker disappears', async () => {
    const root = mkdtempSync(join(tmpdir(), 'armada-nas-test-'))
    const marker = join(root, '.armada-ass-nas-volume')
    try {
      const provider = createNasProvider(root, 'synthetic-volume-id')
      expect(await provider.health()).toEqual({ status: 'error', reason: 'NAS_UNAVAILABLE' })
      await expect(provider.put('training-materials', 's/test.pdf', Buffer.from('x'))).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' })
      await writeFile(marker, 'synthetic-volume-id\n')
      expect(await provider.health()).toEqual({ status: 'ok' })
      await provider.put('training-materials', 's/test.pdf', Buffer.from('x'))
      await unlink(marker)
      await expect(provider.open('training-materials', 's/test.pdf')).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})

describe('schemas and projections', () => {
  it('pins the newest legacy overloads through named arguments', () => {
    expect(PROFILE_FIELDS).toHaveLength(40)
    expect(recruitmentQueries.saveProfile).toContain('p_ptkp_status=>$41::text')
    expect(recruitmentQueries.submitSelfFill).toContain('p_consent=>$42::boolean')
    expect(recruitmentQueries.saveCandidate).toContain('p_requisition_id=>$9::uuid')
    expect(Object.values(recruitmentQueries).every(sql => /^SELECT /.test(sql) && !/;|--/.test(sql))).toBe(true)
  })
  it('requires explicit consent and rejects unknown candidate fields', () => {
    expect(selfFillSchema.safeParse({}).success).toBe(false)
    expect(selfFillSchema.safeParse({ consent: true }).success).toBe(true)
    expect(profileSchema.safeParse({ candidate_id: userId }).success).toBe(false)
    expect(profileSchema.safeParse({ family_members: [{ nama: 'DEV', nested: { a: 1 } }] }).success).toBe(false)
  })
  it('keeps the legacy remuneration item shape and validates trip types', () => {
    const letter = { employment_relationship: 'pkwtt', remuneration_items: [{ label: 'Gaji Pokok', amount: '5000000', note: '' }], savings_deduction: 200000 }
    expect(offeringLetterSchema.parse(letter).remuneration_items[0].amount).toBe('5000000')
    expect(tripSchema.safeParse({ trip_type: 'LUAR_KOTA', destination_city: 'DEV', purpose: 'DEV', start_date: '2026-10-06', end_date: '2026-10-07', entertain_planned: false, estimated_total_cost: '1500000' }).data.estimated_total_cost).toBe(1500000)
    expect(tripSchema.safeParse({ trip_type: 'OTHER' }).success).toBe(false)
  })
  it('projects the self inventory view without admin collections', () => {
    expect(selfInventory({ admin: true, employees: [{}], assets: [{}], handovers: [{}], my_items: [1], receipts: [{ employee_id: 'b' }, { id: 1 }] }, 'a'))
      .toMatchObject({ admin: false, employees: [], assets: [], handovers: [], my_items: [1], receipts: [{ id: 1 }] })
  })
})

describe('migration 008', () => {
  const sql = readFileSync(new URL('../database/migrations/008_phase2_operations.sql', import.meta.url), 'utf8')
  it('is guarded, keeps RLS, and grants only explicit EXECUTE to the runtime role', () => {
    expect(sql).toMatch(/current_database\(\)<>'armada_ass_dev' OR current_user<>'postgres'/)
    expect(sql).toMatch(/REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC/)
    expect(sql).not.toMatch(/GRANT ALL|TO PUBLIC|GRANT SELECT|GRANT INSERT|GRANT UPDATE|GRANT DELETE|DISABLE ROW LEVEL SECURITY|DROP POLICY|ALTER POLICY/i)
    expect(sql).not.toMatch(/payroll|salary_slip|payslip|deposit/i)
    const grants = sql.slice(sql.indexOf('GRANT EXECUTE'))
    expect(grants).toMatch(/TO armada_app_dev;\s*COMMIT;\s*$/)
    for (const internal of ['p2_region_list', 'hcga_mark_inventory_returned', 'add_hcga_recruitment_test_online', 'submit_candidate_test_assignment', 'get_candidate_test_form', 'generate_inventory_asset_tag', 'next_hcga_letter_number'])
      expect(grants).not.toContain('public.' + internal + '(')
  })
})
