import { expect, it, vi } from 'vitest'
import { listEmployees, listReferences } from '../src/modules/employees/employees.repository.js'

it('uses parameterized search, filters and pagination on base tables', async () => {
  const client = { query: vi.fn().mockResolvedValueOnce({ rows: [{ total: 0 }] })
    .mockResolvedValueOnce({ rows: [] }) }
  const result = await listEmployees(client, { search: 'Ivan', status: 'active',
    page: 2, page_size: 10 })
  expect(result).toEqual({ total: 0, rows: [] })
  expect(client.query).toHaveBeenCalledTimes(2)
  const [countSql, countArgs] = client.query.mock.calls[0]
  const [rowsSql, rowsArgs] = client.query.mock.calls[1]
  expect(countSql).toContain('FROM public.employees e')
  expect(rowsSql).toMatch(/LIMIT \$9 OFFSET \$10/)
  expect(rowsSql).not.toMatch(/employee_directory|bank|salary|npwp|bpjs|birth_date|ptkp/i)
  expect(countArgs).toEqual(['Ivan', null, null, null, null, null, null, 'active'])
  expect(rowsArgs).toEqual([...countArgs, 10, 10])
  expect(rowsSql).not.toContain('Ivan')
})

it('uses fixed reference queries', async () => {
  const client = { query: vi.fn(async () => ({ rows: [{ id: 'id', name: 'Name' }] })) }
  expect(await listReferences(client, 'employment-types')).toEqual([{ id: 'id', name: 'Name' }])
  expect(client.query.mock.calls[0][0]).toContain('FROM public.employment_types')
})
