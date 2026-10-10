import { getMe, LoginError } from '../auth/auth.service.js'
import * as repository from './profile.repository.js'

export async function getProfile(userId, repo = repository, getAuthorizedUser = getMe) {
  const user = await getAuthorizedUser(userId)
  if (user.must_change_password) {
    throw new LoginError(403, 'PASSWORD_CHANGE_REQUIRED')
  }
  const account = {
    user_id: user.id,
    email: user.email,
    status: user.status,
    roles: user.roles
  }

  if (!user.employee_id) {
    return { account, employee: null, addresses: [] }
  }

  return repo.withUserContext(userId, async (client) => {
    const row = await repo.findEmployee(client, userId, user.employee_id)
    if (!row) return { account, employee: null, addresses: [] }

    const addressRows = await repo.findAddresses(client, userId, user.employee_id)
    return {
      account,
      employee: {
        employee_id: row.id,
        employee_no: row.employee_no,
        full_name: row.full_name,
        company: row.company,
        department: row.department,
        division: row.division,
        position: row.position,
        work_location: row.work_location,
        work_email: row.work_email,
        phone: row.mobile_phone,
        employment_status: row.employment_status,
        personal_email: row.personal_email,
        birth_place: row.birth_place,
        birth_date: row.birth_date,
        gender: row.gender,
        marital_status: row.marital_status,
        emergency_contact_name: row.emergency_contact_name,
        emergency_contact_phone: row.emergency_contact_phone,
        join_date: row.join_date,
        grade: row.grade,
        employment_type: row.employment_type
      },
      addresses: addressRows.map((address) => ({
        address_type: address.address_type,
        street_address: address.street_address,
        village: address.village,
        district: address.district,
        city: address.city,
        province: address.province,
        postal_code: address.postal_code
      }))
    }
  })
}
