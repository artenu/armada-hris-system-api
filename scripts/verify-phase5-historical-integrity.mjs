// Read-only: re-hash every historical backup object in the immutable backup
// and in shared local DEV storage against the private SHA-256 inventory.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const inventory = JSON.parse(await readFile(join(root, 'database/private/phase5-backup-inventory.json')))
const reconciliation = JSON.parse(await readFile(join(root, 'database/private/phase5-business-reconciliation.json')))
const roots = { backup: join(root, '..', 'db', 'storage', 'objects'), dev_storage: join(root, 'storage') }

const sha256 = path => new Promise((resolve, reject) => {
  const hash = createHash('sha256')
  createReadStream(path).on('error', reject).on('data', chunk => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')))
})

assert.equal(inventory.entries.length, 162)
const result = {}
for (const [name, base] of Object.entries(roots)) {
  const summary = { verified: 0, missing: 0, size_mismatch: 0, sha256_mismatch: 0, bytes: 0 }
  for (const entry of inventory.entries) {
    const path = join(base, ...entry.key.split('/'))
    let info
    try { info = await stat(path) } catch { summary.missing++; continue }
    if (!info.isFile() || info.size !== entry.size) { summary.size_mismatch++; continue }
    if (await sha256(path) !== entry.sha256) { summary.sha256_mismatch++; continue }
    summary.verified++; summary.bytes += info.size
  }
  result[name] = summary
}
const unreferenced = new Set(inventory.entries.map(entry => entry.key))
for (const ref of reconciliation.references) if (ref.present) unreferenced.delete(ref.key)
console.log(JSON.stringify({ objects: inventory.entries.length, ...result,
  historical_references: reconciliation.summary.total_references,
  missing_references: reconciliation.summary.missing_references, unreferenced_objects: unreferenced.size }))
for (const summary of Object.values(result)) assert.equal(summary.verified, 162)
assert.equal(reconciliation.summary.missing_references, 0)
assert.equal(unreferenced.size, 21)
