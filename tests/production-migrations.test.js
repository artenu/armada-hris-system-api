import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { baselineHashes, ledgerMatches, prepareProductionMigration, productionMigrations, sha256 }
  from '../scripts/production-migrations.mjs'

describe('production migration preparation', () => {
  it('covers the ordered source migrations through 055 without modifying source', async () => {
    const files = await productionMigrations()
    expect(files).toHaveLength(55)
    expect(files[32].filename).toBe('033_leave_interval_conflict.sql')
    expect(files[38].filename).toBe('039_recruitment_interview_api.sql')
    expect(files[46].filename).toBe('047_supabase_assessment_recap_finalize_guard.sql')
    expect(files[47].filename).toBe('048_payroll_group_api.sql')
    expect(files[48].filename).toBe('049_employee_loan_edit_api.sql')
    expect(files[49].filename).toBe('050_kpi_period_create_api.sql')
    expect(files[50].filename).toBe('051_kpi_target_overachievement.sql')
    expect(files[51].filename).toBe('052_kpi_archive_summary_scope.sql')
    expect(files[52].filename).toBe('053_hcga_leave_cancel_and_geofence_admin.sql')
    expect(files[53].filename).toBe('054_deposit_recalculation_idempotent.sql')
    expect(files.at(-1).filename).toBe('055_recruitment_disable_pauli_catalog.sql')
    expect(files.filter(file => file.sql.includes('armada_app_dev'))).toEqual([])
    expect(files.filter(file => /current_database\(\)\s*<>\s*'armada_ass_dev'/.test(file.sql))).toEqual([])
    expect(files.every(file => /^[a-f0-9]{64}$/.test(file.sourceHash))).toBe(true)
  })

  it('leaves DISC/Pauli out of the online test catalog for new candidate links', async () => {
    const files = await productionMigrations()
    const catalog = files.filter(file => file.sql.includes('FUNCTION public.hcga_recruitment_test_online_catalog()')).at(-1)
    expect(catalog.filename).toBe('055_recruitment_disable_pauli_catalog.sql')
    const modules = [...catalog.sql.matchAll(/\('([a-z]+)', '/g)].map(match => match[1])
    expect(modules).toEqual(['eq', 'gca', 'wpi', 'sta'])
  })

  it('requires an explicit production database guard and retains SQL atomicity', () => {
    const source = "BEGIN;\nDO $$ BEGIN IF current_database()<>'armada_ass_dev' THEN RAISE EXCEPTION 'blocked'; END IF; END $$;\nGRANT SELECT ON public.foo TO armada_app_dev;\nCOMMIT;"
    const prepared = prepareProductionMigration('006_example.sql', source)
    expect(prepared.sql).toContain("current_database() <> 'armada_ass_prod'")
    expect(prepared.sql).toContain('TO armada_app_prod;')
    expect(prepared.sql).not.toMatch(/^BEGIN;|COMMIT;$/m)
    expect(source).toContain('armada_app_dev')
    expect(() => prepareProductionMigration('006_example.sql', 'BEGIN; SELECT 1; COMMIT;')).toThrow('expected exactly one database guard')
    expect(() => prepareProductionMigration('006_example.sql', source.replace('COMMIT;', ''))).toThrow('unsupported transaction structure')
  })

  it('narrows the staging allowlist in 033-038 to production only', async () => {
    const files = await productionMigrations()
    for (const file of files.slice(32)) {
      expect(file.sql).toContain("current_database() <> 'armada_ass_prod'")
      expect(file.sql).not.toContain("current_database() NOT IN ('armada_ass_dev','armada_ass_staging')")
    }
  })

  it('verifies migration content independently of CRLF/LF checkouts without accepting other changes', () => {
    const lf = "-- note\nBEGIN;\nDO $$ BEGIN IF current_database()<>'armada_ass_dev' THEN RAISE EXCEPTION 'x'; END IF; END $$;\nSELECT 1;\nCOMMIT;\n"
    const crlf = lf.replace(/\n/g, '\r\n')
    const [a, b] = [prepareProductionMigration('010_x.sql', lf), prepareProductionMigration('010_x.sql', crlf)]
    expect(b.sourceHash).toBe(a.sourceHash)
    expect(b.executionHash).toBe(a.executionHash)
    expect(b.sql).toBe(a.sql)
    expect(a.sql).not.toContain('\r')
    // Ledger rows written from either raw checkout stay valid for the same content.
    expect(ledgerMatches(a, { source_sha256: sha256(crlf), execution_sha256: a.acceptedExecutionHashes[1] })).toBe(true)
    expect(ledgerMatches(a, { source_sha256: sha256(lf), execution_sha256: a.executionHash })).toBe(true)
    // A one-character change is still rejected in both renderings, as is a mixed-up pair.
    const changed = prepareProductionMigration('010_x.sql', lf.replace('SELECT 1', 'SELECT 2'))
    expect(ledgerMatches(a, { source_sha256: changed.sourceHash, execution_sha256: changed.executionHash })).toBe(false)
    expect(ledgerMatches(a, { source_sha256: changed.acceptedSourceHashes[1], execution_sha256: a.executionHash })).toBe(false)
    expect(ledgerMatches(a, { source_sha256: a.sourceHash, execution_sha256: changed.executionHash })).toBe(false)
    expect(ledgerMatches(a, undefined)).toBe(false)
  })

  it('accepts the baseline marker for either rendering of the same baseline only', () => {
    const text = 'CREATE TABLE a(id int);\nCREATE TABLE b(id int);\n'
    const { recorded, accepted } = baselineHashes(text.replace(/\n/g, '\r\n'))
    expect(recorded).toBe(sha256(text))
    expect(accepted).toContain(sha256(text.replace(/\n/g, '\r\n')))
    expect(accepted).not.toContain(sha256(text.replace('b(', 'c(')))
  })

  it('rejects another database name and write requests without --execute before connecting', () => {
    const runner = fileURLToPath(new URL('../scripts/production-db.mjs', import.meta.url))
    const base = ['--phase', 'migrate', '--host', '127.0.0.1', '--port', '55445',
      '--cluster-id', '1', '--database', 'armada_ass_prod', '--user', 'postgres']
    const wrong = [...base]
    wrong[wrong.indexOf('--database') + 1] = 'armada_ass_dev'
    const wrongName = spawnSync(process.execPath, [runner, ...wrong, '--execute'], { encoding: 'utf8' })
    expect(wrongName.status).not.toBe(0)
    expect(wrongName.stderr).toContain('Explicit --host')
    const noExecute = spawnSync(process.execPath, [runner, ...base], { encoding: 'utf8' })
    expect(noExecute.status).not.toBe(0)
    expect(noExecute.stderr).toContain('--execute required')
  })
})
