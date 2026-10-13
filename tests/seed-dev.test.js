import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import bcrypt from 'bcrypt'
import { describe, it, expect, vi } from 'vitest'
import { changeRequiredPasswordSchema, normalizeLoginIdentifier } from '../src/modules/auth/auth.schema.js'
import { columns, regionColumns, employeeReferenceColumns, fixturePath, validateFixture, validateTarget, verifyTargetConfig, generatePasswords, seedDevelopmentDatabase, PASSWORD_COST } from '../scripts/seed-dev.mjs'

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'))
const config = { nodeEnv: 'development', host: 'localhost', port: 5432, database: 'armada_ass_dev', user: 'postgres' }

// A stateful transaction double: rollback restores every inserted row, and
// projections exclude generated hashes exactly as the runner's SQL does.
function databaseDouble() {
  const tables = Object.fromEntries([...Object.keys(columns), ...Object.keys(regionColumns), ...Object.keys(employeeReferenceColumns), 'auth.refresh_sessions', 'public.authorization_audit_log', 'public.payroll_runs', 'public.attendance_daily', 'public.attendance_raw_logs', 'public.dinas_trips', 'public.kpi_periods', 'public.assessment_policies', 'public.assessment_questions'].map(table => [table, []]))
  let before
  const db = {
    tables,
    identity: { database: 'armada_ass_dev', username: 'postgres', address: '::1' },
    rls: true,
    query: vi.fn(async (sql, values = []) => {
      if (sql.startsWith('BEGIN')) { before = structuredClone(tables); return { rows: [] } }
      if (sql === 'ROLLBACK') {
        for (const table of Object.keys(tables)) tables[table] = before[table]
        return { rows: [] }
      }
      if (sql === 'COMMIT' || sql.includes('pg_advisory_xact_lock')) return { rows: [] }
      if (sql.includes('current_database()')) return { rows: [db.identity] }
      if (sql.includes('FROM pg_class')) return { rows: Object.keys(tables).map(table_name => ({ table_name, rls: db.rls })) }
      if (sql.includes('AS runtime_safe')) return { rows: [{ runtime_safe: true }] }
      if (sql.includes('AS unsafe_employee_data')) return { rows: [{ unsafe_employee_data: tables['public.employees'].some(row => row.bank_account_no != null) }] }
      if (sql.includes('AS config_id')) {
        const table = sql.match(/FROM "([^"]+)"."([^"]+)"/).slice(1).join('.')
        return { rows: tables[table].filter(row => values[0].includes(row.id)).map(row => ({ config_id: row.id })) }
      }
      if (sql.includes('AS recruited_outside_fixture')) return { rows: [{ recruited_outside_fixture: tables['public.employees'].some(row => !values[0].includes(row.id) && !(row.source_ref === 'Rekrutmen ASS' && row.employee_no.startsWith('DEV-'))) }] }
      if (sql.includes('join_date::text')) return { rows:tables['public.employees'].map(row=>({ id:row.id,manager_id:row.manager_id??null,join_date:row.join_date??null })) }
      if (sql.startsWith('UPDATE public.employees SET manager_id=')) {
        const row=tables['public.employees'].find(row=>row.id===values[0]); row.manager_id=values[1]; row.join_date=values[2]; return { rows:[],rowCount:1 }
      }
      if (sql.includes('AS occupied')) {
        const quoted = sql.match(/FROM "([^"]+)"\."([^"]+)"/)
        const table = quoted ? quoted[1] + '.' + quoted[2] : sql.match(/FROM ([a-z_.]+)/)[1]
        let occupied = tables[table].length > 0
        if (table === 'auth.refresh_sessions') occupied = tables[table].some(row => !values[0].includes(row.user_id))
        if (table === 'public.authorization_audit_log') occupied = tables[table].some(row => !values[0].includes(row.target_user_id) || (row.actor_user_id != null && !values[0].includes(row.actor_user_id)))
        if (table === 'public.dinas_trips') occupied = tables[table].some(row => !values[0].includes(row.employee_id))
        if (table === 'public.kpi_periods') occupied = tables[table].some(row => !row.code.startsWith('DEV-'))
        if (table === 'public.assessment_policies') occupied = tables[table].some(row => !(row.code === 'PEOPLE-REVIEW' && row.name.startsWith('DEV ')))
        if (table === 'public.assessment_questions') occupied = tables[table].some(row => !row.question_text.startsWith('DEV '))
        if (table === 'public.attendance_daily' || table === 'public.attendance_raw_logs') occupied = tables[table].some(row => !values[0].includes(row.employee_id))
        return { rows: [{ occupied }] }
      }
      const insertion = sql.match(/^INSERT INTO "([^"]+)"\."([^"]+)" \(([^)]+)\)/)
      if (insertion) {
        const table = insertion[1] + '.' + insertion[2]
        const keys = [...insertion[3].matchAll(/"([^"]+)"/g)].map(match => match[1])
        tables[table].push(Object.fromEntries(keys.map((key, index) => [key, values[index]])))
        return { rows: [], rowCount: 1 }
      }
      const projection = sql.match(/^SELECT .* FROM "([^"]+)"\."([^"]+)"/)
      if (projection) {
        const table = projection[1] + '.' + projection[2]
        return { rows: tables[table].map(row => Object.fromEntries((columns[table] ?? regionColumns[table] ?? employeeReferenceColumns[table]).map(key => [key, row[key]]))) }
      }
      throw new Error('Unexpected query in seed safety test')
    })
  }
  return db
}
const operationsTables = ['public.shifts', 'public.work_calendars', 'public.weekly_shift_patterns', 'public.weekly_shift_pattern_days', 'public.employee_pattern_assignments', 'public.request_types']
// v4 database state: the v5 Director login/account/employee/role are absent.
const director = fixture.logins[3]
const directorEmployee = fixture.tables['public.app_users'].find(row => row.user_id === director.user_id).employee_id
function removeDirector(db) {
  db.tables['auth.users'] = db.tables['auth.users'].filter(row => row.id !== director.user_id)
  db.tables['public.app_users'] = db.tables['public.app_users'].filter(row => row.user_id !== director.user_id)
  db.tables['public.user_roles'] = db.tables['public.user_roles'].filter(row => row.user_id !== director.user_id)
  db.tables['public.employees'] = db.tables['public.employees'].filter(row => row.id !== directorEmployee)
}
// v3 database state: the v4 Phase 2 reference rows (and v5 Director) are absent.
function removePhase2(db) {
  db.tables['public.companies'] = db.tables['public.companies'].filter(row => row.code !== 'ALI')
  db.tables['public.training_categories'] = []
  removeDirector(db)
}
function options(db) {
  return {
    client: db, config, fixture, passwords: generatePasswords(),
    hashPassword: vi.fn(async () => randomBytes(32).toString('hex')),
    writeCredentials: vi.fn(async () => vi.fn()),
    appendCredentials: vi.fn(async () => vi.fn())
  }
}

describe('verification target opt-in', () => {
  const env = { NODE_ENV: 'development', DB_HOST: 'localhost', DB_PORT: '5432' }
  it('accepts armada_ass_dev, or a UAT clone only when it is named explicitly', () => {
    expect(() => validateTarget(verifyTargetConfig({ ...env, DB_NAME: 'armada_ass_dev' }))).not.toThrow()
    expect(() => validateTarget(verifyTargetConfig({ ...env, DB_NAME: 'armada_ass_uat6a_dev', ASS_UAT_CLONE: 'armada_ass_uat6a_dev' }))).not.toThrow()
    for (const [name, clone] of [['armada_ass_uat6a_dev', undefined], ['armada_ass_uat6a_dev', 'armada_ass_uat6b_dev'],
      ['armada_ass_phase5_dev', 'armada_ass_phase5_dev'], ['production', 'production'], ['armada_ass_uat_prod', 'armada_ass_uat_prod']]) {
      expect(() => validateTarget(verifyTargetConfig({ ...env, DB_NAME: name, ASS_UAT_CLONE: clone }))).toThrow(expect.objectContaining({ code: 'DEV_DATABASE_ONLY' }))
    }
  })
  it('never lets the seeder target a UAT clone', async () => {
    const db = databaseDouble()
    await expect(seedDevelopmentDatabase({ ...options(db), config: { ...config, database: 'armada_ass_uat6a_dev' } })).rejects.toMatchObject({ code: 'DEV_DATABASE_ONLY' })
  })
})

describe('DEV seed target guards', () => {
  it.each([
    [{ database: 'production' }, 'DEV_DATABASE_ONLY'],
    [{ database: 'postgres' }, 'DEV_DATABASE_ONLY'],
    [{ host: 'example.test' }, 'LOCALHOST_ONLY'],
    [{ host: 'localhost.example.test' }, 'LOCALHOST_ONLY'],
    [{ host: '127.0.0.1' }, 'LOCALHOST_ONLY'],
    [{ nodeEnv: 'production' }, 'DEV_ONLY'],
    [{ port: 6543 }, 'LOCAL_PORT_ONLY'],
    [{ user: 'armada_app_dev' }, 'LOCAL_ADMIN_REQUIRED']
  ])('rejects an unsafe configuration before querying', async (override, code) => {
    const db = databaseDouble()
    await expect(seedDevelopmentDatabase({ ...options(db), config: { ...config, ...override } })).rejects.toMatchObject({ code })
    expect(db.query).not.toHaveBeenCalled()
  })
  it('rejects an unexpected connected database/role/address before BEGIN', async () => {
    for (const identity of [
      { database: 'production', username: 'postgres', address: '::1' },
      { database: 'armada_ass_dev', username: 'unexpected', address: '::1' },
      { database: 'armada_ass_dev', username: 'postgres', address: '192.0.2.1' }
    ]) {
      const db = databaseDouble()
      db.identity = identity
      await expect(seedDevelopmentDatabase(options(db))).rejects.toMatchObject({ code: 'UNEXPECTED_SERVER_IDENTITY' })
      expect(db.query.mock.calls.some(([sql]) => sql.startsWith('BEGIN'))).toBe(false)
    }
  })
})

describe('fictional fixture and local passwords', () => {
  it('has no credential/hash or financial data and uses the actual username normalization', () => {
    expect(() => validateFixture(fixture)).not.toThrow()
    for (const login of fixture.logins) {
      const auth = fixture.tables['auth.users'].find(row => row.id === login.user_id)
      expect(auth.email).toBe(normalizeLoginIdentifier(login.username))
    }
    const serialized = JSON.stringify(fixture)
    expect(serialized).not.toMatch(/encrypted_password|password_hash|jwt|secret|token|payroll|salary|compensation|bank_|npwp|bpjs/i)
    expect(serialized).not.toMatch(/\$2[aby]\$/)
    expect(fixture.tables['public.positions'][0].grade_id).toBeNull()
  })
  it('links distinct employees and preserves exact Employee/HCGA/disabled semantics', () => {
    const [employee, hcga, disabled] = fixture.logins
    const account = id => fixture.tables['public.app_users'].find(row => row.user_id === id)
    expect(account(employee.user_id).employee_id).not.toBe(account(hcga.user_id).employee_id)
    for (const login of [employee, hcga]) {
      expect(fixture.tables['public.employees'].some(row => row.id === account(login.user_id).employee_id)).toBe(true)
    }
    expect(fixture.tables['public.user_roles'].find(row => row.user_id === employee.user_id)).toMatchObject({ role: 'employee', function_code: null })
    expect(fixture.tables['public.user_roles'].find(row => row.user_id === hcga.user_id)).toMatchObject({ role: 'function_admin', function_code: 'HCGA' })
    expect(account(disabled.user_id)).toMatchObject({ status: 'disabled', employee_id: null })
  })
  it('refuses broken links, extra secret fields and invented role semantics', () => {
    for (const mutate of [
      copy => { copy.tables['public.app_users'][0].employee_id = null },
      copy => { copy.tables['auth.users'][0].encrypted_password = randomBytes(32).toString('hex') },
      copy => { copy.tables['public.user_roles'][1].role = 'hcga_admin' }
    ]) {
      const copy = structuredClone(fixture)
      mutate(copy)
      expect(() => validateFixture(copy)).toThrow()
    }
  })
  it('generates strong independent passwords, accepts private environment input and hashes at cost 12', async () => {
    const generated = generatePasswords()
    expect(new Set(Object.values(generated)).size).toBe(4)
    for (const password of Object.values(generated)) expect(changeRequiredPasswordSchema.safeParse({ new_password: password }).success).toBe(true)
    expect(generatePasswords({ DEV_SEED_EMPLOYEE_PASSWORD: generated['dev.employee'] })['dev.employee']).toBe(generated['dev.employee'])
    const db = databaseDouble()
    const opts = options(db)
    opts.passwords = generated
    delete opts.hashPassword
    await seedDevelopmentDatabase(opts)
    expect(PASSWORD_COST).toBe(12)
    for (const login of fixture.logins) {
      const hash = db.tables['auth.users'].find(row => row.id === login.user_id).encrypted_password
      expect(bcrypt.getRounds(hash)).toBe(12)
      expect(await bcrypt.compare(generated[login.username], hash)).toBe(true)
    }
    expect(() => generatePasswords({ DEV_SEED_EMPLOYEE_PASSWORD: '' })).toThrow('INVALID_LOCAL_PASSWORD')
  }, 20000)
})

describe('transactional seed safety', () => {
  it('upgrades v2 operations atomically without changing passwords', async () => {
    const db=databaseDouble(); await seedDevelopmentDatabase(options(db))
    for(const table of operationsTables) db.tables[table]=[]
    removePhase2(db)
    for(const row of db.tables['public.employees']) { row.manager_id=null; row.join_date=null }
    const opts=options(db)
    expect(await seedDevelopmentDatabase(opts)).toEqual({ status:'operations-upgraded' })
    expect(opts.hashPassword).toHaveBeenCalledTimes(1); expect(opts.writeCredentials).not.toHaveBeenCalled()
    expect(await seedDevelopmentDatabase(options(db))).toEqual({ status:'already-seeded' })
  })
  it('allows synthetic punches on rerun but stops for another employee attendance row', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    db.tables['public.attendance_daily'].push({ employee_id: fixture.tables['public.employees'][0].id })
    db.tables['public.attendance_raw_logs'].push({ employee_id: fixture.tables['public.employees'][0].id })
    expect(await seedDevelopmentDatabase(options(db))).toEqual({ status: 'already-seeded' })
    db.tables['public.attendance_raw_logs'].push({ employee_id: '00000000-0000-4000-8000-000000000099' })
    await expect(seedDevelopmentDatabase(options(db))).rejects.toMatchObject({ code: 'NON_SYNTHETIC_DATA' })
  })
  it('upgrades the complete v1 fixture without rotating passwords or writing credentials', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    db.tables['public.attendance_geofences'] = []
    removePhase2(db)
    const opts = options(db)
    expect(await seedDevelopmentDatabase(opts)).toEqual({ status: 'attendance-upgraded' })
    expect(opts.hashPassword).toHaveBeenCalledTimes(1)
    expect(opts.writeCredentials).not.toHaveBeenCalled()
    expect(await seedDevelopmentDatabase(options(db))).toEqual({ status: 'already-seeded' })
  })
  it('rolls back a failed attendance upgrade without changing existing accounts', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    db.tables['public.attendance_geofences'] = []
    removePhase2(db)
    const before = structuredClone(db.tables)
    const original = db.query.getMockImplementation()
    db.query.mockImplementation(async (sql, values) => {
      if (sql.startsWith('INSERT INTO "public"."attendance_geofences"')) throw new Error('Simulated insert failure')
      return original(sql, values)
    })
    await expect(seedDevelopmentDatabase(options(db))).rejects.toMatchObject({ code: 'SEED_ROLLED_BACK' })
    expect(db.tables).toEqual(before)
  })
  it('inserts only the allowed synthetic tables using parameters, then performs a no-op on rerun', async () => {
    const db = databaseDouble()
    const first = options(db)
    expect(await seedDevelopmentDatabase(first)).toEqual({ status: 'seeded' })
    const before = structuredClone(db.tables)
    const insertCount = db.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT')).length
    expect(insertCount).toBe(54)
    for (const [sql, values] of db.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT'))) {
      expect(sql).toContain('$1')
      expect(sql).not.toContain(values[0])
      expect(sql).not.toMatch(/payroll|bank|tax|salary|compensation|grades/i)
    }
    const second = options(db)
    expect(await seedDevelopmentDatabase(second)).toEqual({ status: 'already-seeded' })
    expect(second.hashPassword).not.toHaveBeenCalled()
    expect(second.writeCredentials).not.toHaveBeenCalled()
    expect(db.tables).toEqual(before)
    expect(db.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT')).length).toBe(insertCount)
  })
  it('fully rolls back all account/reference inserts if saving the local credentials fails', async () => {
    const db = databaseDouble()
    const opts = options(db)
    opts.writeCredentials.mockRejectedValue(new Error('Simulated file failure'))
    await expect(seedDevelopmentDatabase(opts)).rejects.toMatchObject({ code: 'SEED_ROLLED_BACK' })
    expect(opts.writeCredentials).toHaveBeenCalledOnce()
    expect(db.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT'))).toHaveLength(54)
    expect(Object.values(db.tables).every(rows => rows.length === 0)).toBe(true)
    expect(db.query.mock.calls.some(([sql]) => sql === 'ROLLBACK')).toBe(true)
    expect(db.query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(false)
  })
  it('rolls back a database failure halfway through dependency-ordered inserts', async () => {
    const db = databaseDouble()
    const original = db.query.getMockImplementation()
    db.query.mockImplementation(async (sql, values) => {
      if (sql.startsWith('INSERT INTO "public"."employees"')) throw new Error('Simulated constraint failure')
      return original(sql, values)
    })
    const opts = options(db)
    await expect(seedDevelopmentDatabase(opts)).rejects.toMatchObject({ code: 'SEED_ROLLED_BACK' })
    expect(db.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT')).length).toBeGreaterThan(0)
    expect(Object.values(db.tables).every(rows => rows.length === 0)).toBe(true)
    expect(opts.writeCredentials).not.toHaveBeenCalled()
  })
  it('stops for non-synthetic rows anywhere in the business schema', async () => {
    const db = databaseDouble()
    db.tables['public.payroll_runs'].push({ id: randomBytes(8).toString('hex') })
    await expect(seedDevelopmentDatabase(options(db))).rejects.toMatchObject({ code: 'NON_SYNTHETIC_DATA' })
    expect(db.query.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false)
    expect(db.tables['public.payroll_runs']).toHaveLength(1)
  })
  it('refuses partial seed state, fixture drift and a modified employee financial field', async () => {
    const partial = databaseDouble()
    partial.tables['public.companies'] = structuredClone(fixture.tables['public.companies'])
    await expect(seedDevelopmentDatabase(options(partial))).rejects.toMatchObject({ code: 'EXISTING_DATA_OR_FIXTURE_DRIFT' })
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    db.tables['public.app_users'][0].status = 'disabled'
    await expect(seedDevelopmentDatabase(options(db))).rejects.toMatchObject({ code: 'EXISTING_DATA_OR_FIXTURE_DRIFT' })
    db.tables['public.app_users'][0].status = 'active'
    db.tables['public.employees'][0].bank_account_no = randomBytes(8).toString('hex')
    await expect(seedDevelopmentDatabase(options(db))).rejects.toMatchObject({ code: 'NON_SYNTHETIC_DATA' })
  })
  it('refuses disabled RLS without attempting to repair it', async () => {
    const db = databaseDouble()
    db.rls = false
    await expect(seedDevelopmentDatabase(options(db))).rejects.toMatchObject({ code: 'BOOTSTRAP_REQUIRED' })
    expect(db.query.mock.calls.some(([sql]) => /INSERT|ALTER|DISABLE/.test(sql))).toBe(false)
  })
})

describe('Phase 2 fixture v4', () => {
  it('upgrades a v3 database with the Phase 2 reference rows only, without password changes', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    removePhase2(db)
    const opts = options(db)
    expect(await seedDevelopmentDatabase(opts)).toEqual({ status: 'phase2-upgraded' })
    expect(opts.hashPassword).toHaveBeenCalledTimes(1)
    expect(opts.writeCredentials).not.toHaveBeenCalled()
    const inserted = opts.client.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT')).map(([sql]) => sql.match(/INTO "[a-z]+"\."([a-z_]+)"/)[1])
    expect(inserted.slice(-6)).toEqual(['companies', 'training_categories', 'employees', 'users', 'app_users', 'user_roles'])
    expect(opts.appendCredentials).toHaveBeenCalledOnce()
    expect(await seedDevelopmentDatabase(options(db))).toEqual({ status: 'already-seeded' })
  })
  it('keeps the legacy recruit company code fictional and the category synthetic', () => {
    const company = fixture.tables['public.companies'].find(row => row.code === 'ALI')
    expect(company.name).toMatch(/^DEV /)
    expect(fixture.tables['public.companies'][0].code).toBe('DEV-COMPANY')
    const copy = structuredClone(fixture)
    copy.tables['public.training_categories'][0].name = 'Real Category'
    expect(() => validateFixture(copy)).toThrow('INVALID_PHASE2_FIXTURE')
    const second = structuredClone(fixture)
    second.tables['public.companies'][1].name = 'PT Armada Logistik Indonesia'
    expect(() => validateFixture(second)).toThrow()
  })
  it('accepts DEV recruited employees and fixture-owned trips but stops on other rows', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    db.tables['public.employees'].push({ ...db.tables['public.employees'][0], id: '00000000-0000-4000-8000-0000000000aa', employee_no: 'DEV-REC-001', source_ref: 'Rekrutmen ASS' })
    db.tables['public.dinas_trips'].push({ employee_id: fixture.tables['public.employees'][0].id })
    expect(await seedDevelopmentDatabase(options(db))).toEqual({ status: 'already-seeded' })
    db.tables['public.dinas_trips'].push({ employee_id: '00000000-0000-4000-8000-000000000099' })
    await expect(seedDevelopmentDatabase(options(db))).rejects.toMatchObject({ code: 'NON_SYNTHETIC_DATA' })
    db.tables['public.dinas_trips'].pop()
    db.tables['public.employees'].push({ ...db.tables['public.employees'][0], id: '00000000-0000-4000-8000-0000000000ab', employee_no: 'EMP-001' })
    await expect(seedDevelopmentDatabase(options(db))).rejects.toMatchObject({ code: 'NON_SYNTHETIC_DATA' })
  })
})

describe('Phase 3 fixture v5 Director', () => {
  it('upgrades a v4 database with the Director only, appending one generated password', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    removeDirector(db)
    const before = structuredClone(db.tables['auth.users'])
    const opts = options(db)
    expect(await seedDevelopmentDatabase(opts)).toEqual({ status: 'director-upgraded' })
    expect(opts.hashPassword).toHaveBeenCalledTimes(1)
    expect(opts.writeCredentials).not.toHaveBeenCalled()
    expect(opts.appendCredentials).toHaveBeenCalledWith(opts.passwords, [director])
    expect(db.tables['auth.users'].filter(row => row.id !== director.user_id)).toEqual(before)
    expect(db.tables['public.user_roles'].find(row => row.user_id === director.user_id)).toMatchObject({ role: 'function_admin', function_code: 'DIRECTOR' })
    expect(await seedDevelopmentDatabase(options(db))).toEqual({ status: 'already-seeded' })
  })
  it('rolls back the Director upgrade when the credential append fails', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    removeDirector(db)
    const before = structuredClone(db.tables)
    const opts = options(db)
    opts.appendCredentials.mockRejectedValue(new Error('Simulated file failure'))
    await expect(seedDevelopmentDatabase(opts)).rejects.toMatchObject({ code: 'SEED_ROLLED_BACK' })
    expect(db.tables).toEqual(before)
  })
  it('refuses a Director fixture with invented role semantics', () => {
    const copy = structuredClone(fixture)
    copy.tables['public.user_roles'].find(row => row.user_id === director.user_id).function_code = 'HCGA'
    expect(() => validateFixture(copy)).toThrow('INVALID_ROLE')
  })
})

describe('Phase 3 configuration rows', () => {
  it('inserts missing KPI period, assessment policy and questions once, never updating existing rows', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    expect(db.tables['public.kpi_periods']).toHaveLength(1)
    db.tables['public.kpi_periods'][0].status = 'measurement'
    db.tables['public.assessment_questions'] = []
    expect(await seedDevelopmentDatabase(options(db))).toEqual({ status: 'config-upgraded' })
    expect(db.tables['public.assessment_questions']).toHaveLength(3)
    expect(db.tables['public.kpi_periods'][0].status).toBe('measurement')
    expect(await seedDevelopmentDatabase(options(db))).toEqual({ status: 'already-seeded' })
  })
  it('requires synthetic configuration values', () => {
    const copy = structuredClone(fixture)
    copy.config['public.assessment_questions'][0].question_text = 'Real question'
    expect(() => validateFixture(copy)).toThrow('INVALID_FIXTURE_CONFIG')
  })
})

describe('V17 fictional address reference hierarchy', () => {
  it('upgrades an existing DEV fixture once without changing account credentials', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    for (const table of Object.keys(regionColumns)) db.tables[table] = []
    const opts = options(db)
    expect(await seedDevelopmentDatabase(opts)).toEqual({ status: 'regions-upgraded' })
    expect(opts.hashPassword).not.toHaveBeenCalled()
    expect(opts.writeCredentials).not.toHaveBeenCalled()
    for (const table of Object.keys(regionColumns)) expect(db.tables[table]).toEqual(fixture.regions[table])
    expect(await seedDevelopmentDatabase(options(db))).toEqual({ status: 'already-seeded' })
  })
  it('rejects a partial or non-fictional hierarchy without inserting rows', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    db.tables['public.indonesia_villages'] = []
    db.tables['public.indonesia_cities'][0].name = 'Unexpected city'
    await expect(seedDevelopmentDatabase(options(db))).rejects.toMatchObject({ code: 'NON_SYNTHETIC_REGION_DATA' })
    expect(db.tables['public.indonesia_villages']).toHaveLength(0)
    const copy = structuredClone(fixture)
    copy.regions['public.indonesia_cities'][0].province_code = 'DEV-UNKNOWN'
    expect(() => validateFixture(copy)).toThrow('BROKEN_REGION_LINK')
  })
  it('supports a guarded region-only rerun alongside later DEV workflow rows', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    for (const table of Object.keys(regionColumns)) db.tables[table] = []
    db.tables['public.payroll_runs'].push({ id: '00000000-0000-4000-8000-000000000099' })
    const opts = { ...options(db), regionsOnly: true, passwords: undefined, writeCredentials: undefined }
    expect(await seedDevelopmentDatabase(opts)).toEqual({ status: 'regions-upgraded' })
    expect(opts.hashPassword).not.toHaveBeenCalled()
    expect(await seedDevelopmentDatabase(opts)).toEqual({ status: 'already-seeded' })
  })
})

describe('V17 DEV Employee PTKP references', () => {
  it('adds only the five V17 choices, preserves credentials and rejects drift', async () => {
    const db = databaseDouble()
    await seedDevelopmentDatabase(options(db))
    db.tables['public.ptkp_statuses'] = []
    db.tables['public.payroll_runs'].push({ id: '00000000-0000-4000-8000-000000000099' })
    const opts = { ...options(db), employeeReferencesOnly: true, passwords: undefined, writeCredentials: undefined }
    expect(await seedDevelopmentDatabase(opts)).toEqual({ status: 'employee-references-upgraded' })
    expect(opts.hashPassword).not.toHaveBeenCalled()
    expect(db.tables['public.ptkp_statuses']).toEqual(fixture.employee_references['public.ptkp_statuses'])
    expect(await seedDevelopmentDatabase(opts)).toEqual({ status: 'already-seeded' })
    db.tables['public.ptkp_statuses'][0].ter_category = 'C'
    await expect(seedDevelopmentDatabase(opts)).rejects.toMatchObject({ code: 'NON_SYNTHETIC_EMPLOYEE_REFERENCE_DATA' })
  })
})
