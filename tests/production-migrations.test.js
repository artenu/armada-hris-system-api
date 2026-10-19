import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { prepareProductionMigration, productionMigrations } from '../scripts/production-migrations.mjs'

describe('production migration preparation', () => {
  it('covers the ordered source migrations through 038 without modifying source', async () => {
    const files = await productionMigrations()
    expect(files).toHaveLength(38)
    expect(files[32].filename).toBe('033_leave_interval_conflict.sql')
    expect(files.at(-1).filename).toBe('038_hcga_employee_assessment.sql')
    expect(files.filter(file => file.sql.includes('armada_app_dev'))).toEqual([])
    expect(files.filter(file => /current_database\(\)\s*<>\s*'armada_ass_dev'/.test(file.sql))).toEqual([])
    expect(files.every(file => /^[a-f0-9]{64}$/.test(file.sourceHash))).toBe(true)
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
