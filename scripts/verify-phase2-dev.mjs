// Explicit opt-in real local DEV verification of Phase 2 (Recruitment, HCGA,
// Inventory, Training, Travel). Synthetic data only; no production URLs, resets,
// passwords, tokens or raw SQL errors are printed.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import pg from 'pg'
import dotenv from 'dotenv'
import { backendRoot, credentialsPath, fixturePath, validateTarget, validateFixture, assertIgnoredCredentialPath } from './seed-dev.mjs'

let stage = 'local guards'
const api = process.env.DEV_API_BASE_URL ?? 'http://localhost:3001'
const results = []
const check = (label, condition) => { assert.ok(condition, label); results.push(label) }

async function main() {
  assert.equal(process.argv.length, 2)
  assert.match(api, /^http:\/\/localhost:300[12]$/)
  dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
  validateTarget({ nodeEnv: process.env.NODE_ENV, host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: 'postgres' })
  assert.equal(process.env.DB_USER, 'armada_app_dev'); assert.ok(!process.env.DATABASE_URL); assertIgnoredCredentialPath()
  const fixture = JSON.parse(await readFile(fixturePath, 'utf8')); validateFixture(fixture)
  const lines = (await readFile(credentialsPath, 'utf8')).split(/\r?\n/)
  const password = name => lines[lines.indexOf(name) + 1]
  const [devEmployee, devHcga] = fixture.tables['public.employees']
  const reference = table => fixture.tables[table][0].id

  async function request(method, path, token, body, headers = {}) {
    const binary = Buffer.isBuffer(body)
    const response = await fetch(api + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body === undefined ? {} : { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: binary ? body : JSON.stringify(body) }) })
    const type = response.headers.get('content-type') ?? ''
    return { status: response.status, body: type.includes('json') ? await response.json() : await response.text() }
  }
  const expectStatus = async (status, method, path, token, body, headers) => {
    const response = await request(method, path, token, body, headers)
    assert.equal(response.status, status, `${stage}: ${method} ${path} -> ${response.status} ${JSON.stringify(response.body).slice(0, 160)}`)
    return response.body
  }
  const ok = (method, path, token, body, headers) => expectStatus(200, method, path, token, body, headers)
  const login = async name => (await ok('POST', '/api/auth/login', null, { identifier: name, password: password(name) })).access_token
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)
  const plusDays = days => new Date(Date.now() + 7 * 3600000 + days * 86400000).toISOString().slice(0, 10)
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)

  stage = 'synthetic login'
  const employee = await login('dev.employee')
  const hcga = await login('dev.hcga')
  await expectStatus(401, 'POST', '/api/auth/login', null, { identifier: 'dev.disabled', password: password('dev.disabled') })
  check('unauthenticated Phase 2 routes are rejected', (await request('GET', '/api/recruitment/workspace')).status === 401 && (await request('GET', '/api/me/travel')).status === 401)
  const caps = await ok('GET', '/api/me/capabilities', hcga)
  check('capabilities reflect server roles', caps.hcga === true && caps.director === false && (await ok('GET', '/api/me/capabilities', employee)).hcga === false)

  // ---------------- A. Recruitment ----------------
  stage = 'Recruitment authorization'
  await expectStatus(403, 'GET', '/api/recruitment/workspace', employee)
  await expectStatus(403, 'POST', '/api/recruitment/candidates', employee, { candidate_name: 'DEV X', position_level: 'staf', position_type: 'baru' })
  const departments = (await ok('GET', '/api/recruitment/reference/departments', hcga)).items
  check('recruitment reference data is scoped and available to HCGA', departments.some(row => row.code === 'DEV-DEPT'))
  stage = 'Recruitment requisition'
  const requisitionTitle = `DEV E2E Analyst ${stamp}`
  const requisition = await ok('POST', '/api/recruitment/requisitions', hcga, { requester_employee_id: devEmployee.id, position_title: requisitionTitle,
    department_id: departments[0].id, headcount: 1, target_start_date: plusDays(30), employment_relationship: 'pkwt', pkwt_duration: '12 bulan',
    reason_type: 'penambahan', workload_basis: 'DEV workload', qual_education: 'DEV S1' })
  await ok('POST', `/api/recruitment/requisitions/${requisition.id}/verify`, hcga)
  stage = 'Recruitment candidate'
  const candidate = await ok('POST', '/api/recruitment/candidates', hcga, { candidate_name: `DEV E2E Candidate ${stamp}`, position_level: 'staf',
    department_id: departments[0].id, position_type: 'baru', screening_date: today, short_address: 'DEV Simulation Lane', phone_no: null, requisition_id: requisition.id })
  await ok('POST', `/api/recruitment/candidates/${candidate.id}/statuses`, hcga, { status: 'screening', status_date: today, note: 'DEV screening' })
  await ok('PUT', `/api/recruitment/candidates/${candidate.id}/profile`, hcga, { birth_place: 'DEV City', email: 'dev.candidate@example.test',
    education_history: [{ jenjang: 'S1', institusi: 'DEV University', jurusan: 'DEV', tahun_lulus: '2020', nilai: '3.5' }], screen_willing_mon_sat: true })
  let workspace = await ok('GET', '/api/recruitment/workspace', hcga)
  let row = workspace.candidates.find(item => item.id === candidate.id)
  const requisitionRow = workspace.requisitions.find(item => item.id === requisition.id)
  check('requisition verified and posted', requisitionRow.status === 'diverifikasi' && requisitionRow.posting_status === 'tayang' && requisitionRow.applicant_count === 1)
  check('candidate lifecycle: initial status, screening, checklist and profile', row.history.map(item => item.status).join(',') === 'lamaran,screening' && row.checklist.length === 8 && row.profile.birth_place === 'DEV City')

  stage = 'Candidate public self-fill'
  const selfFill = await ok('POST', `/api/recruitment/candidates/${candidate.id}/self-fill-link`, hcga)
  await expectStatus(404, 'GET', '/api/public/candidate/self-fill/' + 'f'.repeat(40))
  await expectStatus(400, 'GET', '/api/public/candidate/self-fill/short')
  const form = await ok('GET', `/api/public/candidate/self-fill/${selfFill.token}`)
  check('public self-fill returns only the candidate draft (no ids, tokens or HCGA metadata)', form.candidate_name.startsWith('DEV E2E Candidate') &&
    !('id' in form.draft) && !('candidate_id' in form.draft) && !('self_fill_token' in form.draft) && !('filled_by' in form.draft) && form.draft.birth_place === 'DEV City')
  await ok('GET', `/api/public/candidate/self-fill/${selfFill.token}/regions/provinces`)
  await expectStatus(422, 'POST', `/api/public/candidate/self-fill/${selfFill.token}`, null, { consent: false })
  await ok('POST', `/api/public/candidate/self-fill/${selfFill.token}`, null, { consent: true, birth_place: 'DEV City Updated', current_status: 'DEV fresh graduate' })
  check('submitted self-fill link closes (state conflict) and stops region access', (await request('GET', `/api/public/candidate/self-fill/${selfFill.token}`)).status === 409 &&
    (await request('GET', `/api/public/candidate/self-fill/${selfFill.token}/regions/provinces`)).status === 404)
  check('public self-fill cannot reach internal HCGA data', (await request('GET', `/api/recruitment/workspace?token=${selfFill.token}`)).status === 401)

  stage = 'Candidate online tests'
  const session = await ok('POST', `/api/recruitment/candidates/${candidate.id}/test-session-link`, hcga)
  const testSession = await ok('GET', `/api/public/candidate/tests/${session.token}`)
  check('test session lists only module states', testSession.modules.length === 4 && testSession.next_module_key === 'eq' && testSession.modules.every(item => Object.keys(item).sort().join() === 'module_key,status,test_type'))
  await ok('GET', `/api/public/candidate/tests/${session.token}/modules/eq`)
  const answers = Object.fromEntries(Array.from({ length: 40 }, (_, index) => ['eq-' + (index + 1), 4]))
  const submitted = await ok('POST', `/api/public/candidate/tests/${session.token}/modules/eq`, null, { answers })
  check('test submission returns progress only (no scores)', submitted.done === false && submitted.next_module_key === 'gca' && !('result' in submitted))
  await expectStatus(409, 'POST', `/api/public/candidate/tests/${session.token}/modules/eq`, null, { answers })
  const offline = await ok('POST', `/api/recruitment/candidates/${candidate.id}/offline-tests`, hcga, { test_type: 'DEV Psikotes Offline', manual_score: '80', manual_date: today, manual_note: 'DEV' })
  await ok('DELETE', `/api/recruitment/test-assignments/${offline.id}`, hcga)
  await ok('PUT', `/api/recruitment/candidates/${candidate.id}/test-conclusion`, hcga, { status: 'lulus', note: 'DEV conclusion' })
  row = (await ok('GET', '/api/recruitment/workspace', hcga)).candidates.find(item => item.id === candidate.id)
  check('SQL scored the online module; offline result deleted; conclusion stored', row.test_assignments.find(item => item.module_key === 'eq').result?.overall >= 0 &&
    !row.test_assignments.some(item => item.id === offline.id) && row.test_conclusion_status === 'lulus')
  await ok('PUT', `/api/recruitment/document-checklist/${row.checklist[0].id}`, hcga, { status: 'lengkap', note: 'DEV KTP (fictional)' })

  stage = 'Recruitment interview'
  await ok('POST', `/api/recruitment/candidates/${candidate.id}/interviews`, hcga, { interview_date: today, hcga_interviewer_id: devHcga.id, user_interviewer_id: devEmployee.id })
  row = (await ok('GET', '/api/recruitment/workspace', hcga)).candidates.find(item => item.id === candidate.id)
  const interview = row.interview
  await expectStatus(422, 'POST', `/api/recruitment/interviews/${interview.id}/finalize`, hcga, { recommendation: 'direkomendasikan' })
  for (const score of interview.scores) await ok('PUT', `/api/recruitment/interview-scores/${score.id}`, hcga, { score: 4, evidence_text: 'DEV evidence ' + score.aspect_key })
  const final = await ok('POST', `/api/recruitment/interviews/${interview.id}/finalize`, hcga, { recommendation: 'direkomendasikan', followup_note: 'DEV follow-up' })
  check('interview finalization keeps legacy scoring (all 4 -> 80, grade B)', final.na_score === 80 && final.grade === 'B' && final.mandatory_met === true)

  stage = 'Recruitment letters and offering'
  const invitation = await ok('POST', `/api/recruitment/candidates/${candidate.id}/interview-letters`, hcga, { test_type: 'Wawancara', schedule_at: new Date().toISOString(),
    timezone_label: 'WIB', location_or_link: 'DEV Room', hcga_contact: 'DEV HCGA', required_documents: ['KTP Asli'], issued_by_employee_id: devHcga.id })
  const offer = await ok('POST', `/api/recruitment/candidates/${candidate.id}/offering-letters`, hcga, { position_title: 'DEV E2E Analyst', department_id: departments[0].id,
    employment_relationship: 'pkwt', pkwt_duration: '12 bulan', base_salary: 1, allowance_note: null, join_date: plusDays(14), work_location: 'DEV Office',
    confirmation_deadline: new Date(Date.now() + 3 * 86400000).toISOString(), hcga_contact: 'DEV HCGA', issued_by_employee_id: devHcga.id,
    remuneration_items: [{ label: 'Gaji Pokok', amount: '1', note: 'DEV fictional amount' }], savings_deduction: 0, direct_supervisor_name: 'DEV Supervisor' })
  check('letters issued with legacy numbering', /^UND\//.test(invitation.letter_no) && /\/OL\//.test(offer.letter_no) && offer.remuneration_items[0].amount === '1')
  await ok('POST', `/api/recruitment/offering-letters/${offer.id}/response`, hcga, { response: 'menerima' })
  await ok('POST', `/api/recruitment/candidates/${candidate.id}/statuses`, hcga, { status: 'penawaran', status_date: today, note: 'DEV offer accepted' })

  stage = 'Recruit as employee'
  const positions = (await ok('GET', '/api/recruitment/reference/positions', hcga)).items
  const locations = (await ok('GET', '/api/recruitment/reference/work-locations', hcga)).items
  const types = (await ok('GET', '/api/recruitment/reference/employment-types', hcga)).items
  const hire = { position_id: positions.find(item => item.code === 'DEV-POS').id, work_location_id: locations.find(item => item.code === 'DEV-LOCAL').id,
    employment_type_id: types.find(item => item.code === 'DEV-TYPE').id, ptkp_code: null, join_date: plusDays(14), work_email: null }
  const historyBefore = row.history.length + 1
  await expectStatus(409, 'POST', `/api/recruitment/candidates/${candidate.id}/recruit`, hcga, { ...hire, employee_no: devEmployee.employee_no })
  row = (await ok('GET', '/api/recruitment/workspace', hcga)).candidates.find(item => item.id === candidate.id)
  check('failed recruit (duplicate NIK) rolled back without a partial status entry', row.history.length === historyBefore && !row.recruited_employee_no)
  const previous = (await ok('GET', '/api/recruitment/workspace', hcga)).candidates.find(item => item.recruited_employee_no?.startsWith('DEV-REC-'))
  if (!previous) {
    const recruited = await ok('POST', `/api/recruitment/candidates/${candidate.id}/recruit`, hcga, { ...hire, employee_no: 'DEV-REC-' + stamp })
    row = (await ok('GET', '/api/recruitment/workspace', hcga)).candidates.find(item => item.id === candidate.id)
    check('candidate recruited as employee (diterima)', Boolean(recruited.employee_id) && row.recruited_employee_no === 'DEV-REC-' + stamp && row.history.at(-1).status === 'diterima')
  }
  const recruitedCandidate = previous ?? row
  await expectStatus(409, 'POST', `/api/recruitment/candidates/${recruitedCandidate.id}/recruit`, hcga, { ...hire, employee_no: 'DEV-REC-DUP' + stamp })
  check('a candidate can be recruited only once', true)
  await ok('POST', `/api/recruitment/requisitions/${requisition.id}/close`, hcga, { note: 'DEV filled' })
  const throwaway = await ok('POST', '/api/recruitment/candidates', hcga, { candidate_name: `DEV E2E Throwaway ${stamp}`, position_level: 'ops', position_type: 'baru' })
  await ok('DELETE', `/api/recruitment/candidates/${throwaway.id}`, hcga)
  workspace = await ok('GET', '/api/recruitment/workspace', hcga)
  check('requisition closed and throwaway candidate deleted', workspace.requisitions.find(item => item.id === requisition.id).posting_status === 'tutup' && !workspace.candidates.some(item => item.id === throwaway.id))

  // ---------------- B. HCGA operational ----------------
  stage = 'Work instructions'
  await expectStatus(403, 'GET', '/api/hcga/work-instructions', employee)
  await expectStatus(403, 'POST', '/api/hcga/work-instructions', employee, { instruction_date: today, instruction_text: 'DEV X', priority: 'normal' })
  const instruction = await ok('POST', '/api/hcga/work-instructions', hcga, { instruction_date: today, instruction_text: `DEV E2E instruction ${stamp}`, priority: 'penting', pic_employee_id: devHcga.id, target_date: plusDays(7), instructed_by_employee_id: devHcga.id })
  await ok('POST', `/api/hcga/work-instructions/${instruction.id}/statuses`, hcga, { status: 'berjalan', status_date: today, note: 'DEV progress' })
  await ok('PUT', `/api/hcga/work-instructions/${instruction.id}`, hcga, { instruction_date: today, instruction_text: `DEV E2E instruction ${stamp} (updated)`, priority: 'sedang', pic_employee_id: devHcga.id, target_date: plusDays(7), instructed_by_employee_id: devHcga.id })
  const extra = await ok('POST', '/api/hcga/work-instructions', hcga, { instruction_date: today, instruction_text: `DEV E2E throwaway ${stamp}`, priority: 'normal' })
  await ok('DELETE', `/api/hcga/work-instructions/${extra.id}`, hcga)
  const instructions = (await ok('GET', '/api/hcga/work-instructions', hcga)).instructions
  const savedInstruction = instructions.find(item => item.id === instruction.id)
  check('work instruction lifecycle (create, status, update, delete)', savedInstruction.history.map(item => item.status).join() === 'pending,berjalan' && savedInstruction.priority === 'sedang' && !instructions.some(item => item.id === extra.id))

  stage = 'Handover notes'
  const draftBody = { kind: 'dokumen', note_date: today, receiver1_employee_id: devHcga.id, items: [{ item_name: 'DEV E2E document', quantity: 1, unit: 'berkas', document_owner_name: 'DEV Owner', note: null }] }
  const note = await ok('POST', '/api/me/handover-notes', employee, draftBody)
  await ok('PUT', `/api/me/handover-notes/${note.id}`, employee, { ...draftBody, items: [...draftBody.items, { item_name: 'DEV E2E copy', quantity: 2, unit: 'lembar', document_owner_name: null, note: 'DEV' }] })
  await expectStatus(403, 'POST', `/api/me/handover-notes/${note.id}/finalize`, hcga)
  const finalized = await ok('POST', `/api/me/handover-notes/${note.id}/finalize`, employee)
  check('handover finalized with legacy TT number', /^TT-\d{6}$/.test(finalized.note_number))
  await expectStatus(409, 'PUT', `/api/me/handover-notes/${note.id}`, employee, draftBody)
  const hcgaNotes = (await ok('GET', '/api/hcga/handover-notes', hcga)).notes
  const hcgaOwn = (await ok('GET', '/api/me/handover-notes', hcga)).notes
  check('HCGA sees all notes; self workspaces stay isolated', hcgaNotes.some(item => item.id === note.id && item.items.length === 2) && !hcgaOwn.some(item => item.id === note.id))
  await expectStatus(403, 'GET', '/api/hcga/handover-notes', employee)
  await ok('POST', `/api/handover-notes/${note.id}/cancel`, employee, { reason: 'DEV cancellation' })
  await expectStatus(409, 'POST', `/api/handover-notes/${note.id}/cancel`, employee, { reason: 'DEV again' })
  const removable = await ok('POST', '/api/me/handover-notes', employee, draftBody)
  await expectStatus(403, 'DELETE', `/api/hcga/handover-notes/${removable.id}`, employee)
  await ok('DELETE', `/api/hcga/handover-notes/${removable.id}`, hcga)
  check('handover cancel/delete authorization preserved', !(await ok('GET', '/api/me/handover-notes', employee)).notes.some(item => item.id === removable.id))

  // ---------------- C. Inventory ----------------
  stage = 'Inventory lifecycle'
  const location = reference('public.work_locations')
  await expectStatus(403, 'GET', '/api/inventory/workspace', employee)
  await expectStatus(403, 'POST', '/api/inventory/assets', employee, { item_type: 'laptop', item_name: 'DEV X', condition_current: 'baik', work_location_id: location })
  const asset = await ok('POST', '/api/inventory/assets', hcga, { item_type: 'laptop', item_name: `DEV E2E Laptop ${stamp}`, brand: 'DEV', model: 'DEV-1', serial_number: 'DEV-SN-' + stamp, specification: 'DEV spec', condition_current: 'baik', work_location_id: location })
  check('asset registered in stock with legacy asset tag', asset.current_status === 'in_stock' && /^LTP-DEV-LOCAL-\d{3}-\d{4}$/.test(asset.asset_tag))
  await ok('PUT', `/api/inventory/assets/${asset.id}`, hcga, { item_type: 'laptop', item_name: `DEV E2E Laptop ${stamp}`, specification: 'DEV spec updated', condition_current: 'baik',
    dxdiag_text: 'Processor: DEV CPU\nMemory: 8192MB RAM\nOperating System: DEV OS' })
  await ok('POST', `/api/inventory/assets/${asset.id}/assign`, hcga, { employee_id: devEmployee.id })
  let mine = await ok('GET', '/api/me/inventory', employee)
  const item = mine.my_items.find(entry => entry.asset_id === asset.id)
  check('employee sees the assigned asset only in own view', item?.status === 'assigned' && mine.admin === false && mine.assets.length === 0 && item.detected_processor === 'DEV CPU')
  await expectStatus(404, 'POST', `/api/me/inventory/handovers/${item.handover_id}/verify`, hcga, { note: 'not mine' })
  await expectStatus(403, 'POST', `/api/inventory/assets/${asset.id}/write-off`, employee, { reason: 'DEV attempt', estimated_value: 0 })
  await ok('POST', `/api/me/inventory/handovers/${item.handover_id}/verify`, employee, { note: 'DEV received in good condition' })
  await expectStatus(409, 'POST', `/api/me/inventory/handovers/${item.handover_id}/verify`, employee, { note: 'again' })
  const receipt = await ok('POST', `/api/inventory/employees/${devEmployee.id}/receipts`, hcga)
  const returned = await ok('POST', `/api/inventory/assets/${asset.id}/return`, hcga, { return_condition: 'baik', return_note: 'DEV return', work_location_id: location })
  mine = await ok('GET', '/api/me/inventory', employee)
  check('verify -> receipt -> return lifecycle with legacy BA numbers', /^08\.03\//.test(receipt.receipt_number) && /^08\.03-R\//.test(returned.receipt_number) &&
    mine.my_items.find(entry => entry.asset_id === asset.id).status === 'returned' && mine.return_receipts.some(entry => entry.id === returned.id))
  await expectStatus(409, 'DELETE', `/api/inventory/assets/${asset.id}`, hcga)
  const second = await ok('POST', '/api/inventory/assignments', hcga, { employee_id: devEmployee.id, item_type: 'lainnya', item_type_other: 'Headset', item_name: `DEV E2E Headset ${stamp}`, condition_current: 'baik' })
  await ok('POST', `/api/inventory/assets/${second.id}/cancel-assignment`, hcga)
  await ok('DELETE', `/api/inventory/assets/${second.id}`, hcga)
  const lost = await ok('POST', '/api/inventory/assignments', hcga, { employee_id: devEmployee.id, item_type: 'kartu_akses', item_name: `DEV E2E Access Card ${stamp}`, condition_current: 'baik' })
  await expectStatus(422, 'POST', `/api/inventory/assets/${lost.id}/write-off`, hcga, { reason: 'x', estimated_value: 0 })
  const writtenOff = await ok('POST', `/api/inventory/assets/${lost.id}/write-off`, hcga, { reason: 'DEV card lost', estimated_value: 0 })
  check('create+assign, cancel, delete and write-off follow legacy rules', writtenOff.current_status === 'written_off' && !(await ok('GET', '/api/inventory/workspace', hcga)).assets.some(entry => entry.id === second.id))

  // ---------------- D. Training ----------------
  stage = 'Training'
  let trainingWorkspace = await ok('GET', '/api/training/workspace', hcga)
  const category = trainingWorkspace.categories.find(entry => entry.code === 'DEV-TRAINING')
  await expectStatus(403, 'POST', '/api/training/sessions', employee, { category_id: category.id, topic: 'DEV X', session_date: today, status: 'planned' })
  const sessionBody = { category_id: category.id, topic: `DEV E2E Session ${stamp}`, description: 'DEV', target_audience: 'Semua Karyawan', session_date: today, start_time: '09:00', end_time: '11:00', location: 'DEV Room', trainer_name: 'DEV Trainer', status: 'planned', notes: null }
  const trainingSession = await ok('POST', '/api/training/sessions', hcga, sessionBody)
  await ok('POST', `/api/training/sessions/${trainingSession.id}/participants`, hcga, { employee_ids: [devEmployee.id] })
  let myTraining = await ok('GET', '/api/me/training', employee)
  check('employee sees the session and own registration', myTraining.sessions.some(entry => entry.id === trainingSession.id) && myTraining.history.find(entry => entry.session_id === trainingSession.id)?.attendance_status === 'registered')
  let detail = await ok('GET', `/api/training/sessions/${trainingSession.id}`, hcga)
  await ok('PUT', `/api/training/participants/${detail.participants[0].id}/attendance`, hcga, { status: 'attended' })
  await expectStatus(403, 'PUT', `/api/training/participants/${detail.participants[0].id}/attendance`, employee, { status: 'absent' })
  myTraining = await ok('GET', '/api/me/training', employee)
  check('HCGA attendance update is visible to the employee', myTraining.history.find(entry => entry.session_id === trainingSession.id).attendance_status === 'attended')
  const pdf = Buffer.from('%PDF-1.4\n% DEV synthetic material\n')
  const uploadHeaders = { 'X-File-Name': encodeURIComponent('DEV E2E Materi.pdf'), 'X-File-Type': 'application/pdf' }
  await expectStatus(403, 'POST', `/api/training/sessions/${trainingSession.id}/materials`, employee, pdf, uploadHeaders)
  const material = await ok('POST', `/api/training/sessions/${trainingSession.id}/materials`, hcga, pdf, uploadHeaders)
  const employeeLink = await ok('POST', `/api/training/materials/${material.id}/link`, employee)
  const download = await fetch(employeeLink.url)
  check('material stored via Node storage and served by a signed link', download.status === 200 && (await download.text()) === pdf.toString() && employeeLink.expires_in === 3600)
  await ok('PUT', `/api/training/materials/${material.id}/visibility`, hcga, { visible: false })
  await expectStatus(404, 'POST', `/api/training/materials/${material.id}/link`, employee)
  await ok('POST', `/api/training/materials/${material.id}/link`, hcga)
  await ok('DELETE', `/api/training/materials/${material.id}`, hcga)
  check('hidden/deleted material is not reachable by the employee', (await request('POST', `/api/training/materials/${material.id}/link`, hcga)).status === 404)
  const future = await ok('POST', '/api/training/sessions', hcga, { ...sessionBody, topic: `DEV E2E Future ${stamp}`, session_date: plusDays(7) })
  const futureMaterial = await ok('POST', `/api/training/sessions/${future.id}/materials`, hcga, pdf, uploadHeaders)
  await expectStatus(409, 'POST', `/api/training/materials/${futureMaterial.id}/link`, employee)
  await ok('DELETE', `/api/training/materials/${futureMaterial.id}`, hcga)
  await ok('DELETE', `/api/training/sessions/${future.id}`, hcga)
  await expectStatus(409, 'DELETE', `/api/training/sessions/${trainingSession.id}`, hcga)
  await ok('PUT', `/api/training/sessions/${trainingSession.id}`, hcga, { ...sessionBody, status: 'completed' })
  trainingWorkspace = await ok('GET', '/api/training/workspace', hcga)
  check('future materials stay locked; sessions with attendance are not deletable', trainingWorkspace.sessions.find(entry => entry.id === trainingSession.id).status === 'completed' && !trainingWorkspace.sessions.some(entry => entry.id === future.id))

  // ---------------- E. Travel ----------------
  stage = 'Travel luar kota'
  await expectStatus(403, 'GET', '/api/travel/workspace', employee)
  const trip = await ok('POST', '/api/me/travel/trips', employee, { trip_type: 'LUAR_KOTA', destination_city: 'DEV City', purpose: `DEV E2E trip ${stamp}`, start_date: plusDays(3), end_date: plusDays(4),
    transport_mode: 'Kereta Api', estimated_total_cost: '1500000', entertain_planned: false, estimated_entertain_amount: null, notes: null })
  await expectStatus(403, 'POST', `/api/travel/trips/${trip.id}/approve`, employee, {})
  await expectStatus(422, 'POST', `/api/travel/trips/${trip.id}/approve`, hcga, {})
  await ok('POST', `/api/travel/trips/${trip.id}/approve`, hcga, { note: 'DEV approved', takeover_reason: 'DEV director unavailable' })
  await expectStatus(409, 'POST', `/api/travel/trips/${trip.id}/reject`, hcga, { takeover_reason: 'DEV again' })
  let myTrips = await ok('GET', '/api/me/travel', employee)
  let mineTrip = myTrips.trips.find(entry => entry.id === trip.id)
  check('HCGA takeover approval issues the legacy surat tugas', mineTrip.status === 'approved' && mineTrip.is_takeover === true && /^ST\/\d{6}\//.test(mineTrip.surat_tugas_number))
  stage = 'Travel cash advance'
  await expectStatus(422, 'POST', `/api/me/travel/trips/${trip.id}/cash-advances`, employee, { amount_requested: 400000, payment_method: 'TUNAI' })
  await expectStatus(403, 'POST', `/api/me/travel/trips/${trip.id}/cash-advances`, hcga, { amount_requested: 600000, payment_method: 'TUNAI' })
  const cashAdvance = await ok('POST', `/api/me/travel/trips/${trip.id}/cash-advances`, employee, { amount_requested: 600000, payment_method: 'TUNAI' })
  await expectStatus(403, 'POST', `/api/travel/cash-advances/${cashAdvance.id}/disburse`, employee)
  await ok('POST', `/api/travel/cash-advances/${cashAdvance.id}/disburse`, hcga)
  await expectStatus(404, 'POST', `/api/travel/cash-advances/${cashAdvance.id}/reject`, hcga)
  stage = 'Travel LPJ'
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')
  await expectStatus(404, 'POST', `/api/me/travel/trips/${trip.id}/files`, hcga, png, { 'X-File-Name': 'foto.png', 'X-File-Type': 'image/png' })
  const photo = await ok('POST', `/api/me/travel/trips/${trip.id}/files`, employee, png, { 'X-File-Name': encodeURIComponent('DEV foto.png'), 'X-File-Type': 'image/png' })
  const reviewerLink = await ok('POST', `/api/travel/trips/${trip.id}/files/link`, hcga, { path: photo.path })
  check('LPJ photo stored via Node and visible to the reviewer by signed link', (await fetch(reviewerLink.url)).status === 200 && reviewerLink.expires_in === 300)
  await expectStatus(400, 'POST', `/api/me/travel/trips/${trip.id}/report`, employee, { activity_summary: 'DEV', documentation_photos: ['other-trip/lpj/1_x.png'], cost_items: [] })
  await ok('POST', `/api/me/travel/trips/${trip.id}/report`, employee, { activity_summary: 'DEV E2E activity', obstacles: null, follow_up: null, documentation_photos: [photo.path],
    cost_items: [{ label: 'DEV ticket', amount: 700000 }], reconciliation: 'REIMBURSE_EMPLOYEE' })
  const reimbursement = await ok('POST', `/api/me/travel/trips/${trip.id}/reimbursements`, employee, { category: 'PERJALANAN_DINAS', cost_items: [{ label: 'DEV taxi', amount: 100000 }] })
  await ok('POST', `/api/travel/reimbursements/${reimbursement.id}/pay`, hcga)
  myTrips = await ok('GET', '/api/me/travel', employee)
  mineTrip = myTrips.trips.find(entry => entry.id === trip.id)
  check('LPJ completes the trip with legacy totals; reimbursement paid', mineTrip.status === 'completed' && Number(mineTrip.report.total_realized_cost) === 700000 &&
    Number(mineTrip.report.cash_advance_received) === 600000 && mineTrip.reimbursements[0].status === 'paid' && mineTrip.cash_advances[0].status === 'disbursed')

  stage = 'Travel lokal / entertainment'
  const local = await ok('POST', '/api/me/travel/trips', employee, { trip_type: 'LOKAL', trip_date: today, out_time: '13:00', return_time: '15:00', destination_local: 'DEV Client Office', needs_surat_tugas: false, entertain_planned: true, estimated_entertain_amount: 1500000, purpose: 'DEV Client Office', notes: null })
  const rejected = await ok('POST', '/api/me/travel/trips', employee, { trip_type: 'LOKAL', trip_date: today, out_time: '08:00', destination_local: 'DEV Rejected Visit', needs_surat_tugas: false, entertain_planned: false, purpose: 'DEV Rejected Visit' })
  await ok('POST', `/api/travel/trips/${rejected.id}/reject`, hcga, { note: 'DEV not needed', takeover_reason: 'DEV director unavailable' })
  await ok('POST', `/api/travel/trips/${local.id}/approve`, hcga, { takeover_reason: 'DEV director unavailable' })
  await ok('POST', `/api/me/travel/trips/${local.id}/meeting`, employee, { meeting_date: today, meeting_time: '13:30', location: 'DEV Client Office', attendees: [{ name: 'DEV Client' }],
    discussion_points: ['DEV agenda'], action_items: [{ item: 'DEV follow-up' }], entertain_planned: true, documentation_confirmed: true })
  const entertain = await ok('POST', `/api/me/travel/trips/${local.id}/reimbursements`, employee, { category: 'ENTERTAIN_KLIEN', cost_items: [{ label: 'DEV client lunch', amount: 1500000 }] })
  await expectStatus(422, 'POST', `/api/travel/reimbursements/${entertain.id}/pay`, hcga)
  await expectStatus(403, 'POST', `/api/travel/reimbursements/${entertain.id}/director-approve`, hcga)
  await ok('POST', `/api/travel/reimbursements/${entertain.id}/reject`, hcga)
  myTrips = await ok('GET', '/api/me/travel', employee)
  check('local trip MoM, rejection and director-gated entertainment preserved', myTrips.trips.find(entry => entry.id === rejected.id).status === 'rejected' &&
    myTrips.trips.find(entry => entry.id === local.id).status === 'completed' && myTrips.trips.find(entry => entry.id === local.id).reimbursements[0].requires_director_approval === true &&
    myTrips.trips.find(entry => entry.id === local.id).reimbursements[0].status === 'rejected')
  const workspaceTrips = (await ok('GET', '/api/travel/workspace', hcga)).trips
  check('reviewer workspace lists the employee trips', [trip.id, local.id, rejected.id].every(tripId => workspaceTrips.some(entry => entry.id === tripId)))

  // ---------------- Director (fixture v5) ----------------
  stage = 'Director approvals'
  const director = await login('dev.director')
  const directorCaps = await ok('GET', '/api/me/capabilities', director)
  check('Director capability comes from the real DIRECTOR role', directorCaps.director === true && directorCaps.hcga === false)
  const directorTrip = await ok('POST', '/api/me/travel/trips', employee, { trip_type: 'LUAR_KOTA', destination_city: 'DEV City', purpose: `DEV E2E director trip ${stamp}`, start_date: plusDays(5), end_date: plusDays(6),
    transport_mode: 'Pesawat', estimated_total_cost: null, entertain_planned: false, estimated_entertain_amount: null, notes: null })
  await ok('POST', `/api/travel/trips/${directorTrip.id}/approve`, director, { note: 'DEV director approval' })
  const directorDecided = (await ok('GET', '/api/me/travel', employee)).trips.find(entry => entry.id === directorTrip.id)
  check('Director approves a trip without takeover and issues the surat tugas', directorDecided.status === 'approved' && directorDecided.is_takeover === false && directorDecided.takeover_reason === null && Boolean(directorDecided.surat_tugas_number))
  const localDirector = await ok('POST', '/api/me/travel/trips', employee, { trip_type: 'LOKAL', trip_date: today, out_time: '10:00', destination_local: 'DEV Client HQ', needs_surat_tugas: false, entertain_planned: true, estimated_entertain_amount: 2000000, purpose: 'DEV Client HQ' })
  await ok('POST', `/api/travel/trips/${localDirector.id}/approve`, director, {})
  const bigEntertain = await ok('POST', `/api/me/travel/trips/${localDirector.id}/reimbursements`, employee, { category: 'ENTERTAIN_KLIEN', cost_items: [{ label: 'DEV client dinner', amount: 1800000 }] })
  await expectStatus(422, 'POST', `/api/travel/reimbursements/${bigEntertain.id}/pay`, hcga)
  await expectStatus(403, 'POST', `/api/travel/reimbursements/${bigEntertain.id}/pay`, director)
  await ok('POST', `/api/travel/reimbursements/${bigEntertain.id}/director-approve`, director)
  await expectStatus(404, 'POST', `/api/travel/reimbursements/${bigEntertain.id}/director-approve`, director)
  await ok('POST', `/api/travel/reimbursements/${bigEntertain.id}/pay`, hcga)
  const paid = (await ok('GET', '/api/me/travel', employee)).trips.find(entry => entry.id === localDirector.id).reimbursements[0]
  check('entertainment > Rp 1.000.000: Director approval, then HCGA payment (unchanged rules)', paid.director_approved === true && paid.status === 'paid')
  for (const path of ['/api/recruitment/workspace', '/api/hcga/work-instructions', '/api/training/workspace', '/api/travel/workspace', '/api/hcga/handover-notes']) await ok('GET', path, director)
  await expectStatus(403, 'POST', '/api/recruitment/candidates', director, { candidate_name: 'DEV X', position_level: 'staf', position_type: 'baru' })
  await expectStatus(403, 'GET', '/api/inventory/workspace', director)
  check('Director has read-only Phase 2 workspaces and no HCGA mutations', true)

  // ---------------- Regression and database privileges ----------------
  stage = 'Phase 0/1 regression'
  await ok('GET', '/health'); await ok('GET', '/api/me/profile', employee); await ok('GET', '/api/employees', hcga)
  await expectStatus(403, 'GET', '/api/employees', employee)
  await ok('GET', '/api/me/attendance/today', employee); await ok('GET', '/api/me/leave/summary?year=' + today.slice(0, 4), employee)
  await ok('GET', '/api/me/requests/types', employee); await ok('GET', '/api/me/attendance/corrections', employee)
  check('Auth/Profile/Directory/Attendance/Leave/Request regression endpoints respond', true)

  stage = 'runtime privileges'
  const runtime = new pg.Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD })
  await runtime.connect()
  try {
    const denied = async sql => { try { await runtime.query(sql); return false } catch (error) { return error.code === '42501' } }
    check('runtime role has no direct Phase 2 table access', await denied('SELECT 1 FROM public.dinas_trips LIMIT 1') && await denied('SELECT 1 FROM public.hcga_recruitment_candidate_profiles LIMIT 1'))
    check('ungranted internal/legacy functions are not executable', await denied("SELECT public.hcga_mark_inventory_returned('00000000-0000-4000-8000-000000000001','baik',NULL,NULL)") &&
      await denied("SELECT public.next_hcga_letter_number('UND','DEV')") && await denied("SELECT public.get_candidate_test_form('x')"))
    const context = (await runtime.query("SELECT coalesce(current_setting('app.user_id', true),'') AS value")).rows[0].value
    let anonymousDenied = false
    try { await runtime.query('SELECT public.get_hcga_recruitment_workspace()') } catch (error) { anonymousDenied = error.code === 'P0001' }
    check('without a user context the legacy checks deny HCGA data', context === '' && anonymousDenied)
  } finally { await runtime.end() }

  console.log('Phase 2 DEV verification passed: ' + results.length + ' checks.')
  for (const label of results) console.log(' - ' + label)
}

main().catch(error => {
  console.error('Phase 2 DEV verification failed at stage: ' + stage + '. ' + (error instanceof assert.AssertionError ? error.message.split('\n')[0] : 'Unexpected local error.'))
  process.exitCode = 1
})
