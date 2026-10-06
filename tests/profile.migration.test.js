import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

it('grants only narrow profile columns and keeps RLS intact', () => {
  const sql = readFileSync(new URL('../database/migrations/004_ess_profile_read.sql', import.meta.url), 'utf8')
  expect(sql).toMatch(/GRANT SELECT \(id, employee_no, full_name, company_id, position_id,/)
  expect(sql).toMatch(/ON public\.employee_addresses TO armada_app_dev/)
  expect(sql).not.toMatch(/GRANT SELECT\s+ON public\.(employees|employee_addresses|employee_directory)/i)
  expect(sql).not.toMatch(/GRANT ALL|DISABLE ROW LEVEL SECURITY|bank_account|salary|npwp|id_number/i)
})
