export { withUserContext } from '../../database/transaction.js'

const joins = `
  FROM public.employees e
  JOIN public.companies c ON c.id = e.company_id
  JOIN public.positions p ON p.id = e.position_id
  JOIN public.divisions v ON v.id = p.division_id
  JOIN public.departments d ON d.id = v.department_id
  LEFT JOIN public.work_locations wl ON wl.id = e.work_location_id
  LEFT JOIN public.employment_types et ON et.id = e.employment_type_id
`

const filters = `
  WHERE ($1::text IS NULL OR e.full_name ILIKE '%' || $1 || '%'
    OR e.employee_no ILIKE '%' || $1 || '%'
    OR p.name ILIKE '%' || $1 || '%')
    AND ($2::uuid IS NULL OR e.company_id = $2)
    AND ($3::uuid IS NULL OR d.id = $3)
    AND ($4::uuid IS NULL OR v.id = $4)
    AND ($5::uuid IS NULL OR p.id = $5)
    AND ($6::uuid IS NULL OR e.work_location_id = $6)
    AND ($7::uuid IS NULL OR e.employment_type_id = $7)
    AND ($8::text IS NULL OR e.status::text = $8)
`

export async function listEmployees(client, query) {
  const parameters = [query.search || null, query.company_id || null,
    query.department_id || null, query.division_id || null,
    query.position_id || null, query.work_location_id || null,
    query.employment_type_id || null, query.status || null]
  const totalResult = await client.query(`SELECT count(*)::int AS total ${joins} ${filters}`, parameters)
  const rowsResult = await client.query(`
    SELECT e.id, e.employee_no, e.full_name, e.status,
           c.id AS company_id, c.name AS company,
           d.id AS department_id, d.name AS department,
           v.id AS division_id, v.name AS division,
           p.id AS position_id, p.name AS position,
           wl.id AS work_location_id, wl.name AS work_location,
           et.id AS employment_type_id, et.name AS employment_type
    ${joins} ${filters}
    ORDER BY e.employee_no, e.id
    LIMIT $9 OFFSET $10
  `, [...parameters, query.page_size, (query.page - 1) * query.page_size])
  return { total: totalResult.rows[0].total, rows: rowsResult.rows }
}

const references = {
  companies: 'SELECT id, name FROM public.companies ORDER BY name, id',
  departments: 'SELECT id, company_id, name FROM public.departments ORDER BY name, id',
  divisions: 'SELECT id, department_id, name FROM public.divisions ORDER BY name, id',
  positions: 'SELECT id, division_id, name FROM public.positions ORDER BY name, id',
  'work-locations': 'SELECT id, name FROM public.work_locations ORDER BY name, id',
  'employment-types': 'SELECT id, name FROM public.employment_types ORDER BY name, id'
}

export async function listReferences(client, kind) {
  const result = await client.query(references[kind])
  return result.rows
}
