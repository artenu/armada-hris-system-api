import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { operation, parseArgs, boundedJson } from '../src/shared/ops.js'
import { usagePhotoPaths } from '../src/modules/office-vehicle/officeVehicle.routes.js'
import { signObjectLink, verifyObjectLink } from '../src/storage/storage.js'

// Real routes/controllers/transactions; only the pool client and identity are faked.
const db = vi.hoisted(() => ({ viewer: null, result: null, error: null, calls: [] }))
const user = vi.hoisted(() => ({ value: null }))
vi.mock('../src/database/pool.js', () => ({ pool: { end: async () => {}, query: async () => ({ rows: [] }), connect: async () => ({
  release() {},
  async query(sql, values) {
    db.calls.push([sql, values])
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) || sql.includes('set_config')) return { rows: [] }
    if (sql.includes('p2_viewer()')) return { rows: [{ result: db.viewer }] }
    if (db.error) throw db.error
    return { rows: [{ result: typeof db.result === 'function' ? db.result(sql, values) : db.result }] }
  }
}) } }))
vi.mock('../src/modules/auth/auth.service.js', async original => ({ ...await original(), getMe: vi.fn(async () => user.value) }))

const id = '00000000-0000-4000-8000-000000000001'
const other = '00000000-0000-4000-8000-000000000002'
const base = { employee_id: id, hcga: false, director: false, super_admin: false, fleet_editor: false, fleet_view: false }
const viewers = {
  employee: base,
  fleetEditor: { ...base, fleet_editor: true, fleet_view: true },
  director: { ...base, director: true, fleet_view: true },
  hcga: { ...base, hcga: true, fleet_editor: true, fleet_view: true }
}
let app, tables, storageRoot
const previous = { secret: process.env.JWT_ACCESS_SECRET, root: process.env.STORAGE_LOCAL_ROOT }

beforeAll(async () => {
  storageRoot = mkdtempSync(join(tmpdir(), 'armada-p3-'))
  process.env.JWT_ACCESS_SECRET = 'phase3-test-only-jwt-secret-value-0123'
  process.env.STORAGE_LOCAL_ROOT = storageRoot
  const { buildApp } = await import('../src/app.js')
  tables = {
    fleet: (await import('../src/modules/fleet/fleet.routes.js')).fleetRouteTable,
    office: (await import('../src/modules/office-vehicle/officeVehicle.routes.js')).officeVehicleRouteTable,
    kpi: (await import('../src/modules/kpi/kpi.routes.js')).kpiRouteTable,
    assessment: (await import('../src/modules/assessment/assessment.routes.js')).assessmentRouteTable
  }
  app = buildApp(); await app.ready()
})
afterAll(async () => {
  await app?.close(); rmSync(storageRoot, { recursive: true, force: true })
  for (const [key, value] of [['JWT_ACCESS_SECRET', previous.secret], ['STORAGE_LOCAL_ROOT', previous.root]]) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value
  }
})
beforeEach(() => {
  Object.assign(db, { viewer: viewers.employee, result: null, error: null, calls: [] })
  user.value = { id, employee_id: id, must_change_password: false, roles: [{ role: 'employee' }] }
})
const auth = () => ({ authorization: 'Bearer ' + app.jwt.sign({ sub: id }) })
const sqlCalls = () => db.calls.filter(([sql]) => !/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) && !sql.includes('set_config') && !sql.includes('p2_viewer'))
const path = url => url.replace(/:[a-zA-Z]+/g, id)
const all = () => Object.values(tables).flat()

describe('Phase 3 operation layer', () => {
  it('builds fixed named-argument SQL from code constants only', () => {
    const route = operation({ method: 'PUT', url: '/x/:id', access: 'hcga', fn: 'save_fleet_unit', args: 'p_id:uuid@id,p_unit:jsonb' })
    expect(route.sql).toBe('SELECT public.save_fleet_unit(p_id=>$1::uuid,p_unit=>$2::jsonb) AS result')
    expect(() => operation({ method: 'GET', url: '/x', access: 'hcga', fn: 'x; DROP', args: '' })).toThrow()
    expect(() => parseArgs('p_x:money')).toThrow()
    expect(() => operation({ method: 'GET', url: '/x', access: 'hcga', fn: 'f', args: 'p_payload:jsonb' })).toThrow('Unsupported query argument type')
    for (const route of all()) if (route.sql) expect(route.sql).toMatch(/^SELECT public\.[a-z0-9_]+\((p_[a-z0-9_]+=>\$\d+::[a-z[\]]+,?)*\) AS result$/)
  })
  it('bounds legacy JSON payloads', () => {
    expect(boundedJson.safeParse({ a: [1, 'x', null, { b: true }] }).success).toBe(true)
    let deep = {}; const root = deep
    for (let i = 0; i < 12; i++) { deep.next = {}; deep = deep.next }
    expect(boundedJson.safeParse(root).success).toBe(false)
    expect(boundedJson.safeParse({ text: 'x'.repeat(20001) }).success).toBe(false)
    expect(boundedJson.safeParse(Array.from({ length: 1001 }, () => 1)).success).toBe(false)
  })
  it('requires a JWT on every Phase 3 route and declares a known access level', async () => {
    expect(all().length).toBeGreaterThan(95)
    for (const route of all()) {
      expect(['self', 'member', 'hcga', 'view', 'director', 'fleetEdit', 'fleetView']).toContain(route.access)
      expect((await app.inject({ method: route.method, url: path(route.url) })).statusCode, route.url).toBe(401)
    }
    expect(db.calls).toHaveLength(0)
  })
  it.each([
    ['employee', ['self', 'member']],
    ['fleetEditor', ['self', 'member', 'fleetEdit', 'fleetView']],
    ['director', ['self', 'member', 'view', 'director', 'fleetView']],
    ['hcga', ['self', 'member', 'hcga', 'view', 'fleetEdit', 'fleetView']]
  ])('%s is refused every other access level before workflow SQL', async (viewer, allowed) => {
    db.viewer = viewers[viewer]
    for (const route of all().filter(route => !allowed.includes(route.access))) {
      db.calls = []
      const response = await app.inject({ method: route.method, url: path(route.url), headers: auth(), ...(route.method === 'GET' ? {} : { payload: {} }) })
      expect([400, 403], `${viewer} ${route.method} ${route.url}`).toContain(response.statusCode)
      expect(sqlCalls()).toHaveLength(0)
    }
  })
  it('maps the legacy argument object onto validated, typed binds', async () => {
    db.viewer = viewers.hcga; db.result = other
    const response = await app.inject({ method: 'PUT', url: `/api/fleet/units/${id}`, headers: auth(), payload: { unit: { plate_number: 'DEV 1', year: 2020 } } })
    expect(response.json()).toEqual({ result: other })
    expect(sqlCalls()[0]).toEqual(['SELECT public.save_fleet_unit(p_id=>$1::uuid,p_unit=>$2::jsonb) AS result', [id, JSON.stringify({ plate_number: 'DEV 1', year: 2020 })]])
    db.calls = []
    await app.inject({ url: '/api/office-vehicles/history?only_mine=true&year=2026', headers: auth() })
    expect(sqlCalls()[0][1]).toEqual([true, 2026, null])
    for (const bad of [{ unit: {}, id: other }, { unit: {}, created_by: other }]) {
      expect((await app.inject({ method: 'PUT', url: `/api/fleet/units/${id}`, headers: auth(), payload: bad })).statusCode).toBe(400)
    }
    expect((await app.inject({ url: '/api/office-vehicles/history?only_mine=yes', headers: auth() })).statusCode).toBe(400)
    expect((await app.inject({ url: '/api/kpi/periods/not-a-uuid/detail', headers: auth() })).statusCode).toBe(400)
  })
  it('creates KPI periods through a fixed HCGA-only route', async () => {
    const route = tables.kpi.find(r => r.method === 'POST' && r.url === '/api/kpi/periods')
    expect(route.access).toBe('hcga')
    expect(route.sql).toBe('SELECT public.create_kpi_period(p_start=>$1::date,p_end=>$2::date,p_code=>$3::text) AS result')
    db.viewer = viewers.employee
    expect((await app.inject({ method: 'POST', url: '/api/kpi/periods', headers: auth(), payload: { start: '2026-11-01', end: '2026-11-30' } })).statusCode).toBe(403)
    expect(sqlCalls()).toHaveLength(0)
    db.viewer = viewers.hcga; db.result = other; db.calls = []
    const created = await app.inject({ method: 'POST', url: '/api/kpi/periods', headers: auth(), payload: { start: '2026-11-01', end: '2026-11-30', code: null } })
    expect(created.statusCode).toBe(200)
    expect(sqlCalls()[0]).toEqual([route.sql, ['2026-11-01', '2026-11-30', null]])
    for (const bad of [{ start: '2026-02-30', end: '2026-03-29' }, { start: '2026-11-01', end: '2026-11-30', period_id: id }]) {
      expect((await app.inject({ method: 'POST', url: '/api/kpi/periods', headers: auth(), payload: bad })).statusCode).toBe(400)
    }
  })
  it('normalizes legacy SQL errors without leaking constraint names', async () => {
    db.viewer = viewers.hcga
    db.error = Object.assign(new Error('new row violates check constraint "fleet_service_orders_service_type_check"'), { code: '23514' })
    const response = await app.inject({ method: 'POST', url: '/api/fleet/service-orders', headers: auth(), payload: { order: {}, parts: [], mechanics: [] } })
    expect(response.statusCode).toBe(422); expect(response.json()).toEqual({ error: 'INVALID_VALUE' })
    db.error = Object.assign(new Error('Komponen ini hanya dapat dinilai atasan langsung'), { code: 'P0001' })
    expect((await app.inject({ method: 'PUT', url: `/api/assessments/${id}/scores`, headers: auth(), payload: { component: 'quality', entries: [] } })).json())
      .toEqual({ error: 'BUSINESS_RULE', message: 'Komponen ini hanya dapat dinilai atasan langsung' })
  })
})

describe('Phase 3 file guards', () => {
  it('accepts asset documents only from the same owner folder', async () => {
    db.viewer = viewers.hcga; db.result = other
    const doc = { owner_type: 'UNIT', owner_id: id, doc_type: 'DEV' }
    expect((await app.inject({ method: 'POST', url: '/api/fleet/documents', headers: auth(), payload: { doc: { ...doc, file_path: `UNIT/${other}/1_x.pdf` } } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'POST', url: '/api/fleet/documents', headers: auth(), payload: { doc: { ...doc, file_path: '../UNIT/x.pdf' } } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'POST', url: '/api/fleet/documents', headers: auth(), payload: { doc: { ...doc, file_path: `UNIT/${id}/1_x.pdf` } } })).statusCode).toBe(200)
    expect((await app.inject({ method: 'POST', url: '/api/fleet/documents', headers: auth(), payload: { doc } })).statusCode).toBe(200)
  })
  it('extracts usage photo references and pins them to the vehicle folder', async () => {
    expect(usagePhotoPaths({ checklist: [{ photos: ['a', 'b'] }, { label: 'x' }], body_photos: { depan: { photo: 'c' } }, fuel_purchase_photo: 'd' })).toEqual(['a', 'b', 'c', 'd'])
    db.viewer = viewers.employee; db.result = other
    const body = { purpose: 'DEV', fuel_start: 5, tire_psi: {}, employee_id: null, body_photos: {} }
    expect((await app.inject({ method: 'POST', url: `/api/office-vehicles/${id}/usages`, headers: auth(), payload: { ...body, checklist: [{ photos: [`${other}/pakai/1_x.png`] }] } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'POST', url: `/api/office-vehicles/${id}/usages`, headers: auth(), payload: { ...body, checklist: [{ photos: [`${id}/../x.png`] }] } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'POST', url: `/api/office-vehicles/${id}/usages`, headers: auth(), payload: { ...body, checklist: [{ photos: [`${id}/pakai/1_x.png`] }] } })).statusCode).toBe(200)
    db.result = sql => sql.includes('p3_office_usage_vehicle') ? other : null
    db.calls = []
    const end = { km_end: 1, fuel_end: 1, tire_psi: {}, checklist: [], fuel_purchased: true, fuel_purchase_amount: 1, fuel_purchase_photo: `${id}/bbm/1_x.png`, body_photos: {} }
    expect((await app.inject({ method: 'POST', url: `/api/office-vehicles/usages/${id}/end`, headers: auth(), payload: end })).statusCode).toBe(400)
    expect(sqlCalls().some(([sql]) => sql.includes('end_office_vehicle_usage'))).toBe(false)
    expect((await app.inject({ method: 'POST', url: `/api/office-vehicles/usages/${id}/end`, headers: auth(), payload: { ...end, fuel_purchase_photo: `${other}/bbm/1_x.png` } })).statusCode).toBe(200)
  })
  it('uploads office photos only for permitted vehicles and returns a preview link', async () => {
    db.viewer = viewers.employee
    db.result = false
    const headers = { ...auth(), 'content-type': 'application/octet-stream', 'x-file-name': 'depan.png', 'x-file-type': 'image/png' }
    expect((await app.inject({ method: 'POST', url: `/api/office-vehicles/${id}/photos/body.pakai.depan`, payload: Buffer.from([1]), headers })).statusCode).toBe(403)
    db.result = true
    const uploaded = await app.inject({ method: 'POST', url: `/api/office-vehicles/${id}/photos/body.pakai.depan`, payload: Buffer.from([1]), headers })
    expect(uploaded.json().path).toMatch(new RegExp(`^${id}/body/pakai/depan/\\d+_depan\\.png$`))
    const preview = new URL(uploaded.json().url)
    expect((await app.inject({ url: preview.pathname + preview.search })).statusCode).toBe(200)
    expect((await app.inject({ method: 'POST', url: `/api/office-vehicles/${id}/photos/body.pakai.atap`, payload: Buffer.from([1]), headers })).statusCode).toBe(400)
    expect((await app.inject({ method: 'POST', url: `/api/office-vehicles/stnk/${id}/photos`, payload: Buffer.from([1]), headers })).statusCode).toBe(403)
  })
  it('carries the download disposition inside the signed link', () => {
    const key = Buffer.alloc(32, 3)
    const token = signObjectLink({ bucket: 'fleet-asset-docs', path: `UNIT/${id}/1_x.pdf`, fileName: 'x.pdf', contentType: null, ttlSeconds: 60, download: true }, 1000, key)
    expect(verifyObjectLink(token, 1000, key)).toMatchObject({ bucket: 'fleet-asset-docs', download: true })
    expect(verifyObjectLink(signObjectLink({ bucket: 'office-vehicle-photos', path: 'stnk/x/1.png', ttlSeconds: 60 }, 1000, key), 1000, key)).not.toHaveProperty('download')
  })
})

describe('migration 009', () => {
  const sql = readFileSync(new URL('../database/migrations/009_phase3_operations.sql', import.meta.url), 'utf8')
  it('is guarded, keeps RLS, and grants only explicit EXECUTE to the runtime role', () => {
    expect(sql).toMatch(/current_database\(\)<>'armada_ass_dev' OR current_user<>'postgres'/)
    expect(sql).toMatch(/REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC/)
    expect(sql).not.toMatch(/GRANT ALL|TO PUBLIC|GRANT SELECT|GRANT INSERT|GRANT UPDATE|GRANT DELETE|DISABLE ROW LEVEL SECURITY|DROP POLICY|ALTER POLICY|payroll|payslip/i)
    const grants = sql.slice(sql.indexOf('GRANT EXECUTE'))
    expect(grants).toMatch(/TO armada_app_dev;\s*COMMIT;\s*$/)
    expect(grants).not.toContain('public.list_fleet_mechanics(),')
  })
})

describe('migration 032', () => {
  const sql = readFileSync(new URL('../database/migrations/032_fleet_document_link_soft_delete.sql', import.meta.url), 'utf8')
  it('is guarded and stops resolving links for soft-deleted fleet documents without changing grants', () => {
    expect(sql).toMatch(/current_database\(\) <> 'armada_ass_dev' OR current_user <> 'postgres'/)
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.p3_fleet_document_file\(p_id uuid\)/)
    expect(sql).toMatch(/d\.file_path IS NOT NULL AND d\.deleted_at IS NULL/)
    expect(sql).toMatch(/IF NOT public\.fleet_can_view\(\) THEN RAISE EXCEPTION 'Akses ditolak'/)
    expect(sql).not.toMatch(/GRANT|REVOKE|DROP|DELETE FROM|ALTER TABLE/i)
  })
})

describe('migration 052', () => {
  const sql = readFileSync(new URL('../database/migrations/052_kpi_archive_summary_scope.sql', import.meta.url), 'utf8')
  it('scopes the KPI archive summary to the documents the caller may see, without changing grants', () => {
    expect(sql).toMatch(/current_database\(\) NOT IN \('armada_ass_dev','armada_ass_staging'\)/)
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.get_kpi_operational_workspace\(\)/)
    const summary = sql.slice(sql.indexOf("'published_periods'"))
    expect(summary).toMatch(/where r\.status in\('published','acknowledged'\)\s+and\(v_admin or v_director or r\.employee_id=v_me or r\.manager_id_snapshot=v_me\)/)
    // The document list keeps its legacy access rule.
    expect(sql).toContain("and(v_admin or r.employee_id=v_me or r.manager_id_snapshot=v_me or(v_director and r.status in('published','acknowledged')))")
    expect(sql.slice(sql.indexOf('BEGIN;'))).not.toMatch(/GRANT|REVOKE|DROP|DELETE FROM|ALTER TABLE/i)
  })
})

describe('migration 051', () => {
  const sql = readFileSync(new URL('../database/migrations/051_kpi_target_overachievement.sql', import.meta.url), 'utf8')
  it('lets realisation exceed target up to the legacy 120% cap with readable errors, without touching data or grants', () => {
    expect(sql).toMatch(/current_database\(\) NOT IN \('armada_ass_dev','armada_ass_staging'\)/)
    expect(sql).toContain("CHECK (actual >= 0 AND (unit IS DISTINCT FROM '%' OR actual <= 120))")
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.save_kpi_target_items\(p_review_id uuid, p_parameter_id uuid, p_items jsonb\)/)
    expect(sql).toContain("if v_unit='%' and v_actual>120 then raise exception 'Realisasi \"%\" maksimal 120%%")
    expect(sql).toContain('tidak boleh negatif')
    // The legacy achievement formula is kept verbatim, including its 120% cap.
    expect(sql).toContain('least(120,actual/target_value*100)')
    expect(sql).not.toMatch(/GRANT|REVOKE|DELETE FROM|UPDATE public\.kpi_cycle_target_items SET actual\s*=\s*[0-9]/i)
  })
})
