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

export async function findEmployeeDetail(client, id) {
  const { rows } = await client.query(`
    SELECT id, employee_no, full_name, status,
      to_char(join_date,'YYYY-MM-DD') AS join_date,
      to_char(inactive_date,'YYYY-MM-DD') AS inactive_date,
      work_email, personal_email, mobile_phone, birth_place,
      to_char(birth_date,'YYYY-MM-DD') AS birth_date, gender,
      marital_status, id_number, emergency_contact_name, emergency_contact_phone,
      employment_relationship, lifecycle_status,
      to_char(probation_start,'YYYY-MM-DD') AS probation_start,
      to_char(probation_end,'YYYY-MM-DD') AS probation_end,
      to_char(permanent_date,'YYYY-MM-DD') AS permanent_date,
      to_char(separation_effective_date,'YYYY-MM-DD') AS separation_effective_date,
      company_id, company,
      department, division, position_id, position, grade, work_location_id,
      work_location, employment_type_id, employment_type, education_level
    FROM public.employee_directory WHERE id = $1`, [id])
  if (!rows[0]) return null
  const addresses = await client.query(`
    SELECT a.address_type, a.street_address, a.postal_code,
      province.name AS province, city.name AS city,
      district.name AS district, village.name AS village
    FROM public.employee_addresses a
    LEFT JOIN public.indonesia_provinces province ON province.code = a.province_code
    LEFT JOIN public.indonesia_cities city ON city.code = a.city_code
    LEFT JOIN public.indonesia_districts district ON district.code = a.district_code
    LEFT JOIN public.indonesia_villages village ON village.code = a.village_code
    WHERE a.employee_id = $1 ORDER BY a.address_type`, [id])
  return { ...rows[0], addresses: addresses.rows }
}

export async function createEmployee(client, input) {
  const { rows } = await client.query(`SELECT public.create_employee(
    $1::text,$2::text,$3::uuid,$4::uuid,$5::uuid,$6::text,$7::date,$8::text
  ) AS id`, [input.employee_no, input.full_name, input.position_id,
    input.work_location_id, input.employment_type_id, null,
    input.join_date ?? null, input.work_email ?? null])
  return rows[0].id
}

export async function createEmployeeLifecycle(client, input) {
  const { rows } = await client.query(`SELECT public.api_create_employee_lifecycle(
    $1::text,$2::text,$3::uuid,$4::uuid,$5::uuid,$6::text,$7::date,$8::text,
    $9::text,$10::date,$11::date,$12::date,$13::text,$14::text
  ) AS id`, [input.employee_no,input.full_name,input.position_id,input.work_location_id,
    input.employment_type_id,input.ptkp_code ?? null,input.join_date ?? null,input.work_email ?? null,
    input.employment_relationship,input.probation_end ?? null,input.contract_start ?? null,
    input.contract_end ?? null,input.contract_no ?? null,input.education_level ?? null])
  return rows[0].id
}

export async function setEmployeeEducation(client, id, education) {
  await client.query('SELECT public.api_set_employee_education($1::uuid,$2::text)', [id, education])
}

export async function updateEmployee(client, id, input) {
  await client.query(`SELECT public.api_update_employee_profile_nonfinancial(
    $1::uuid,$2::text,$3::uuid,$4::uuid,$5::uuid,
    $6::date,$7::text,$8::public.employee_status,$9::date,$10::text
  )`, [id, input.full_name, input.position_id, input.work_location_id,
    input.employment_type_id, input.join_date ?? null,
    input.work_email ?? null, input.status, input.inactive_date ?? null,
    input.note ?? 'Perubahan melalui Employee Master'])
}
