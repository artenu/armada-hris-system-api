import { expect, it, vi } from 'vitest'
import { listEmployees, listReferences, findEmployeeDetail, updateEmployee } from '../src/modules/employees/employees.repository.js'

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

it('reads only selected nonfinancial biodata and formats dates as calendar dates', async () => {
  const client = { query: vi.fn().mockResolvedValueOnce({ rows: [{ id: 'id', join_date: '2024-01-01' }] })
    .mockResolvedValueOnce({ rows: [] }) }
  expect(await findEmployeeDetail(client, 'id')).toMatchObject({ id: 'id', join_date: '2024-01-01', addresses: [] })
  const [sql, values] = client.query.mock.calls[0]
  expect(sql).toContain("to_char(join_date,'YYYY-MM-DD')")
  expect(sql).not.toMatch(/bank_|salary|npwp|bpjs|ptkp/i)
  expect(values).toEqual(['id'])
})

it('uses the restricted nonfinancial wrapper for employee updates', async () => {
  const client = { query: vi.fn().mockResolvedValueOnce({ rows: [] }) }
  const id = '00000000-0000-4000-8000-000000000001'
  await expect(updateEmployee(client, id, { full_name: 'Name', position_id: id,
    work_location_id: id, employment_type_id: id, join_date: null, work_email: null,
    status: 'active' })).resolves.toBeUndefined()
  expect(client.query.mock.calls[0][0]).toContain('public.api_update_employee_profile_nonfinancial(')
  expect(client.query.mock.calls[0][0]).not.toContain('SELECT ptkp_code')
  expect(client.query.mock.calls[0][1]).not.toContain('TK/0')
})
