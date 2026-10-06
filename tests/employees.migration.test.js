import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

it('adds only the missing directory read columns and retains RLS', () => {
  const sql = readFileSync(new URL('../database/migrations/005_employee_directory_read.sql', import.meta.url), 'utf8')
  expect(sql).toMatch(/GRANT SELECT \(employment_type_id\) ON public\.employees TO armada_app_dev/)
  expect(sql).toMatch(/GRANT SELECT \(company_id\) ON public\.departments TO armada_app_dev/)
  expect(sql).toMatch(/GRANT SELECT \(id, name\) ON public\.employment_types TO armada_app_dev/)
  expect(sql).not.toMatch(/GRANT ALL|GRANT .* TO PUBLIC|INSERT|UPDATE|DELETE|DISABLE ROW LEVEL SECURITY|employee_directory/i)
})
