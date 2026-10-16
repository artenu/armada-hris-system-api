// Phase 6B.1: build the staging application package from a committed revision.
// Local build machine only; never touches a server.
//
//   <node22> scripts/staging-build-release.mjs --sha <full commit> --out <empty dir outside the repo> --node20 <node 20 executable> [--channel staging|production-candidate]
//
// Sources come from `git archive <sha>` (never the working tree, whose ignored
// cpanel/.env.local points at localhost). The frontend is built twice with the
// staging build settings and must be byte-identical. The backend gets
// production dependencies only, via `npm ci --omit=dev` from the committed lock
// file, and is smoke-imported with Node 20. The package is scanned for DEV
// secrets, then SHA256SUMS and RELEASE.json are written.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) => index % 2 ? pairs : [...pairs, [value.replace(/^--/, ''), all[index + 1]]], []))
assert.ok(Object.keys(args).every(key => ['channel', 'node20', 'out', 'sha'].includes(key)), 'Unknown argument')
assert.ok(args.sha && args.out && args.node20, 'Usage: --sha <commit> --out <empty dir> --node20 <node 20 exe> [--channel staging|production-candidate]')
const channel = args.channel || 'staging'
assert.ok(['staging', 'production-candidate'].includes(channel), 'Unsupported release channel')
const backendRoot = fileURLToPath(new URL('../', import.meta.url))
const repo = resolve(backendRoot, '..')
const git = (...a) => execFileSync('git', a, { cwd: repo }).toString().trim()
assert.match(process.version, /^v22\./, 'Build with Node 22 (frontend requires >=22.13)')
assert.equal(git('rev-parse', `${args.sha}^{commit}`), args.sha, 'Pass the full commit SHA')
assert.equal(git('status', '--porcelain'), '', 'Working tree must be clean')
const out = resolve(args.out)
assert.ok(!out.startsWith(repo + sep), 'Write the package outside the repository')
assert.equal((await readdir(out).catch(() => [])).length, 0, 'Output directory must be empty')
const node20 = execFileSync(args.node20, ['-v']).toString().trim()
assert.match(node20, /^v20\./, '--node20 must be a Node 20 executable')
const sha256 = data => createHash('sha256').update(data).digest('hex')
async function walk(dir) { const list = []; for (const e of await readdir(dir, { withFileTypes: true })) {
  const p = join(dir, e.name); if (e.isDirectory()) list.push(...await walk(p)); else list.push(p) } return list }
async function sums(dir) { const lines = []; for (const p of (await walk(dir)).sort()) lines.push(`${sha256(await readFile(p))}  ${relative(dir, p).split(sep).join('/')}`); return lines }

const work = await mkdtemp(join(tmpdir(), 'ass-release-'))
try {
  // ---- Sources from the commit ------------------------------------------------
  const archive = join(work, 'src.tar')
  execFileSync('git', ['archive', '--format=tar', '-o', archive, args.sha, 'armada-single-system-be', 'armada-single-system-fe-migration'], { cwd: repo })
  // Windows bsdtar (GNU tar from Git Bash treats 'C:' as a remote host).
  execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', archive, '-C', work])
  const fe = join(work, 'armada-single-system-fe-migration'), be = join(work, 'armada-single-system-be')

  // ---- Frontend: static cPanel build, same-origin API (twice, must match) ------
  const lock = await readFile(join(fe, 'package-lock.json'))
  assert.equal(sha256(lock), sha256(await readFile(join(repo, 'armada-single-system-fe-migration', 'package-lock.json'))), 'frontend lock file differs from the installed node_modules')
  await symlink(join(repo, 'armada-single-system-fe-migration', 'node_modules'), join(fe, 'node_modules'), 'junction')
  const viteEnv = { ...process.env, VITE_STANDALONE_AUTH: 'true', VITE_API_BASE_URL: '' }
  for (const key of Object.keys(viteEnv)) if (key.startsWith('VITE_') && !['VITE_STANDALONE_AUTH', 'VITE_API_BASE_URL'].includes(key)) delete viteEnv[key]
  const buildFrontend = async target => {
    execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--config', 'vite.cpanel.config.ts'], { cwd: fe, env: viteEnv, stdio: 'ignore' })
    await cp(join(fe, 'cpanel-dist'), target, { recursive: true })
  }
  await buildFrontend(join(work, 'fe-a')); await buildFrontend(join(work, 'fe-b'))
  const feA = await sums(join(work, 'fe-a')), feB = await sums(join(work, 'fe-b'))
  assert.deepEqual(feA, feB, 'frontend build is not reproducible')
  await cp(join(work, 'fe-a'), join(out, 'frontend'), { recursive: true })

  // ---- Backend: runtime files + production dependencies ------------------------
  const backend = join(out, 'backend')
  for (const item of ['src', 'package.json', 'package-lock.json', '.env.example', 'AGENTS.md']) await cp(join(be, item), join(backend, item), { recursive: true })
  for (const item of ['migrations', 'baseline', 'bootstrap']) await cp(join(be, 'database', item), join(backend, 'database', item), { recursive: true })
  await mkdir(join(backend, 'scripts'), { recursive: true })
  await cp(join(be, 'scripts', 'staging-init-uat-access.mjs'), join(backend, 'scripts', 'staging-init-uat-access.mjs'))
  execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts=false', '--no-audit', '--no-fund'], { cwd: backend, stdio: 'ignore', shell: true })
  // Node 20 must load the whole application graph (bcrypt native prebuild included).
  execFileSync(args.node20, ['--input-type=module', '-e',
    "process.env.NODE_ENV='test';process.env.DB_HOST='127.0.0.1';process.env.DB_NAME='x';process.env.DB_USER='x';process.env.DB_PASSWORD='x';process.env.JWT_ACCESS_SECRET='x'.repeat(40);" +
    "const { buildApp } = await import('./src/app.js'); const app = buildApp(); await app.ready(); const b = await import('bcrypt'); if (!(await b.default.compare('a', await b.default.hash('a', 4)))) process.exit(2); await app.close(); process.exit(0)"],
  { cwd: backend, stdio: 'ignore' })

  // ---- Copy runbook/templates from the commit ---------------------------------
  await cp(join(fe, 'docs', 'staging'), join(out, 'docs'), { recursive: true })

  // ---- Secret and leak scan ---------------------------------------------------
  const secrets = []
  const dotenv = await readFile(join(repo, 'armada-single-system-be', '.env'), 'utf8').catch(() => '')
  for (const line of dotenv.split(/\r?\n/)) { const m = /^(JWT_ACCESS_SECRET|DB_PASSWORD|STORAGE_SIGNING_SECRET)=(.{8,})$/.exec(line.trim()); if (m) secrets.push(m[2]) }
  const privateDir = join(repo, 'armada-single-system-be', 'database', 'private')
  for (const file of ['admin-password.txt', 'dev-payroll-pin.local.txt']) { const v = (await readFile(join(privateDir, file), 'utf8').catch(() => '')).trim(); if (v.length >= 6) secrets.push(v) }
  const credentialLines = (await readFile(join(privateDir, 'dev-seed-credentials.local.txt'), 'utf8').catch(() => '')).split(/\r?\n/)
  for (let i = 0; i < credentialLines.length; i++) if (/^dev\./.test(credentialLines[i]) && (credentialLines[i + 1] ?? '').length >= 12) secrets.push(credentialLines[i + 1])
  const files = await walk(out)
  const scan = { files: files.length, dev_secret_hits: 0, env_files: 0, private_paths: 0, localhost_api: 0, supabase_hosts: 0 }
  for (const file of files) {
    const rel = relative(out, file).split(sep).join('/')
    if (/(^|\/)\.env(\.|$)(?!example)/.test(rel) && !rel.endsWith('.env.example')) scan.env_files++
    // Credential files only; node_modules/pgpass is the pg client's reader library.
    if (/database\/private\/|(^|\/)(pgpass\.conf|\.pgpass)$/.test(rel)) scan.private_paths++
    const text = (await readFile(file)).toString('latin1')
    if (secrets.some(secret => text.includes(secret))) scan.dev_secret_hits++
    if (rel.startsWith('frontend/') && /localhost:30\d\d/.test(text)) scan.localhost_api++
    if (rel.startsWith('frontend/') && /supabase\.(co|in)/.test(text)) scan.supabase_hosts++
  }
  assert.ok(secrets.length > 0, 'secret scan needs the local secret sources')
  assert.deepEqual([scan.dev_secret_hits, scan.env_files, scan.private_paths, scan.localhost_api, scan.supabase_hosts], [0, 0, 0, 0, 0], JSON.stringify(scan))

  // ---- Release metadata and checksums -----------------------------------------
  const release = { package: `armada-single-system-${channel}`, channel, release_sha: args.sha, branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    commit_date: git('show', '-s', '--format=%cI', args.sha), built_at: new Date().toISOString(),
    deployment_targets: { frontend: 'Jakhoster', backend: 'ARMADA-SRV' }, deployment_performed: false,
    build_node: process.version, runtime_node: 'Node 20 (verified with ' + node20 + ')', npm: execFileSync('npm', ['-v'], { shell: true }).toString().trim(),
    frontend: { build: 'vite build --config vite.cpanel.config.ts', env: { VITE_STANDALONE_AUTH: 'true', VITE_API_BASE_URL: '(empty: same-origin /api)' },
      reproducible: true, lock_sha256: sha256(lock) },
    backend: { install: 'npm ci --omit=dev', lock_sha256: sha256(await readFile(join(be, 'package-lock.json'))), node20_import_check: 'pass' },
    secret_scan: { ...scan, secrets_checked: secrets.length } }
  await writeFile(join(out, 'RELEASE.json'), JSON.stringify(release, null, 2))
  const lines = await sums(out)
  await writeFile(join(out, 'SHA256SUMS'), lines.join('\n') + '\n')
  console.log(JSON.stringify({ out, release_sha: args.sha, files: lines.length, frontend_files: feA.length, secret_scan: release.secret_scan, node20 }, null, 1))
} finally { await rm(work, { recursive: true, force: true }) }
