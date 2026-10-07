// Explicit opt-in real local DEV verification of Phase 3 (Fleet, Office Vehicle,
// KPI, Assessment) through the Node API. Synthetic data only; no production URLs,
// resets, passwords, tokens or raw SQL errors are printed.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import pg from 'pg'
import dotenv from 'dotenv'
import { backendRoot, credentialsPath, fixturePath, validateTarget, validateFixture, assertIgnoredCredentialPath } from './seed-dev.mjs'

let stage = 'local guards'
const api = 'http://localhost:3001'
const results = []
const check = (label, condition) => { assert.ok(condition, label); results.push(label) }

async function main() {
  assert.equal(process.argv.length, 2)
  dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
  validateTarget({ nodeEnv: process.env.NODE_ENV, host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: 'postgres' })
  assert.equal(process.env.DB_USER, 'armada_app_dev'); assert.ok(!process.env.DATABASE_URL); assertIgnoredCredentialPath()
  const fixture = JSON.parse(await readFile(fixturePath, 'utf8')); validateFixture(fixture)
  const lines = (await readFile(credentialsPath, 'utf8')).split(/\r?\n/)
  const password = name => lines[lines.indexOf(name) + 1]
  const [devEmployee, devHcga] = fixture.tables['public.employees']
  const kpiPeriod = fixture.config['public.kpi_periods'][0]
  const location = fixture.tables['public.work_locations'][0]

  async function request(method, path, token, body, headers = {}) {
    const binary = Buffer.isBuffer(body)
    const response = await fetch(api + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body === undefined ? {} : { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: binary ? body : JSON.stringify(body) }) })
    const type = response.headers.get('content-type') ?? ''
    return { status: response.status, headers: response.headers, body: type.includes('json') ? await response.json() : await response.text() }
  }
  const expectStatus = async (status, method, path, token, body, headers) => {
    const response = await request(method, path, token, body, headers)
    assert.equal(response.status, status, `${stage}: ${method} ${path} -> ${response.status} ${JSON.stringify(response.body).slice(0, 220)}`)
    return response.body
  }
  const ok = (method, path, token, body, headers) => expectStatus(200, method, path, token, body, headers)
  const result = async (method, path, token, body) => (await ok(method, path, token, body)).result
  const login = async name => (await ok('POST', '/api/auth/login', null, { identifier: name, password: password(name) })).access_token
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const short = stamp.slice(-6)
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')
  const pdf = Buffer.from('%PDF-1.4\n% DEV synthetic document\n')
  const fileHeaders = (name, type) => ({ 'X-File-Name': encodeURIComponent(name), 'X-File-Type': type })

  stage = 'synthetic login'
  const employee = await login('dev.employee')
  const hcga = await login('dev.hcga')
  const director = await login('dev.director')
  for (const path of ['/api/fleet/workspace', '/api/office-vehicles/workspace', '/api/kpi/operational-workspace', '/api/assessments/workspace']) await expectStatus(401, 'GET', path)
  check('unauthenticated Phase 3 routes are rejected', true)

  // ---------------- Fleet ----------------
  stage = 'Fleet authorization'
  check('employee without a fleet grant has no fleet access', (await result('GET', '/api/me/fleet-access', employee)) === false)
  await expectStatus(403, 'GET', '/api/fleet/workspace', employee)
  await expectStatus(403, 'POST', '/api/fleet/units', employee, { unit: { plate_number: 'DEV X' } })
  stage = 'Fleet units and drivers'
  const unitPayload = { plate_number: `DEV ${short}`, unit_type: 'HEAD', brand_model: 'DEV Truck', year: 2020, status: 'AKTIF', ownership_entity: 'DEV Entity', notes: 'DEV unit' }
  const unitId = await result('POST', '/api/fleet/units', hcga, { unit: unitPayload })
  await result('PUT', `/api/fleet/units/${unitId}`, hcga, { unit: { ...unitPayload, notes: 'DEV unit updated' } })
  const driverId = await result('POST', '/api/fleet/drivers', hcga, { driver: { full_name: `DEV Driver ${short}`, status: 'AKTIF', phone_primary: null, notes: 'DEV driver' }, guarantor: null })
  await result('POST', '/api/fleet/assignments', hcga, { unit_id: unitId, driver_id: driverId, notes: 'DEV assignment' })
  let fleetWorkspace = await result('GET', '/api/fleet/workspace', hcga)
  let unit = fleetWorkspace.units.find(row => row.id === unitId)
  check('unit created, updated and assigned to a driver', unit?.notes === 'DEV unit updated' && unit.current_driver?.full_name === `DEV Driver ${short}`)
  check('active assignment released through the scoped helper', (await result('POST', `/api/fleet/units/${unitId}/release-assignment`, hcga)).released === true)
  await result('PUT', `/api/fleet/units/${unitId}/status`, hcga, { status: 'PERBAIKAN' })
  await expectStatus(422, 'PUT', `/api/fleet/units/${unitId}/status`, hcga, { status: 'HILANG' })
  await result('PUT', `/api/fleet/units/${unitId}/status`, hcga, { status: 'AKTIF' })
  await result('PUT', `/api/fleet/drivers/${driverId}/status`, hcga, { status: 'AKTIF' })
  fleetWorkspace = await result('GET', '/api/fleet/workspace', hcga)
  check('release and status transitions follow legacy rules', !fleetWorkspace.units.find(row => row.id === unitId).current_driver && fleetWorkspace.units.find(row => row.id === unitId).status === 'AKTIF')

  stage = 'Fleet access grants'
  await result('PUT', `/api/fleet/access-grants/${devEmployee.id}`, hcga, { grant: true })
  check('FULL grant makes the employee a fleet editor', (await result('GET', '/api/me/fleet-access', employee)) === true)
  await result('GET', '/api/fleet/workspace', employee)
  await result('PUT', `/api/fleet/units/${unitId}/status`, employee, { status: 'AKTIF' })
  await expectStatus(403, 'PUT', `/api/fleet/access-grants/${devHcga.id}`, employee, { grant: true })
  await result('PUT', `/api/fleet/access-grants/${devEmployee.id}`, hcga, { grant: false })
  await expectStatus(403, 'GET', '/api/fleet/workspace', employee)
  check('revoked grant removes fleet access again; employees cannot grant access', (await result('GET', '/api/me/fleet-access', employee)) === false)
  await result('GET', '/api/fleet/workspace', director)
  await expectStatus(403, 'PUT', `/api/fleet/units/${unitId}/status`, director, { status: 'AKTIF' })
  check('director reads fleet but cannot edit', true)

  stage = 'Fleet service orders'
  const orderBody = { order: { unit_id: unitId, service_date: today, service_type: 'CORRECTIVE', complaint: 'DEV rem bunyi', finding: 'DEV kampas aus', km_in: 1000, km_current: 1000, status: 'GOOD', parts_ready: false, notes: 'DEV service' },
    parts: [{ part_name: 'DEV Kampas Rem', qty: 1, unit_cost: 0 }], mechanics: [{ mechanic_name: 'DEV Mekanik' }] }
  const orderId = await result('POST', '/api/fleet/service-orders', hcga, orderBody)
  await expectStatus(422, 'POST', `/api/fleet/service-orders/${orderId}/start`, hcga)
  await result('PUT', `/api/fleet/service-orders/${orderId}`, hcga, { ...orderBody, order: { ...orderBody.order, parts_ready: true } })
  await result('POST', `/api/fleet/service-orders/${orderId}/start`, hcga)
  await result('POST', `/api/fleet/service-orders/${orderId}/finish`, hcga)
  await expectStatus(422, 'POST', `/api/fleet/service-orders/${orderId}/finish`, hcga)
  const service = await result('GET', `/api/fleet/service-workspace?unit_id=${unitId}`, hcga)
  check('service order: parts gate, start, finish (repair stage DONE)', JSON.stringify(service).includes(orderId) && JSON.stringify(service).includes('DONE'))

  stage = 'Fleet tires'
  const tireId = await result('POST', '/api/fleet/tires', hcga, { tire: { serial_number: `DEV-TIRE-${short}`, brand: 'DEV', size: '11R22.5', status: 'IN_SERVICE', tire_id_code: `DEV-T-${short}` } })
  await result('POST', '/api/fleet/tire-events', hcga, { event: { tire_id: tireId, unit_id: unitId, position_code: 'FL', event_type: 'NEW_INSTALL', event_date: today, km_at_event: 1000, notes: 'DEV pasang ban' } })
  await result('POST', '/api/fleet/tire-inspections', hcga, { inspection: { tire_id: tireId, inspected_at: today, tread_depth_mm: 12, pressure_psi_before: 100, result: 'GOOD', notes: 'DEV' } })
  const tireHistory = await result('GET', `/api/fleet/tires/${tireId}/history`, hcga)
  check('tire install event and inspection are recorded in history', JSON.stringify(tireHistory).includes('NEW_INSTALL'))

  stage = 'Fleet inspections'
  const scheduleId = await result('POST', '/api/fleet/inspection-schedule', hcga, { item: { unit_id: unitId, scheduled_date: today } })
  const started = await result('POST', '/api/fleet/inspection-forms', hcga, { schedule_id: scheduleId, unit_id: unitId })
  const formId = started.id ?? started.form_id ?? started
  const form = await result('GET', `/api/fleet/inspection-forms/${formId}`, hcga)
  await result('PUT', `/api/fleet/inspection-forms/${formId}`, hcga, { form: { inspection_date: today, odometer_km: 1100, location: 'DEV Pool', mechanic_name: 'DEV Mekanik' },
    results: [], tire_readings: [], battery_readings: [], findings: [{ description: 'DEV lampu sein mati', severity: 'MINOR', tindakan: 'DEV ganti bohlam' }], submit: true })
  const saved = await result('GET', `/api/fleet/inspection-forms/${formId}`, hcga)
  check('inspection form started from schedule, saved and submitted with a finding', Boolean(form) && JSON.stringify(saved).includes('DEV lampu sein mati'))
  const findingId = (saved.findings ?? []).find(row => row.description === 'DEV lampu sein mati')?.id
  if (findingId) {
    await result('POST', `/api/fleet/findings/${findingId}/repair`, hcga)
    check('repair service order started from an inspection finding', true)
  }

  stage = 'Fleet documents'
  await expectStatus(403, 'POST', `/api/fleet/documents/files/UNIT/${unitId}`, employee, pdf, fileHeaders('DEV STNK.pdf', 'application/pdf'))
  const uploaded = await ok('POST', `/api/fleet/documents/files/UNIT/${unitId}`, hcga, pdf, fileHeaders('DEV STNK.pdf', 'application/pdf'))
  await expectStatus(400, 'POST', '/api/fleet/documents', hcga, { doc: { owner_type: 'UNIT', owner_id: driverId, doc_type: 'DEV STNK', file_path: uploaded.path } })
  const documentId = await result('POST', '/api/fleet/documents', hcga, { doc: { owner_type: 'UNIT', owner_id: unitId, doc_type: 'DEV STNK', doc_number: 'DEV-001', expiry_date: today, file_path: uploaded.path, file_name: uploaded.file_name } })
  const docs = await result('GET', `/api/fleet/documents?owner_type=UNIT&owner_id=${unitId}`, hcga)
  const inline = await ok('POST', `/api/fleet/documents/${documentId}/link`, director, { download: false })
  const download = await ok('POST', `/api/fleet/documents/${documentId}/link`, hcga, { download: true })
  const inlineFile = await fetch(inline.url); const downloadFile = await fetch(download.url)
  check('asset document upload, owner-folder guard and signed view/download links', docs.some(row => row.id === documentId) && (await inlineFile.text()) === pdf.toString() &&
    inlineFile.headers.get('content-disposition').startsWith('inline') && downloadFile.headers.get('content-disposition').startsWith('attachment'))
  await expectStatus(403, 'POST', `/api/fleet/documents/${documentId}/link`, employee, {})
  await result('DELETE', `/api/fleet/documents/${documentId}`, hcga)

  // ---------------- Office vehicle ----------------
  stage = 'Office vehicle administration'
  const stnk = await ok('POST', `/api/office-vehicles/stnk/baru-${Date.now()}/photos`, hcga, png, fileHeaders('stnk.png', 'image/png'))
  await expectStatus(403, 'POST', `/api/office-vehicles/stnk/baru-${Date.now()}/photos`, employee, png, fileHeaders('stnk.png', 'image/png'))
  const vehicleBody = { plate_number: `DEV ${short} OV`, brand_model: 'DEV Avanza', vehicle_year: 2022, color: 'Putih', status: 'aktif', current_km: 1000, current_fuel_level: 5, notes: 'DEV vehicle', stnk_number: 'DEV-STNK', stnk_expiry: '2030-01-01', stnk_photo: stnk.path }
  await expectStatus(403, 'POST', '/api/office-vehicles', employee, vehicleBody)
  await expectStatus(400, 'POST', '/api/office-vehicles', hcga, { ...vehicleBody, stnk_photo: 'other/1_x.png' })
  const vehicleId = await result('POST', '/api/office-vehicles', hcga, vehicleBody)
  check('vehicle saved by HCGA with an STNK photo; notes readable only by HCGA', (await result('GET', `/api/office-vehicles/${vehicleId}/notes`, hcga)).notes === 'DEV vehicle' &&
    (await request('GET', `/api/office-vehicles/${vehicleId}/notes`, employee)).status === 403)
  stage = 'Office vehicle usage'
  const sides = ['depan', 'belakang', 'kiri', 'kanan']
  const photo = async (folder, token = employee) => (await ok('POST', `/api/office-vehicles/${vehicleId}/photos/${folder}`, token, png, fileHeaders(`${folder}.png`, 'image/png')))
  const startPhotos = {}
  for (const side of sides) startPhotos[side] = { photo: (await photo(`body.pakai.${side}`)).path, condition: 'baik', note: '' }
  const checklistPhoto = await photo('pakai')
  check('uploader receives a preview link for an unsaved photo', (await fetch(checklistPhoto.url)).status === 200)
  const checklist = [{ key: 'dev_light', label: 'DEV Lampu', ok: true, photos: [checklistPhoto.path] }]
  await expectStatus(400, 'POST', `/api/office-vehicles/${vehicleId}/usages`, employee, { purpose: 'DEV', fuel_start: 5, tire_psi: {}, checklist: [{ key: 'x', photos: [`${unitId}/pakai/1_x.png`] }], employee_id: null, body_photos: startPhotos })
  await expectStatus(422, 'POST', `/api/office-vehicles/${vehicleId}/usages`, employee, { purpose: 'DEV', fuel_start: 5, tire_psi: {}, checklist, employee_id: null, body_photos: {} })
  await expectStatus(403, 'POST', `/api/office-vehicles/${vehicleId}/usages`, employee, { purpose: 'DEV', fuel_start: 5, tire_psi: {}, checklist, employee_id: devHcga.id, body_photos: startPhotos })
  const usageId = await result('POST', `/api/office-vehicles/${vehicleId}/usages`, employee, { purpose: `DEV meeting ${short}`, fuel_start: 5, tire_psi: { fl: 32 }, checklist, employee_id: null, body_photos: startPhotos })
  const history = await result('GET', '/api/office-vehicles/history?only_mine=true', employee)
  const ownLink = await ok('POST', '/api/office-vehicles/photos/link', employee, { path: startPhotos.depan.path ?? startPhotos.depan.photo })
  check('employee starts own usage; saved photos reopen through an authorized link', JSON.stringify(history).includes(usageId) && (await fetch(ownLink.url)).status === 200)
  await expectStatus(404, 'POST', '/api/office-vehicles/photos/link', employee, { path: stnk.path })
  await ok('POST', '/api/office-vehicles/photos/link', director, { path: stnk.path })
  const endPhotos = {}
  for (const side of sides) endPhotos[side] = { photo: (await photo(`body.kembali.${side}`)).path, condition: 'baik', note: '' }
  const fuel = await photo('bbm')
  await expectStatus(422, 'POST', `/api/office-vehicles/usages/${usageId}/end`, employee, { km_end: 900, fuel_end: 4, tire_psi: {}, checklist: [], fuel_purchased: false, fuel_purchase_amount: null, fuel_purchase_photo: null, body_photos: endPhotos })
  await result('POST', `/api/office-vehicles/usages/${usageId}/end`, employee, { km_end: 1050, fuel_end: 4, tire_psi: { fl: 31 }, checklist: [], fuel_purchased: true, fuel_purchase_amount: 100000, fuel_purchase_photo: fuel.path, body_photos: endPhotos })
  await expectStatus(409, 'POST', `/api/office-vehicles/usages/${usageId}/end`, employee, { km_end: 1060, fuel_end: 4, tire_psi: {}, checklist: [], fuel_purchased: false, fuel_purchase_amount: null, fuel_purchase_photo: null, body_photos: endPhotos })
  const detail = await result('GET', `/api/office-vehicles/usages/${usageId}`, employee)
  check('usage end records km, fuel purchase and return photos; ending twice is refused', detail.status !== 'active' && Number(detail.km_end) === 1050 && detail.fuel_purchase_photo === fuel.path)
  stage = 'Office vehicle oil and recap'
  const oilId = await result('POST', `/api/office-vehicles/${vehicleId}/oil-changes`, hcga, { changed_at: today, km_at_change: 1050, note: 'DEV oli' })
  await result('PUT', `/api/office-vehicles/oil-changes/${oilId}`, hcga, { changed_at: today, km_at_change: 1040, note: 'DEV oli koreksi' })
  await expectStatus(403, 'POST', `/api/office-vehicles/${vehicleId}/oil-changes`, employee, { changed_at: today, km_at_change: 1, note: null })
  const oil = await result('GET', `/api/office-vehicles/${vehicleId}/oil-changes`, hcga)
  const [year, month] = today.split('-').map(Number)
  await result('GET', `/api/office-vehicles/recap?year=${year}&month=${month}`, director)
  await result('GET', `/api/office-vehicles/usage-batch?year=${year}&month=${month}`, hcga)
  await expectStatus(403, 'GET', `/api/office-vehicles/recap?year=${year}&month=${month}`, employee)
  check('oil change record/update, history and monthly recap (HCGA/director only)', oil[0]?.id === oilId && Number(oil[0].km_at_change) === 1040)

  // ---------------- KPI ----------------
  stage = 'KPI template'
  const position = 'Development Employee'
  const targets = Array.from({ length: 5 }, (_, index) => ({ name: `DEV Target ${index + 1}`, weight: 16, target_value: 100, unit: '%', frequency: 'monthly' }))
  const parameters = [
    { name: 'DEV Pencapaian Target Utama Jabatan', category: 'Hasil Kerja', weight: 80, target: 100, unit: '%', direction: 'higher_better', source: 'manual', definition: 'DEV target utama', formula_text: 'DEV realisasi/target', source_document: 'DEV laporan', evidence_required: false, rubric_json: { targets }, sort_order: 1 },
    { name: 'DEV Perilaku Kerja', category: 'Perilaku & Kompetensi', weight: 20, target: 5, unit: 'skor', direction: 'higher_better', source: 'behavior', definition: 'DEV perilaku', formula_text: 'DEV skor atasan', source_document: 'DEV observasi', evidence_required: false, sort_order: 2 }]
  await expectStatus(403, 'POST', '/api/kpi/templates', employee, { position_name: position, effective_from: '2026-09-01', change_note: 'DEV template', parameters })
  await expectStatus(422, 'POST', '/api/kpi/templates', hcga, { position_name: position, effective_from: '2026-09-01', change_note: 'DEV template', parameters: [{ ...parameters[0], weight: 50 }] })
  const version = await result('POST', '/api/kpi/templates', hcga, { position_name: position, effective_from: '2026-09-01', change_note: `DEV template ${short}`, parameters })
  check('KPI template versioned with the legacy 100% / 80% objective rules', Number(version) >= 1)

  stage = 'KPI review flow'
  const myKpi = await result('GET', '/api/me/kpi/workspace', hcga)
  const templateRows = myKpi.templates.filter(row => row.position_name === position)
  const snapshot = await result('GET', `/api/kpi/attendance-snapshot?employee_id=${devEmployee.id}&start=${kpiPeriod.start_date}&end=${kpiPeriod.end_date}`, hcga)
  await expectStatus(403, 'GET', `/api/kpi/attendance-snapshot?employee_id=${devHcga.id}&start=${kpiPeriod.start_date}&end=${kpiPeriod.end_date}`, employee)
  const measurements = templateRows.map(row => ({ parameter_id: row.id, actual: row.source === 'behavior' ? 4 : 90, evidence: 'DEV bukti' }))
  await expectStatus(422, 'POST', '/api/kpi/reviews', employee, { employee_id: devHcga.id, period_id: kpiPeriod.id, review_type: 'periodic', notes: null, measurements })
  const existingReview = myKpi.reviews.find(row => row.employee_id === devEmployee.id && row.period_start === kpiPeriod.start_date)
  let reviewId = existingReview?.id
  if (!existingReview || existingReview.status === 'draft') {
    await result('POST', '/api/kpi/reviews', hcga, { employee_id: devEmployee.id, period_id: kpiPeriod.id, review_type: 'periodic', notes: 'DEV KPI', measurements })
    reviewId = (await result('GET', '/api/me/kpi/workspace', hcga)).reviews.find(row => row.employee_id === devEmployee.id && row.period_start === kpiPeriod.start_date).id
    await result('POST', `/api/kpi/reviews/${reviewId}/submit`, hcga)
    const outOfScope = await request('POST', `/api/kpi/reviews/${reviewId}/director-approve`, director, { note: 'DEV' })
    check('Director KPI approval stays limited to the Director reporting chain (legacy scope)', outOfScope.status === 422 && /lingkup keputusan Direktur/.test(outOfScope.body.message))
    await expectStatus(403, 'POST', `/api/kpi/reviews/${reviewId}/approve`, employee)
    await result('POST', `/api/kpi/reviews/${reviewId}/approve`, hcga)
  }
  if ((await result('GET', '/api/me/kpi/workspace', employee)).reviews.find(row => row.id === reviewId)?.status === 'published') await result('POST', `/api/kpi/reviews/${reviewId}/acknowledge`, employee)
  const ownKpi = (await result('GET', '/api/me/kpi/workspace', employee)).reviews.find(row => row.id === reviewId)
  check('manager draft -> submit -> HCGA publish -> employee acknowledgement', ownKpi?.status === 'acknowledged' && Number(ownKpi.total_score) > 0 && typeof snapshot === 'object')
  await expectStatus(404, 'POST', `/api/kpi/reviews/${reviewId}/acknowledge`, employee)

  stage = 'KPI operational cycle'
  let operational = await result('GET', '/api/kpi/operational-workspace', hcga)
  if (operational.available_periods.some(row => row.id === kpiPeriod.id)) {
    await expectStatus(403, 'POST', `/api/kpi/periods/${kpiPeriod.id}/open`, employee)
    check('HCGA opens the KPI period for eligible employees', (await result('POST', `/api/kpi/periods/${kpiPeriod.id}/open`, hcga)) >= 2)
    operational = await result('GET', '/api/kpi/operational-workspace', hcga)
  }
  const document = operational.documents.find(row => row.employee_id === devEmployee.id && row.period_id === kpiPeriod.id)
  assert.ok(document, 'operational KPI document for the DEV employee')
  if (!document.published_at) {
    const targetEntry = document.entries.find(entry => (entry.target_items ?? []).length)
    if (targetEntry && !document.employee_submitted_at) {
      const evidenceId = await result('POST', `/api/kpi/target-items/${targetEntry.target_items[0].id}/evidence`, hcga, { entry_date: kpiPeriod.start_date, description: 'DEV bukti target', status: 'Ya', note: null })
      await expectStatus(403, 'POST', `/api/kpi/target-items/${targetEntry.target_items[0].id}/evidence`, employee, { entry_date: kpiPeriod.start_date, description: 'DEV', status: 'Ya', note: null })
      const evidence = await result('GET', `/api/kpi/target-items/${targetEntry.target_items[0].id}/evidence`, hcga)
      check('HCGA evidence entries are recorded for target items', JSON.stringify(evidence).includes(evidenceId))
      await result('PUT', `/api/kpi/cycle-reviews/${document.id}/target-items`, hcga, { parameter_id: targetEntry.parameter_id,
        items: targetEntry.target_items.map(item => ({ item_key: item.item_key, actual: 90, evidence: 'DEV bukti', note: null })) })
    }
    if (!document.employee_submitted_at) {
      const entries = document.entries.filter(entry => entry.input_role === 'employee' && !(entry.target_items ?? []).length).map(entry => ({ parameter_id: entry.parameter_id, actual: 90, evidence: 'DEV bukti', note: null }))
      await result('PUT', `/api/kpi/cycle-reviews/${document.id}/realization`, hcga, { entries, submit: true, takeover_reason: 'Diisi HCGA sebagai sumber resmi realisasi target' })
    }
    if (!document.system_pulled_at) await result('POST', `/api/kpi/cycle-reviews/${document.id}/pull-system`, hcga)
    await expectStatus(403, 'POST', `/api/kpi/cycle-reviews/${document.id}/finalize`, employee)
    if (!document.manager_submitted_at) {
      const scores = document.entries.filter(entry => entry.input_role === 'manager').map(entry => ({ parameter_id: entry.parameter_id, score: 4, note: 'DEV catatan atasan' }))
      await expectStatus(422, 'PUT', `/api/kpi/cycle-reviews/${document.id}/manager-scores`, employee, { scores, submit: true })
      await result('PUT', `/api/kpi/cycle-reviews/${document.id}/manager-scores`, hcga, { scores, submit: true })
    }
    check('operational KPI finalized by HCGA after realization, system snapshot and manager scores', Number(await result('POST', `/api/kpi/cycle-reviews/${document.id}/finalize`, hcga)) > 0)
  }
  const periodDetail = await result('GET', `/api/kpi/periods/${kpiPeriod.id}/detail?employee_id=${devEmployee.id}`, employee)
  const othersDetail = await result('GET', `/api/kpi/periods/${kpiPeriod.id}/detail?employee_id=${devHcga.id}`, employee)
  check('employee reads only own KPI period detail (other documents filtered by SQL)', periodDetail.documents.some(row => row.employee_id === devEmployee.id) && othersDetail.documents.length === 0)
  const governance = await result('GET', '/api/kpi/governance', director)
  // Legacy rule: a new assignment closes the previous one at effective_from - 1,
  // so a same-day rerun is refused by the matrix date check (no change applied).
  const evaluator = await request('POST', '/api/kpi/evaluators', hcga, { employee_id: devEmployee.id, evaluator_id: devHcga.id, step: 'supervisor', effective_from: today, required: true, note: 'DEV penilai' })
  assert.ok(evaluator.status === 200 || (evaluator.status === 422 && JSON.stringify(await result('GET', '/api/kpi/governance', hcga)).includes(devHcga.id)), 'KPI evaluator assignment')
  await expectStatus(403, 'POST', '/api/kpi/evaluators', director, { employee_id: devEmployee.id, evaluator_id: devHcga.id, step: 'supervisor', effective_from: kpiPeriod.start_date, required: true, note: null })
  check('KPI governance: director reads, HCGA maintains evaluators (structure unchanged)', typeof governance === 'object')

  stage = 'Fleet KPI evidence'
  const kpiItems = await result('GET', `/api/fleet/employees/${devEmployee.id}/kpi-items`, hcga)
  if (Array.isArray(kpiItems) && kpiItems.length) {
    await expectStatus(403, 'POST', `/api/fleet/service-orders/${orderId}/kpi-evidence`, director, { target_item_id: kpiItems[0].target_item_id })
    // Known V17.37 defect (not changed here): the function inserts status 'DONE'
    // while kpi_evidence_entries only allows 'Ya'/'Tidak'. The API must fail
    // cleanly and the transaction must roll back the service-order flag.
    const evidence = await request('POST', `/api/fleet/service-orders/${orderId}/kpi-evidence`, hcga, { target_item_id: kpiItems[0].target_item_id })
    const services = await result('GET', `/api/fleet/service-workspace?unit_id=${unitId}`, hcga)
    const order = JSON.stringify(services).includes('"kpi_evidence_recorded":true')
    check('legacy service KPI evidence defect surfaces as INVALID_VALUE and rolls back', evidence.status === 422 && evidence.body.error === 'INVALID_VALUE' && !order)
  }

  // ---------------- Assessment ----------------
  stage = 'Assessment V2'
  await expectStatus(403, 'GET', '/api/assessments/eligibility', employee)
  await result('GET', '/api/assessments/eligibility', hcga)
  const workspace = await result('GET', '/api/assessments/workspace', hcga)
  const active = (workspace.assessments ?? []).filter(row => row.employee_id === devEmployee.id && !['COMPLETED', 'CANCELLED', 'REJECTED'].includes(row.status))
  for (const row of active) await result('POST', `/api/assessments/${row.id}/actions`, hcga, { action: 'cancel', note: 'DEV rerun cleanup' })
  const runAssessment = async kind => {
    const id = await result('POST', '/api/assessments', hcga, { employee_id: devEmployee.id, kind, start: kpiPeriod.start_date, end: kpiPeriod.end_date, effective_date: today })
    await expectStatus(422, 'POST', `/api/assessments/${id}/actions`, employee, { action: 'submit_setup', note: null })
    await result('POST', `/api/assessments/${id}/actions`, hcga, { action: 'submit_setup', note: null })
    for (const component of ['competency', 'quality', 'behaviour']) {
      const entries = (await result('GET', `/api/assessments/${id}`, hcga)).scores.filter(row => row.component === component).map(row => ({ indicator_code: row.indicator_code, rating: 85, comment: 'DEV penilaian atasan' }))
      await result('PUT', `/api/assessments/${id}/scores`, hcga, { component, entries })
    }
    await expectStatus(422, 'PUT', `/api/assessments/${id}/scores`, employee, { component: 'quality', entries: [] })
    await result('POST', `/api/assessments/${id}/actions`, hcga, { action: 'supervisor_submit', note: 'DEV atasan' })
    const admin = (await result('GET', `/api/assessments/${id}`, hcga)).scores.filter(row => row.component === 'administration').map(row => ({ indicator_code: row.indicator_code, rating: 90, comment: 'DEV administrasi' }))
    await result('PUT', `/api/assessments/${id}/scores`, hcga, { component: 'administration', entries: admin })
    await result('PUT', `/api/assessments/${id}/interview`, hcga, { summary: 'DEV ringkasan wawancara karyawan', recommendation: 'RECOMMENDED' })
    return { id, status: await result('POST', `/api/assessments/${id}/actions`, hcga, { action: 'hcga_finalize', note: 'DEV rekomendasi HCGA' }) }
  }
  const threeMonth = await runAssessment('THREE_MONTH')
  const own = await result('GET', `/api/assessments/${threeMonth.id}`, employee)
  check('three-month assessment: setup -> supervisor -> HCGA consolidation -> COMPLETED', threeMonth.status === 'COMPLETED' && Boolean(own))
  await expectStatus(403, 'GET', `/api/assessments/${threeMonth.id}/../eligibility`, employee)
  const salary = await runAssessment('SALARY_REVIEW')
  check('salary review routes to the Director after HCGA', salary.status === 'SUBMITTED_TO_DIRECTOR')
  await expectStatus(422, 'POST', `/api/assessments/${salary.id}/actions`, hcga, { action: 'director_approve', note: 'DEV keputusan' })
  await expectStatus(422, 'POST', `/api/assessments/${salary.id}/actions`, director, { action: 'director_approve', note: 'x' })
  check('Director approval completes the salary review', (await result('POST', `/api/assessments/${salary.id}/actions`, director, { action: 'director_approve', note: 'DEV disetujui direktur' })) === 'COMPLETED')
  await expectStatus(403, 'POST', `/api/assessments/${salary.id}/admin-actions`, director, { action: 'duplicate', payload: {} })

  stage = 'Organizational assessment'
  // Rerun safety: close cycles left open by an interrupted earlier DEV run.
  for (let leftover = (await result('GET', '/api/org-assessments/workspace', hcga)).active_cycle; leftover?.code?.startsWith('DEV-ORG-');
    leftover = (await result('GET', '/api/org-assessments/workspace', hcga)).active_cycle) await result('POST', `/api/org-assessments/cycles/${leftover.id}/close`, hcga)
  const cycle = await result('POST', '/api/org-assessments/cycles', hcga, { code: `DEV-ORG-${stamp}`, start_date: kpiPeriod.start_date, end_date: today })
  const cycleId = cycle.id ?? cycle.cycle_id
  await expectStatus(403, 'POST', `/api/org-assessments/cycles/${cycleId}/open`, employee)
  check('cycle opened with responses for active non-executive employees', (await result('POST', `/api/org-assessments/cycles/${cycleId}/open`, hcga)).responses_created >= 2)
  const mine = await result('GET', '/api/org-assessments/workspace', employee)
  const response = mine.my_response
  const questions = response.questions ?? []
  await expectStatus(422, 'POST', `/api/org-assessments/responses/${response.id}/submit`, employee)
  await result('PUT', `/api/org-assessments/responses/${response.id}/answers`, employee, { answers: questions.map(row => ({ question_id: row.id, answer_text: 'DEV jawaban' })) })
  await result('POST', `/api/org-assessments/responses/${response.id}/submit`, employee)
  await expectStatus(409, 'PUT', `/api/org-assessments/responses/${response.id}/answers`, employee, { answers: [] })
  await expectStatus(403, 'PUT', `/api/org-assessments/responses/${response.id}/interview`, employee, { answers: [], mark_done: true })
  await result('PUT', `/api/org-assessments/responses/${response.id}/interview`, hcga, { answers: questions.map(row => ({ question_id: row.id, answer_text: 'DEV catatan HCGA' })), mark_done: true })
  await result('POST', `/api/org-assessments/responses/${response.id}/reviewed`, hcga)
  const finding = await result('POST', '/api/org-assessments/findings', hcga, { cycle_id: cycleId, response_id: response.id, division_name: 'DEV Division', category: 'SOP', finding_text: 'DEV temuan', root_cause: 'DEV akar masalah', priority: 'Tinggi' })
  const findingRowId = finding.id ?? finding
  const recommendation = await result('POST', '/api/org-assessments/recommendations', hcga, { finding_id: findingRowId, kebutuhan: 'DEV kebutuhan', rekomendasi: 'DEV rekomendasi', pic_employee_id: null, target_date: today, status: 'open' })
  const recap = await result('GET', `/api/org-assessments/cycles/${cycleId}/recap`, director)
  await expectStatus(403, 'GET', `/api/org-assessments/cycles/${cycleId}/recap`, employee)
  check('response answered/submitted, HCGA interview/review, finding + recommendation, director recap', JSON.stringify(recap).includes('DEV temuan'))
  await result('DELETE', `/api/org-assessments/recommendations/${recommendation.id}`, hcga)
  await result('POST', `/api/org-assessments/cycles/${cycleId}/close`, hcga)

  // ---------------- Regression and runtime privileges ----------------
  stage = 'Phase 0-2 regression'
  await ok('GET', '/health'); await ok('GET', '/api/me/profile', employee); await ok('GET', '/api/employees', hcga)
  await expectStatus(403, 'GET', '/api/employees', employee)
  await ok('GET', '/api/me/attendance/today', employee); await ok('GET', '/api/me/leave/summary?year=' + today.slice(0, 4), employee)
  await ok('GET', '/api/me/requests/types', employee); await ok('GET', '/api/recruitment/workspace', hcga); await ok('GET', '/api/me/travel', employee)
  await ok('GET', '/api/me/inventory', employee); await ok('GET', '/api/me/training', employee)
  check('Auth/Profile/Directory/Attendance/Leave/Request/Phase 2 regression endpoints respond', true)

  stage = 'runtime privileges'
  const runtime = new pg.Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD })
  await runtime.connect()
  try {
    const denied = async sql => { try { await runtime.query(sql); return false } catch (error) { return error.code === '42501' } }
    check('runtime role has no direct Phase 3 table access', await denied('SELECT 1 FROM public.fleet_units LIMIT 1') && await denied('SELECT 1 FROM public.kpi_reviews LIMIT 1') &&
      await denied('SELECT 1 FROM public.office_vehicle_usages LIMIT 1') && await denied('SELECT 1 FROM public.employee_confirmation_assessments LIMIT 1'))
    check('ungranted legacy overload and internal helpers are not executable', (await runtime.query("SELECT has_function_privilege('public.list_fleet_mechanics()','EXECUTE') AS a, has_function_privilege('public.hcga_mark_inventory_returned(uuid,text,text,uuid)','EXECUTE') AS b")).rows.every(row => !row.a && !row.b))
    let fleetDenied = false
    try { await runtime.query('SELECT public.get_fleet_workspace()') } catch (error) { fleetDenied = error.code === 'P0001' }
    check('without a user context the legacy checks deny fleet data', fleetDenied)
  } finally { await runtime.end() }

  console.log('Phase 3 DEV verification passed: ' + results.length + ' checks.')
  for (const label of results) console.log(' - ' + label)
}

main().catch(error => {
  console.error('Phase 3 DEV verification failed at stage: ' + stage + '. ' + (error instanceof assert.AssertionError ? error.message.split('\n')[0] : 'Unexpected local error: ' + (error?.message ?? '').slice(0, 160)))
  process.exitCode = 1
})
