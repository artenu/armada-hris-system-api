import { getMe, LoginError } from '../auth/auth.service.js'
import * as repository from './operations.repository.js'
export const isHcga = user => user.roles.some(role => role.role==='super_admin' || (role.role==='function_admin' && role.function_code==='HCGA'))
const rules = [
 [/^OPS_FORBIDDEN$|^Hanya atasan|^Tidak memiliki akses|^Hanya HCGA/,403,'FORBIDDEN'],
 // A correction needs an existing daily record; reporting this as NOT_FOUND read
 // "Pengajuan ... tidak ditemukan" to the employee, which hid what to do next.
 [/^Data absensi pada tanggal/,422,'ATTENDANCE_DAY_MISSING'],
 [/^OPS_NOT_FOUND$|^Pengajuan tidak ditemukan|^Data kehadiran asal/,404,'NOT_FOUND'],
 [/^Akun belum terhubung/,422,'EMPLOYEE_NOT_LINKED'],
 [/^Masih ada pengajuan koreksi aktif/,409,'CORRECTION_ALREADY_PENDING'],
 [/^Periode absensi sudah dikunci/,409,'ATTENDANCE_PERIOD_LOCKED'],
 [/^Pengajuan sudah diproses|^Pengajuan sudah dibatalkan|^Pengajuan berstatus/,409,'REQUEST_STATE_CONFLICT'],
 [/^Hanya pemohon/,403,'FORBIDDEN'],
 [/^Pengajuan tidak bisa diproses: atasan/,422,'MANAGER_REQUIRED'],
 [/^Saldo cuti tidak mencukupi/,422,'INSUFFICIENT_LEAVE_BALANCE'],
 [/^LEAVE_INTERVAL_OVERLAP$/,409,'LEAVE_INTERVAL_OVERLAP'],
 [/^LEAVE_INTERVAL_INVALID$/,422,'INVALID_OPERATION'],
 [/^Rentang hanya berisi hari OFF/,422,'NO_WORK_DAYS'],
 [/^Cuti tahunan lintas tahun/,422,'ANNUAL_LEAVE_CROSSES_YEAR'],
 [/^Jam keluar harus setelah jam masuk/,422,'CORRECTION_TIME_INVALID'],
 [/^Tanggal koreksi belum tersedia/,422,'CORRECTION_DATE_INVALID'],
 [/^Alasan ambil alih/,422,'TAKEOVER_REASON_REQUIRED'],
 [/^Jenis layanan tidak tersedia|^Gunakan pengajuan khusus/,422,'REQUEST_TYPE_UNAVAILABLE'],
 [/^Alasan|^Keputusan tidak valid|^Rentang tanggal tidak valid|^Tanggal selesai|^Jenis pengajuan tidak valid/,422,'INVALID_OPERATION']
]
export function operationError(error) {
 if (error instanceof LoginError) return error
 if (error?.code==='P0001') {
  const rule = rules.find(([pattern]) => pattern.test(error.message))
  if (rule) return new LoginError(rule[1],rule[2])
 }
 return new LoginError(500,'OPERATIONS_UNAVAILABLE')
}

// Explicit API boundary; SQL wrappers repeat ownership/reviewer checks in depth.
export async function operate(userId, descriptor, input, repo=repository, authorize=getMe) {
 const user = await authorize(userId)
 if (user.must_change_password) throw new LoginError(403,'PASSWORD_CHANGE_REQUIRED')
 if (!user.employee_id) throw new LoginError(422,'EMPLOYEE_NOT_LINKED')
 const { action, domain, inbox=false, decision } = descriptor
 if (inbox && domain!=='leave' && !isHcga(user)) throw new LoginError(403,'FORBIDDEN')
 try {
  return await repo.withUserContext(userId, async client => {
   if (inbox && domain==='leave' && !isHcga(user) && !await repo.call(client,'canReview')) throw new LoginError(403,'FORBIDDEN')
   if (action==='list' || action==='detail') {
    const items = await repo.call(client,'list',[domain,inbox,input.id ?? null])
    if (action==='detail') { if (!items.length) throw new LoginError(404,'NOT_FOUND'); return { request: items[0] } }
    return { items }
   }
   if (action==='types') return { items: await repo.call(client,'types') }
   if (action==='schedule') return await repo.call(client,'schedule',[input.date])
   if (action==='summary') return { ...await repo.call(client,'summary',[input.year]), can_approve: await repo.call(client,'canReview') }
   if (action==='preview') return await repo.call(client,'preview',[input.start_date,input.end_date])
   if (action==='leave') {
    // Serialize balance checks/reservations for accounts linked to the same employee.
    await repo.call(client,'lock',['leave:'+user.employee_id])
    return await repo.call(client,'leave',[input.leave_type,input.start_date,input.end_date,input.reason])
   }
   if (action==='correction') return { id: await repo.call(client,'correction',[input.date,input.first_in ?? null,input.last_out ?? null,input.status,input.reason]), status:'submitted' }
   if (action==='request') return { id: await repo.call(client,'request',[input.type_code,input.title,input.details]), status:'submitted' }
   if (action==='cancel') return await repo.call(client,'cancel',[input.id,input.reason])
   if (action==='decision') {
    const items = await repo.call(client,'list',[domain,true,input.id])
    if (!items.length) throw new LoginError(403,'FORBIDDEN')
    if (!items[0].can_decide) throw new LoginError(['submitted','in_review'].includes(items[0].status)?403:409,
      ['submitted','in_review'].includes(items[0].status)?'FORBIDDEN':'REQUEST_STATE_CONFLICT')
    return await repo.call(client,'decision',[input.id,domain,decision,input.note ?? null,input.takeover_reason ?? null])
   }
   throw new LoginError(400,'INVALID_REQUEST')
  })
 } catch (error) { throw operationError(error) }
}
