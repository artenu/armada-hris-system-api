import { spawn, spawnSync } from 'node:child_process'

export function parseCsv(input) {
  const rows = []
  let row = [], value = '', quoted = false
  const text = input.replace(/^\uFEFF/, '')
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { value += '"'; i++ }
      else if (char === '"') quoted = false
      else value += char
    } else if (char === '"') {
      if (value) throw new Error('Invalid CSV quote')
      quoted = true
    } else if (char === ',') { row.push(value); value = '' }
    else if (char === '\n') {
      row.push(value.replace(/\r$/, ''))
      if (row.some(field => field !== '')) rows.push(row)
      row = []; value = ''
    } else value += char
  }
  if (quoted) throw new Error('Unterminated CSV quote')
  if (value || row.length) { row.push(value.replace(/\r$/, '')); rows.push(row) }
  if (!rows.length) throw new Error('Empty CSV')
  const [header, ...data] = rows
  if (new Set(header).size !== header.length) throw new Error('Duplicate CSV column')
  return data.map((fields, index) => {
    if (fields.length !== header.length) throw new Error(`CSV row ${index + 2} has wrong column count`)
    return Object.fromEntries(header.map((key, position) => [key, fields[position]]))
  })
}

function decodeCopy(value) {
  if (value === '\\N') return null
  return value.replace(/\\([\\tnr])/g, (_, char) => ({ t: '\t', n: '\n', r: '\r', '\\': '\\' })[char])
}

export function parsePgCopy(text, schema) {
  const tables = new Map()
  let columns = null, rows = null
  for (const line of text.split(/\r?\n/)) {
    const start = new RegExp(`^COPY ${schema}\\.([a-zA-Z0-9_]+) \\(([^)]+)\\) FROM stdin;$`).exec(line)
    if (start) {
      columns = start[2].split(', ')
      rows = []
      tables.set(start[1], rows)
      continue
    }
    if (line === '\\.') { columns = null; rows = null; continue }
    if (!rows) continue
    const fields = line.split('\t').map(decodeCopy)
    if (fields.length !== columns.length) throw new Error('Malformed PostgreSQL COPY row')
    rows.push(Object.fromEntries(columns.map((column, index) => [column, fields[index]])))
  }
  return tables
}

export function archiveTables(archive, schema, names) {
  const bin = process.env.PG_RESTORE_BIN || 'pg_restore'
  const args = ['--data-only', `--schema=${schema}`, ...names.map(name => `--table=${name}`), '-f', '-', archive]
  const result = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 150 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`pg_restore failed: ${result.stderr?.slice(0, 250)}`)
  const tables = parsePgCopy(result.stdout, schema)
  for (const name of names) if (!tables.has(name)) throw new Error(`Missing ${schema}.${name} data in archive`)
  return tables
}

export async function archiveRowCounts(archive, schema) {
  const bin = process.env.PG_RESTORE_BIN || 'pg_restore'
  const child = spawn(bin, ['--data-only', `--schema=${schema}`, '-f', '-', archive],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  const counts = new Map()
  let current = null, carry = '', errors = ''
  child.stderr.on('data', chunk => { errors += chunk.toString().slice(0, 500) })
  const closed = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`pg_restore failed: ${errors.slice(0, 250)}`)))
  })
  function line(text) {
    const header = new RegExp(`^COPY ${schema}\\.([a-zA-Z0-9_]+) \\(`).exec(text)
    if (header) { current = header[1]; counts.set(current, 0) }
    else if (text === '\\.') current = null
    else if (current) counts.set(current, counts.get(current) + 1)
  }
  for await (const chunk of child.stdout) {
    carry += chunk.toString('utf8')
    let end
    while ((end = carry.indexOf('\n')) !== -1) {
      line(carry.slice(0, end).replace(/\r$/, ''))
      carry = carry.slice(end + 1)
    }
  }
  if (carry) line(carry)
  await closed
  return counts
}

export function cents(value) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value ?? '0'))
  if (!match) throw new Error('Invalid exact numeric')
  const magnitude = BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'))
  return match[1] ? -magnitude : magnitude
}

export function fileValues(value, nested = false) {
  if (value == null || value === '') return []
  if (typeof value !== 'string') return Array.isArray(value) ? value.flatMap(item => fileValues(item, true))
    : typeof value === 'object' ? Object.values(value).flatMap(item => fileValues(item, true)) : []
  const trimmed = value.trim()
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try { return fileValues(JSON.parse(trimmed), true) } catch { /* report as unresolved below */ }
  }
  if (nested && !/\/.+\.[A-Za-z0-9]{2,5}$/.test(trimmed)) return []
  return [trimmed]
}

export function objectKey(bucket, value) {
  const path = value.replaceAll('\\', '/').trim().replace(/^\/+/, '')
  return path.startsWith(bucket + '/') ? path : `${bucket}/${path}`
}
