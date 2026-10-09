export { withUserContext } from '../../database/transaction.js'

export async function findEmployee(client, userId, employeeId) {
  const result = await client.query(`
    SELECT e.id, e.employee_no, e.full_name, e.work_email, e.mobile_phone,
           e.personal_email, e.birth_place,
           to_char(e.birth_date, 'YYYY-MM-DD') AS birth_date,
           e.gender, e.marital_status, e.emergency_contact_name,
           e.emergency_contact_phone,
           to_char(e.join_date, 'YYYY-MM-DD') AS join_date,
           e.grade, e.employment_type,
           coalesce(e.lifecycle_status, e.status::text) AS employment_status,
           e.company, e.department, e.division, e.position, e.work_location
    FROM public.employee_directory e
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
