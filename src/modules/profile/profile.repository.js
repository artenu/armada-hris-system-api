export { withUserContext } from '../../database/transaction.js'

export async function findEmployee(client, userId, employeeId) {
  const result = await client.query(`
    SELECT e.id, e.employee_no, e.full_name, e.work_email, e.mobile_phone,
           coalesce(e.lifecycle_status, e.status::text) AS employment_status,
           c.name AS company, d.name AS department, v.name AS division,
           p.name AS position, wl.name AS work_location
    FROM public.employees e
    LEFT JOIN public.companies c ON c.id = e.company_id
    LEFT JOIN public.positions p ON p.id = e.position_id
    LEFT JOIN public.divisions v ON v.id = p.division_id
    LEFT JOIN public.departments d ON d.id = v.department_id
    LEFT JOIN public.work_locations wl ON wl.id = e.work_location_id
    WHERE e.id = $2
      AND EXISTS (
        SELECT 1 FROM public.app_users au
        WHERE au.user_id = $1 AND au.employee_id = e.id
      )
  `, [userId, employeeId])
  return result.rows[0] ?? null
}

export async function findAddresses(client, userId, employeeId) {
  const result = await client.query(`
    SELECT a.address_type, a.street_address, a.postal_code,
           province.name AS province, city.name AS city,
           district.name AS district, village.name AS village
    FROM public.employee_addresses a
    LEFT JOIN public.indonesia_provinces province ON province.code = a.province_code
    LEFT JOIN public.indonesia_cities city ON city.code = a.city_code
    LEFT JOIN public.indonesia_districts district ON district.code = a.district_code
    LEFT JOIN public.indonesia_villages village ON village.code = a.village_code
    WHERE a.employee_id = $2
      AND EXISTS (
        SELECT 1 FROM public.app_users au
        WHERE au.user_id = $1 AND au.employee_id = a.employee_id
      )
    ORDER BY a.address_type
  `, [userId, employeeId])
  return result.rows
}
