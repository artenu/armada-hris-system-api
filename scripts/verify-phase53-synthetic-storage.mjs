// Phase 5.3: synthetic upload -> business record -> authorized link -> bytes for
// the three storage workflows that have no historical file sample (travel LPJ
// photos, fleet asset documents, announcement attachments).
//
// Runs only against the disposable armada_ass_phase53_dev clone served on 3009
// with a private storage root. Every record and file it creates is labelled
// PHASE53-SYN; it never links a synthetic file to a historical record.
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import pg from 'pg'

const root = fileURLToPath(new URL('../', import.meta.url))
assert.deepEqual(process.argv.slice(2), ['--phase53-clone'])
const DATABASE = 'armada_ass_phase53_dev'
const origin = 'http://localhost:3009'
const storageRoot = join(root, 'database/private/phase53-storage')
const credentials = JSON.parse(await readFile(join(root, 'database/private/phase5-browser-credentials.json')))
const health = await (await fetch(origin + '/health')).json()
assert.equal(health.database.name, DATABASE)
assert.equal(health.database.user, 'armada_app_dev')
assert.equal(health.storage.status, 'ok')

const db = new pg.Client({ host: '127.0.0.1', port: 5432, database: DATABASE, user: 'postgres',
  password: (await readFile(join(root, 'database/private/admin-password.txt'), 'utf8')).trim() })
await db.connect()
assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, DATABASE)

// ---- synthetic fixtures -------------------------------------------------
const MARK = 'PHASE53-SYN'
const sha = data => createHash('sha256').update(data).digest('hex')
function png(width = 24, height = 16) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  const rows = []
  for (let y = 0; y < height; y++) {
    rows.push(Buffer.from([0]))
    for (let x = 0; x < width; x++) rows.push(Buffer.from([(x * 10) & 255, (y * 15) & 255, 160]))
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('tEXt', Buffer.from(`Comment\0${MARK} synthetic DEV fixture ${randomUUID()}`, 'latin1')),
    chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}
function pdf(label) {
  const text = `${MARK} synthetic DEV fixture - ${label} - ${randomUUID()}`
  const stream = `BT /F1 12 Tf 40 760 Td (${text}) Tj ET`
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => { const at = body.length; body += `${index + 1} 0 obj\n${object}\nendobj\n`; return at })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(at => String(at).padStart(10, '0') + ' 00000 n \n').join('')
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

// ---- HTTP helpers --------------------------------------------------------
async function login(identifier, password) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identifier, password }) })
    if (response.status === 429) { await new Promise(resolve => setTimeout(resolve, 65000)); continue }
    assert.equal(response.status, 200, `login ${identifier}`)
    return response.json()
  }
  throw new Error('login rate limit')
}
async function api(method, path, token, body) {
  const response = await fetch(origin + path, { method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await response.text()
  let data = null; try { data = JSON.parse(text) } catch { data = text }
  return { status: response.status, data }
}
async function upload(path, token, data, name, type) {
  // An over-limit body can be answered with 413 and closed before it is fully
  // sent; retry so the check still observes the 413 itself.
  let response
  for (let attempt = 0; ; attempt++) {
    try {
      response = await fetch(origin + path, { method: 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
        'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': type }, body: data })
      break
    } catch (error) {
      if (error?.cause?.code !== 'ECONNRESET' || attempt === 4) throw error
    }
  }
  const text = await response.text()
  let body = null; try { body = JSON.parse(text) } catch { body = text }
  return { status: response.status, data: body }
}
const tokenPayload = url => JSON.parse(Buffer.from(new URL(url).searchParams.get('token').split('.')[0], 'base64url').toString())
async function fetchFile(url) {
  const response = await fetch(url)
  const data = Buffer.from(await response.arrayBuffer())
  return { status: response.status, data, type: response.headers.get('content-type'), disposition: response.headers.get('content-disposition') ?? '',
    csp: response.headers.get('content-security-policy'), nosniff: response.headers.get('x-content-type-options') }
}
async function storedSha(bucket, path) {
  const file = join(storageRoot, bucket, ...path.split('/'))
  await stat(file)
  return sha(await readFile(file))
}

const results = { travel: [], fleet: [], announcement: [], global: [] }
const check = (area, ok, label) => { assert.ok(ok, `${area}: ${label}`); results[area].push(label) }
async function expectBytes(area, link, expected, { disposition, type, label }) {
  check(area, link.status === 200 && typeof link.data?.url === 'string', `${label}: link issued`)
  const file = await fetchFile(link.data.url)
  check(area, file.status === 200 && sha(file.data) === sha(expected) && file.data.length === expected.length, `${label}: bytes SHA-256 match`)
  check(area, file.disposition.startsWith(disposition), `${label}: Content-Disposition ${disposition}`)
  check(area, file.type === type && file.nosniff === 'nosniff', `${label}: Content-Type ${type} with nosniff`)
  return file
}

const created = {}
try {
  // ---- accounts --------------------------------------------------------
  const admin = (await login(credentials.admin.email, credentials.admin.password)).access_token
  const director = (await login(credentials.director.email, credentials.director.password)).access_token
  const employee = (await login(credentials.employee.email, credentials.employee.password)).access_token
  const employeeRow = (await db.query(`SELECT e.id::text, d.id::text AS department_id FROM public.app_users u
    JOIN public.employees e ON e.id=u.employee_id JOIN public.positions p ON p.id=e.position_id
    JOIN public.divisions v ON v.id=p.division_id JOIN public.departments d ON d.id=v.department_id WHERE u.email=$1`,
  [credentials.employee.email])).rows[0]
  assert.ok(employeeRow)

  // Synthetic outsider: plain employee in another department, created through
  // the Super Admin employee/account workflows (no real account is altered).
  const outsiderPosition = (await db.query(`SELECT p.id::text FROM public.positions p JOIN public.divisions v ON v.id=p.division_id
    WHERE v.department_id<>$1 ORDER BY p.id LIMIT 1`, [employeeRow.department_id])).rows[0]
  const reference = (await db.query(`SELECT (SELECT id::text FROM public.work_locations ORDER BY id LIMIT 1) AS work_location_id,
    (SELECT id::text FROM public.employment_types ORDER BY id LIMIT 1) AS employment_type_id`)).rows[0]
  const suffix = randomBytes(3).toString('hex')
  const outsiderEmail = `phase53.syn.${suffix}@example.test`
  const createdEmployee = await api('POST', '/api/employees', admin, { employee_no: `${MARK}-${suffix}`.toUpperCase(),
    full_name: `${MARK} Outsider ${suffix}`, position_id: outsiderPosition.id, work_location_id: reference.work_location_id,
    employment_type_id: reference.employment_type_id, join_date: '2026-10-01', work_email: outsiderEmail })
  assert.ok([200, 201].includes(createdEmployee.status), `synthetic employee ${createdEmployee.status} ${JSON.stringify(createdEmployee.data)}`)
  const outsiderEmployeeId = (await db.query('SELECT id::text FROM public.employees WHERE work_email=$1', [outsiderEmail])).rows[0].id
  const temporary = randomBytes(18).toString('base64url') + 'Aa1!'
  const account = await api('POST', '/api/accounts', admin, { employee_id: outsiderEmployeeId, role: 'employee', password: temporary })
  assert.equal(account.status, 200, `synthetic account ${JSON.stringify(account.data)}`)
  const firstLogin = await login(account.data.result.login_email, temporary)
  const finalPassword = randomBytes(18).toString('base64url') + 'Aa1!'
  const changed = await api('POST', '/api/auth/change-required-password', firstLogin.access_token, { new_password: finalPassword })
  assert.ok([200, 204].includes(changed.status), `synthetic password change ${changed.status}`)
  const outsider = (await login(account.data.result.login_email, finalPassword)).access_token
  created.outsider = { employee_no: `${MARK}-${suffix}`.toUpperCase(), login_email: account.data.result.login_email }

  // ---- travel: LPJ documentation photo (dinas-files) -------------------
  const purpose = `${MARK} travel LPJ fixture ${suffix}`
  const trip = await api('POST', '/api/me/travel/trips', employee, { trip_type: 'LUAR_KOTA', destination_city: `${MARK} City`,
    purpose, start_date: '2026-10-05', end_date: '2026-10-06', transport_mode: 'Darat', estimated_total_cost: 0,
    entertain_planned: false, estimated_entertain_amount: null, notes: `${MARK} synthetic DEV record` })
  check('travel', trip.status === 200 && typeof trip.data.id === 'string', 'employee created synthetic LUAR_KOTA trip')
  const tripId = trip.data.id; created.trip = tripId
  check('travel', (await api('POST', `/api/travel/trips/${tripId}/approve`, director, { note: `${MARK} approve` })).status === 200, 'director approved synthetic trip')
  const photo = png()
  const travelUpload = `/api/me/travel/trips/${tripId}/files`
  check('travel', (await upload(travelUpload, null, photo, 'lpj.png', 'image/png')).status === 401, 'anonymous upload 401')
  check('travel', (await upload(travelUpload, outsider, photo, 'lpj.png', 'image/png')).status === 404, 'other employee upload 404 (trip hidden)')
  check('travel', (await upload(travelUpload, director, photo, 'lpj.png', 'image/png')).status === 404, 'reviewer cannot upload to another owner trip (404)')
  check('travel', (await upload(travelUpload, employee, photo, 'lpj.png', 'application/pdf')).status === 400, 'MIME/extension mismatch 400')
  check('travel', (await upload(travelUpload, employee, Buffer.from('<svg/>'), 'lpj.svg', 'image/svg+xml')).status === 400, 'active SVG rejected 400')
  check('travel', (await upload(travelUpload, employee, photo, '../lpj.png', 'image/png')).status === 400, 'path traversal name rejected 400')
  check('travel', (await upload(travelUpload, employee, Buffer.alloc(15 * 1024 * 1024 + 1), 'big.png', 'image/png')).status === 413, 'oversized upload 413')
  const travelStored = await upload(travelUpload, employee, photo, `${MARK}-lpj.png`, 'image/png')
  check('travel', travelStored.status === 200 && travelStored.data.path.startsWith(`${tripId}/lpj/`), 'owner upload stored under trip LPJ prefix')
  const travelPath = travelStored.data.path
  check('travel', await storedSha('dinas-files', travelPath) === sha(photo), 'stored object SHA-256 equals uploaded bytes')
  const otherTrip = (await db.query('SELECT id::text FROM public.dinas_trips WHERE id<>$1 ORDER BY id LIMIT 1', [tripId])).rows[0].id
  const report = { activity_summary: `${MARK} synthetic LPJ`, obstacles: null, follow_up: null, cost_items: [], reconciliation: null }
  check('travel', (await api('POST', `/api/me/travel/trips/${tripId}/report`, employee, { ...report, documentation_photos: [`${otherTrip}/lpj/x.png`] })).status === 400,
    'report referencing another trip path rejected 400')
  check('travel', (await api('POST', `/api/me/travel/trips/${tripId}/report`, employee, { ...report, documentation_photos: [travelPath] })).status === 200, 'LPJ submitted with uploaded photo')
  const travelRow = (await db.query(`SELECT t.status, t.employee_id::text, r.documentation_photos FROM public.dinas_trips t
    JOIN public.dinas_reports r ON r.trip_id=t.id WHERE t.id=$1`, [tripId])).rows[0]
  check('travel', travelRow?.status === 'completed' && travelRow.employee_id === employeeRow.id && JSON.stringify(travelRow.documentation_photos) === JSON.stringify([travelPath]),
    'business association: dinas_reports row of owner trip holds exactly the uploaded path')
  const travelLink = `/api/travel/trips/${tripId}/files/link`
  await expectBytes('travel', await api('POST', travelLink, employee, { path: travelPath }), photo, { disposition: 'inline', type: 'image/png', label: 'owner preview' })
  await expectBytes('travel', await api('POST', travelLink, admin, { path: travelPath }), photo, { disposition: 'inline', type: 'image/png', label: 'HCGA reviewer preview' })
  await expectBytes('travel', await api('POST', travelLink, director, { path: travelPath }), photo, { disposition: 'inline', type: 'image/png', label: 'director reviewer preview' })
  check('travel', (await api('POST', travelLink, null, { path: travelPath })).status === 401, 'anonymous link 401')
  check('travel', (await api('POST', travelLink, outsider, { path: travelPath })).status === 404, 'non-owner non-reviewer link 404')
  check('travel', (await api('POST', `/api/travel/trips/${otherTrip}/files/link`, admin, { path: travelPath })).status === 400, 'path outside requested trip rejected 400')
  check('travel', (await api('POST', travelLink, employee, { path: `${tripId}/../x.png` })).status === 400, 'traversal link path rejected 400')
  const missing = await api('POST', travelLink, employee, { path: `${tripId}/lpj/0_missing.png` })
  check('travel', missing.status === 200 && (await fetchFile(missing.data.url)).status === 404, 'link to absent object yields file 404 (no 500)')

  // ---- fleet: asset documents (fleet-asset-docs) -----------------------
  const unit = await api('POST', '/api/fleet/units', admin, { unit: { plate_number: `${MARK}-${suffix}`.toUpperCase(), unit_type: 'TRUCK',
    notes: `${MARK} synthetic DEV unit` } })
  check('fleet', unit.status === 200 && typeof unit.data.result === 'string', 'HCGA created synthetic fleet unit')
  const unitId = unit.data.result; created.unit = unitId
  const document = pdf('fleet document')
  const fleetUpload = `/api/fleet/documents/files/UNIT/${unitId}`
  check('fleet', (await upload(fleetUpload, null, document, 'stnk.pdf', 'application/pdf')).status === 401, 'anonymous upload 401')
  check('fleet', (await upload(fleetUpload, employee, document, 'stnk.pdf', 'application/pdf')).status === 403, 'employee without fleet grant upload 403')
  check('fleet', (await upload(fleetUpload, director, document, 'stnk.pdf', 'application/pdf')).status === 403, 'director (view only) upload 403')
  check('fleet', (await upload(fleetUpload, admin, document, 'stnk.pdf', 'image/png')).status === 400, 'MIME/extension mismatch 400')
  check('fleet', (await upload(fleetUpload, admin, document, 'stnk.exe', 'application/octet-stream')).status === 400, 'disallowed extension 400')
  check('fleet', (await upload(`/api/fleet/documents/files/OTHER/${unitId}`, admin, document, 'stnk.pdf', 'application/pdf')).status === 400, 'invalid owner type 400')
  check('fleet', (await upload(fleetUpload, admin, Buffer.alloc(25 * 1024 * 1024 + 1), 'big.pdf', 'application/pdf')).status === 413, 'oversized upload 413')
  const fleetStored = await upload(fleetUpload, admin, document, `${MARK}-stnk.pdf`, 'application/pdf')
  check('fleet', fleetStored.status === 200 && fleetStored.data.path.startsWith(`UNIT/${unitId}/`), 'HCGA upload stored under owner prefix')
  const fleetPath = fleetStored.data.path
  check('fleet', await storedSha('fleet-asset-docs', fleetPath) === sha(document), 'stored object SHA-256 equals uploaded bytes')
  const doc = { owner_type: 'UNIT', owner_id: unitId, doc_type: `${MARK} STNK`, doc_number: `${MARK}-${suffix}`, issued_date: '2026-10-01',
    expiry_date: '2027-10-01', notes: `${MARK} synthetic DEV document`, file_name: fleetStored.data.file_name }
  const foreignUnit = (await db.query('SELECT id::text FROM public.fleet_units WHERE id<>$1 ORDER BY id LIMIT 1', [unitId])).rows[0].id
  check('fleet', (await api('POST', '/api/fleet/documents', admin, { doc: { ...doc, owner_id: foreignUnit, file_path: fleetPath } })).status === 400,
    'document pointing at another owner file rejected 400')
  check('fleet', (await api('POST', '/api/fleet/documents', director, { doc: { ...doc, file_path: fleetPath } })).status === 403, 'director cannot save document 403')
  const saved = await api('POST', '/api/fleet/documents', admin, { doc: { ...doc, file_path: fleetPath } })
  check('fleet', saved.status === 200 && typeof saved.data.result === 'string', 'HCGA saved document metadata')
  const documentId = saved.data.result; created.fleetDocument = documentId
  const fleetRow = (await db.query('SELECT owner_type, owner_id::text, file_path, file_name, uploaded_by::text FROM public.fleet_asset_documents WHERE id=$1', [documentId])).rows[0]
  const adminUser = (await db.query('SELECT user_id::text FROM public.app_users WHERE email=$1', [credentials.admin.email])).rows[0].user_id
  check('fleet', fleetRow.owner_type === 'UNIT' && fleetRow.owner_id === unitId && fleetRow.file_path === fleetPath &&
    fleetRow.file_name === `${MARK}-stnk.pdf` && fleetRow.uploaded_by === adminUser, 'business association: document row owns uploaded path, name and uploader')
  const listed = await api('GET', `/api/fleet/documents?owner_type=UNIT&owner_id=${unitId}`, admin)
  check('fleet', listed.status === 200 && listed.data.result.some(row => row.id === documentId && row.owner_label === `${MARK}-${suffix}`.toUpperCase()), 'document listed for its unit')
  const fleetLink = `/api/fleet/documents/${documentId}/link`
  const fleetPreview = await expectBytes('fleet', await api('POST', fleetLink, admin, {}), document, { disposition: 'inline', type: 'application/pdf', label: 'HCGA preview' })
  check('fleet', fleetPreview.csp === null, 'PDF preview served without sandbox CSP (browser viewer)')
  await expectBytes('fleet', await api('POST', fleetLink, admin, { download: true }), document, { disposition: 'attachment', type: 'application/pdf', label: 'HCGA download' })
  await expectBytes('fleet', await api('POST', fleetLink, director, { download: true }), document, { disposition: 'attachment', type: 'application/pdf', label: 'director download' })
  check('fleet', (await api('POST', fleetLink, null, {})).status === 401, 'anonymous link 401')
  check('fleet', (await api('POST', fleetLink, employee, {})).status === 403, 'employee without fleet grant link 403')
  check('fleet', (await api('POST', `/api/fleet/documents/${randomUUID()}/link`, admin, {})).status === 404, 'unknown document link 404')
  check('fleet', (await api('POST', fleetLink, admin, { download: 'yes' })).status === 400, 'malformed link body 400')

  // ---- announcement attachments (announcement-files) -------------------
  const attachment = pdf('announcement attachment')
  const image = png(32, 20)
  const annUpload = '/api/announcements/attachments'
  check('announcement', (await upload(annUpload, null, attachment, 'memo.pdf', 'application/pdf')).status === 401, 'anonymous upload 401')
  check('announcement', (await upload(annUpload, employee, attachment, 'memo.pdf', 'application/pdf')).status === 403, 'employee upload 403')
  check('announcement', (await upload(annUpload, director, attachment, 'memo.pdf', 'application/pdf')).status === 403, 'director upload 403')
  check('announcement', (await upload(annUpload, admin, attachment, 'memo.pdf', 'image/png')).status === 400, 'MIME/extension mismatch 400')
  check('announcement', (await upload(annUpload, admin, Buffer.from('<svg/>'), 'memo.svg', 'image/svg+xml')).status === 400, 'SVG rejected 400')
  check('announcement', (await upload(annUpload, admin, Buffer.alloc(10 * 1024 * 1024 + 1), 'big.pdf', 'application/pdf')).status === 413, 'oversized upload 413')
  const annStored = await upload(annUpload, admin, attachment, `${MARK}-memo.pdf`, 'application/pdf')
  check('announcement', annStored.status === 200 && typeof annStored.data.attachment_token === 'string', 'HCGA upload returned signed attachment token')
  const annObject = tokenPayload(`${origin}/x?token=${annStored.data.attachment_token}`)
  check('announcement', annObject.b === 'announcement-files' && await storedSha('announcement-files', annObject.p) === sha(attachment), 'stored object SHA-256 equals uploaded bytes')
  const base = { content: `${MARK} synthetic DEV announcement`, type: 'announcement', target_type: 'department', target_id: employeeRow.department_id,
    important: false, published_at: new Date(Date.now() - 60000).toISOString(), expires_at: null }
  check('announcement', (await api('POST', '/api/announcements', admin, { ...base, title: `${MARK} forged`, attachment_token: 'forged.token' })).status === 400,
    'forged attachment token rejected 400')
  const wrongBucket = (await api('POST', travelLink, employee, { path: travelPath })).data.url
  check('announcement', (await api('POST', '/api/announcements', admin, { ...base, title: `${MARK} foreign`, attachment_token: new URL(wrongBucket).searchParams.get('token') })).status === 400,
    'valid token for another bucket rejected 400')
  const title = `${MARK} announcement fixture ${suffix}`
  const published = await api('POST', '/api/announcements', admin, { ...base, title, attachment_token: annStored.data.attachment_token })
  check('announcement', published.status === 200, 'HCGA published department-targeted announcement with PDF')
  const annRow = (await db.query(`SELECT id::text, attachment_path, attachment_name, attachment_mime, target_type, target_id::text
    FROM public.announcements WHERE title=$1`, [title])).rows[0]
  created.announcement = annRow?.id
  check('announcement', annRow?.attachment_path === annObject.p && annRow.attachment_name === `${MARK}-memo.pdf` && annRow.attachment_mime === 'application/pdf' &&
    annRow.target_id === employeeRow.department_id, 'business association: announcement row holds uploaded path, name, MIME and target')
  const annLink = `/api/me/announcements/${annRow.id}/attachment-link`
  const preview = await expectBytes('announcement', await api('GET', annLink, employee), attachment, { disposition: 'inline', type: 'application/pdf', label: 'targeted employee preview/download' })
  check('announcement', /filename\*=UTF-8''PHASE53-SYN-memo\.pdf/.test(preview.disposition), 'original file name offered for download')
  await expectBytes('announcement', await api('GET', annLink, director), attachment, { disposition: 'inline', type: 'application/pdf', label: 'director in target department preview' })
  await expectBytes('announcement', await api('GET', annLink, admin), attachment, { disposition: 'inline', type: 'application/pdf', label: 'HCGA preview' })
  check('announcement', (await api('GET', annLink, null)).status === 401, 'anonymous link 401')
  check('announcement', (await api('GET', annLink, outsider)).status === 404, 'employee outside target department link 404')
  const historical = (await db.query(`SELECT id::text FROM public.announcements WHERE title NOT LIKE $1`, [`${MARK}%`])).rows
  check('announcement', historical.length === 1 && (await api('GET', `/api/me/announcements/${historical[0].id}/attachment-link`, admin)).status === 404,
    'historical announcement without attachment still has no link (404)')
  const imageStored = await upload(annUpload, admin, image, `${MARK}-poster.png`, 'image/png')
  const imageTitle = `${MARK} image fixture ${suffix}`
  check('announcement', (await api('POST', '/api/announcements', admin, { ...base, target_type: 'all', target_id: null, title: imageTitle,
    attachment_token: imageStored.data.attachment_token })).status === 200, 'HCGA published all-staff announcement with PNG')
  const imageId = (await db.query('SELECT id::text FROM public.announcements WHERE title=$1', [imageTitle])).rows[0].id
  const imagePreview = await expectBytes('announcement', await api('GET', `/api/me/announcements/${imageId}/attachment-link`, outsider), image,
    { disposition: 'inline', type: 'image/png', label: 'all-staff image preview' })
  check('announcement', imagePreview.csp?.startsWith('sandbox'), 'image preview served with sandbox CSP')

  // ---- signed-link error handling --------------------------------------
  check('global', (await fetchFile(origin + '/api/files/unsigned.pdf')).status === 404, 'unsigned file request 404')
  const genuine = new URL((await api('POST', fleetLink, admin, {})).data.url)
  const token = genuine.searchParams.get('token')
  genuine.searchParams.set('token', token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA'))
  check('global', (await fetchFile(genuine.href)).status === 404, 'tampered signature 404')
  const [payload, signature] = token.split('.')
  const forged = JSON.parse(Buffer.from(payload, 'base64url').toString()); forged.p = travelPath; forged.b = 'dinas-files'
  genuine.searchParams.set('token', Buffer.from(JSON.stringify(forged)).toString('base64url') + '.' + signature)
  check('global', (await fetchFile(genuine.href)).status === 404, 'payload swapped to another object 404')

  // ---- fleet soft delete (migration 032) -------------------------------
  check('fleet', (await api('DELETE', `/api/fleet/documents/${documentId}`, admin)).status === 200, 'HCGA deleted document metadata')
  const listedAfter = await api('GET', `/api/fleet/documents?owner_type=UNIT&owner_id=${unitId}`, admin)
  check('fleet', !listedAfter.data.result.some(row => row.id === documentId), 'deleted document hidden from list')
  check('fleet', (await api('POST', fleetLink, admin, {})).status === 404, 'deleted document link 404')
  check('fleet', await storedSha('fleet-asset-docs', fleetPath) === sha(document), 'soft-deleted document object retained (V17 soft delete)')

  const total = Object.values(results).reduce((sum, list) => sum + list.length, 0)
  console.log(JSON.stringify({ database: DATABASE, synthetic: true, historical_links_created: 0, checks: total,
    travel: results.travel.length, fleet: results.fleet.length, announcement: results.announcement.length, global: results.global.length,
    fixtures: created }, null, 1))
} finally {
  await db.end()
}
