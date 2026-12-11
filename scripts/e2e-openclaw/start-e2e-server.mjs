#!/usr/bin/env node
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import Database from 'better-sqlite3'

async function findAvailablePort(host = '127.0.0.1') {
  return await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, host, () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('failed to resolve dynamic port')))
        return
      }
      const { port } = address
      server.close((err) => {
        if (err) reject(err)
        else resolve(port)
      })
    })
  })
}

const modeArg = process.argv.find((arg) => arg.startsWith('--mode='))
const mode = modeArg ? modeArg.split('=')[1] : 'local'
if (mode !== 'local' && mode !== 'gateway') {
  process.stderr.write(`Invalid mode: ${mode}\n`)
  process.exit(1)
}

const repoRoot = process.cwd()
const fixtureSource = path.join(repoRoot, 'tests', 'fixtures', 'openclaw')
const runtimeRoot = path.join(repoRoot, '.tmp', 'e2e-openclaw', mode)
const dataDir = path.join(runtimeRoot, 'data')
const openCodeDir = path.join(runtimeRoot, '.local', 'share', 'opencode')
const openCodeDbPath = path.join(openCodeDir, 'opencode-e2e.db')
const mockBinDir = path.join(repoRoot, 'scripts', 'e2e-openclaw', 'bin')
const skillsRoot = path.join(runtimeRoot, 'skills')
// Claude Code home for the offline harness: /api/status derives `claudeHome`
// from existsSync(<claudeHome>/projects), so seed one under the runtime root
// instead of depending on the host's real ~/.claude.
const claudeHomeDir = path.join(runtimeRoot, '.claude')

function findStandaloneServer(root) {
  const direct = path.join(root, '.next', 'standalone', 'server.js')
  if (fs.existsSync(direct)) return direct

  const standaloneRoot = path.join(root, '.next', 'standalone')
  if (!fs.existsSync(standaloneRoot)) return null

  const stack = [standaloneRoot]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current) continue
    const entries = fs.readdirSync(current, { withFileTypes: true })
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile() && entry.name === 'server.js') {
        return full
      }
    }
  }

  return null
}

function runBlocking(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: repoRoot,
      env: baseEnv,
      stdio: 'inherit',
      // pnpm is a .cmd shim on Windows, which spawn cannot run without a shell.
      shell: process.platform === 'win32',
      ...options,
    })
    child.on('error', reject)
    child.on('exit', (code, signal) => {
      if (code === 0) return resolve(undefined)
      reject(new Error(`${command} ${args.join(' ')} exited with code ${code ?? 'null'} signal ${signal ?? 'none'}`))
    })
  })
}

fs.rmSync(runtimeRoot, { recursive: true, force: true })
fs.mkdirSync(runtimeRoot, { recursive: true })
fs.mkdirSync(dataDir, { recursive: true })
fs.mkdirSync(openCodeDir, { recursive: true })
fs.mkdirSync(path.join(claudeHomeDir, 'projects'), { recursive: true })
fs.cpSync(fixtureSource, runtimeRoot, { recursive: true })

const openCodeDb = new Database(openCodeDbPath)
const now = Date.now()
openCodeDb.exec(`
  CREATE TABLE IF NOT EXISTS project (
    id TEXT PRIMARY KEY,
    worktree TEXT,
    vcs TEXT,
    name TEXT,
    icon_url TEXT,
    icon_color TEXT,
    time_created INTEGER,
    time_updated INTEGER,
    time_initialized INTEGER,
    sandboxes TEXT,
    commands TEXT
  );
  CREATE TABLE IF NOT EXISTS session (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    parent_id TEXT,
    slug TEXT,
    title TEXT,
    directory TEXT,
    time_created INTEGER,
    time_updated INTEGER,
    version TEXT,
    share_url TEXT,
    summary_additions INTEGER,
    summary_deletions INTEGER,
    summary_files INTEGER,
    summary_diffs TEXT,
    revert TEXT,
    permission TEXT,
    time_compacting INTEGER,
    time_archived INTEGER,
    workspace_id TEXT
  );
  CREATE TABLE IF NOT EXISTS message (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    data TEXT,
    time_created INTEGER,
    time_updated INTEGER
  );
`)
openCodeDb.prepare(`INSERT OR REPLACE INTO project (id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
  'proj_e2e',
  '/tmp/opencode-e2e-project',
  'git',
  null,
  null,
  null,
  now - 10000,
  now,
  null,
  '[]',
  null,
)
openCodeDb.prepare(`INSERT OR REPLACE INTO session (id, project_id, parent_id, slug, title, directory, time_created, time_updated, version, share_url, summary_additions, summary_deletions, summary_files, summary_diffs, revert, permission, time_compacting, time_archived, workspace_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
  'ses_e2e_1',
  'proj_e2e',
  null,
  'hidden-wolf',
  'OpenCode E2E Session',
  '/tmp/opencode-e2e-project',
  now - 10000,
  now - 1000,
  '1.0.0',
  null,
  0,
  0,
  0,
  null,
  null,
  null,
  null,
  null,
  null,
)
openCodeDb.prepare(`INSERT OR REPLACE INTO message (id, session_id, data, time_created, time_updated) VALUES (?, ?, ?, ?, ?)`).run(
  'msg_e2e_1',
  'ses_e2e_1',
  JSON.stringify({ role: 'user', model: { providerID: 'anthropic', modelID: 'claude-sonnet-4-5' }, tokens: { input: 12, output: 0 } }),
  now - 10000,
  now - 10000,
)
openCodeDb.prepare(`INSERT OR REPLACE INTO message (id, session_id, data, time_created, time_updated) VALUES (?, ?, ?, ?, ?)`).run(
  'msg_e2e_2',
  'ses_e2e_1',
  JSON.stringify({ role: 'assistant', providerID: 'anthropic', modelID: 'claude-sonnet-4-5', content: 'CONTINUE_OK', tokens: { input: 0, output: 6 } }),
  now - 5000,
  now - 1000,
)
openCodeDb.close()

const gatewayHost = '127.0.0.1'
const gatewayPort = String(await findAvailablePort(gatewayHost))

const baseEnv = {
  ...process.env,
  API_KEY: process.env.API_KEY || 'test-api-key-e2e-12345',
  AUTH_USER: process.env.AUTH_USER || 'admin',
  AUTH_PASS: process.env.AUTH_PASS || 'admin',
  HOSTNAME: '127.0.0.1',
  PORT: '3005',
  MISSION_CONTROL_TEST_MODE: process.env.MISSION_CONTROL_TEST_MODE || '1',
  MC_DISABLE_RATE_LIMIT: '1',
  MISSION_CONTROL_DATA_DIR: dataDir,
  MISSION_CONTROL_DB_PATH: path.join(dataDir, 'mission-control.db'),
  HOME: runtimeRoot,
  OPENCODE_DB_PATH: openCodeDbPath,
  OPENCLAW_STATE_DIR: runtimeRoot,
  OPENCLAW_CONFIG_PATH: path.join(runtimeRoot, 'openclaw.json'),
  OPENCLAW_GATEWAY_HOST: gatewayHost,
  OPENCLAW_GATEWAY_PORT: gatewayPort,
  OPENCLAW_BIN: path.join(mockBinDir, 'openclaw'),
  MC_CLAUDE_HOME: claudeHomeDir,
  OPENCODE_BIN: path.join(mockBinDir, 'opencode'),
  CLAWDBOT_BIN: path.join(mockBinDir, 'clawdbot'),
  MC_SKILLS_USER_AGENTS_DIR: path.join(skillsRoot, 'user-agents'),
  MC_SKILLS_USER_CODEX_DIR: path.join(skillsRoot, 'user-codex'),
  MC_SKILLS_PROJECT_AGENTS_DIR: path.join(skillsRoot, 'project-agents'),
  MC_SKILLS_PROJECT_CODEX_DIR: path.join(skillsRoot, 'project-codex'),
  MC_SKILLS_OPENCLAW_DIR: path.join(skillsRoot, 'openclaw'),
  PATH: `${mockBinDir}:${process.env.PATH || ''}`,
  E2E_GATEWAY_EXPECTED: mode === 'gateway' ? '1' : '0',
}

const children = []
let app = null

if (mode === 'gateway') {
  const gw = spawn('node', ['scripts/e2e-openclaw/mock-gateway.mjs'], {
    cwd: repoRoot,
    env: baseEnv,
    stdio: 'inherit',
  })
  gw.on('error', (err) => {
    process.stderr.write(`[openclaw-e2e] mock gateway failed to start: ${String(err)}\n`)
    shutdown('SIGTERM')
    process.exit(1)
  })
  gw.on('exit', (code, signal) => {
    const exitCode = code ?? (signal ? 1 : 0)
    if (exitCode !== 0) {
      process.stderr.write(`[openclaw-e2e] mock gateway exited unexpectedly (code=${exitCode}, signal=${signal ?? 'none'})\n`)
      shutdown('SIGTERM')
      process.exit(exitCode)
    }
  })
  children.push(gw)
}

const buildIdPath = path.join(repoRoot, '.next', 'BUILD_ID')

/**
 * Newest mtime of the code this harness serves. Test files are skipped because
 * they never reach the bundle, so editing a test must not force a rebuild.
 */
const SOURCE_ROOTS = ['src', 'public']
const SOURCE_FILES = ['next.config.js', 'package.json', 'postcss.config.mjs', 'tsconfig.json']

function newestSourceMtimeMs(root) {
  let newest = 0
  const consider = (file) => {
    try {
      const { mtimeMs } = fs.statSync(file)
      if (mtimeMs > newest) newest = mtimeMs
    } catch {
      // A file that vanished mid-scan cannot be newer than the artifact.
    }
  }
  for (const entry of SOURCE_FILES) consider(path.join(root, entry))
  for (const dir of SOURCE_ROOTS) {
    const abs = path.join(root, dir)
    if (!fs.existsSync(abs)) continue
    for (const entry of fs.readdirSync(abs, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const parent = entry.parentPath ?? entry.path
      const file = path.join(parent, entry.name)
      if (file.includes(`${path.sep}__tests__${path.sep}`)) continue
      consider(file)
    }
  }
  return newest
}

// Build inputs that mtimes cannot see: a checkout restores old timestamps, and
// a dependency, config or Node change leaves the source mtime untouched. Hash
// them, record the hash next to the artifact, and treat a difference as stale.
const BUILD_INPUTS = [
  'package.json',
  'pnpm-lock.yaml',
  'next.config.js',
  'tsconfig.json',
  'postcss.config.mjs',
]
const FINGERPRINT_FILE = path.join(repoRoot, '.next', 'e2e-build-inputs')

function buildInputsFingerprint() {
  const hash = crypto.createHash('sha256')
  hash.update(`node ${process.version}\n`)
  for (const entry of BUILD_INPUTS) {
    const file = path.join(repoRoot, entry)
    hash.update(`${entry}\n`)
    try {
      hash.update(fs.readFileSync(file))
    } catch {
      hash.update('missing')
    }
  }
  return hash.digest('hex')
}

function recordedFingerprint() {
  try {
    return fs.readFileSync(FINGERPRINT_FILE, 'utf8').trim()
  } catch {
    return ''
  }
}

function recordFingerprint(value) {
  try {
    fs.mkdirSync(path.dirname(FINGERPRINT_FILE), { recursive: true })
    fs.writeFileSync(FINGERPRINT_FILE, `${value}\n`)
  } catch {
    // A read-only artifact directory only costs a rebuild on the next run.
  }
}

// The harness serves `.next/standalone`, never the source. A stale artifact is
// how a spec ends up testing old behavior (for example a login page that does
// not hydrate), so rebuild whenever the artifact cannot be proven current.
// MC_E2E_REBUILD=1 forces a build; MC_E2E_SKIP_BUILD=1 trusts the artifact.
const artifactMtimeMs = fs.existsSync(buildIdPath) ? fs.statSync(buildIdPath).mtimeMs : 0
const sourceMtimeMs = newestSourceMtimeMs(repoRoot)
const currentFingerprint = buildInputsFingerprint()

function buildReason() {
  if (process.env.MC_E2E_SKIP_BUILD === '1') return null
  if (!artifactMtimeMs) return 'no build found'
  if (process.env.MC_E2E_REBUILD === '1') return 'MC_E2E_REBUILD=1'
  if (recordedFingerprint() !== currentFingerprint) return 'build inputs changed'
  if (sourceMtimeMs > artifactMtimeMs) return 'standalone artifact is older than the source'
  return null
}

const reason = buildReason()
if (reason) {
  process.stderr.write(`[openclaw-e2e] ${reason} - running pnpm build\n`)
  await runBlocking('pnpm', ['build'])
  recordFingerprint(currentFingerprint)
} else if (process.env.MC_E2E_SKIP_BUILD === '1') {
  process.stderr.write('[openclaw-e2e] MC_E2E_SKIP_BUILD=1 - serving the existing artifact\n')
}

const standaloneServerPath = findStandaloneServer(repoRoot)

// Serve a hydrated UI: the standalone artifact does not embed .next/static or
// public/ on this repo's build path, so the served HTML references chunk
// hashes the standalone tree does not contain (400s). Mirror
// scripts/start-standalone.sh and refresh both on every harness start.
if (standaloneServerPath) {
  const standaloneDir = path.dirname(standaloneServerPath)
  const standaloneNextDir = path.join(standaloneDir, '.next')
  const repoStaticDir = path.join(repoRoot, '.next', 'static')
  const repoPublicDir = path.join(repoRoot, 'public')
  if (fs.existsSync(repoStaticDir)) {
    fs.rmSync(path.join(standaloneNextDir, 'static'), { recursive: true, force: true })
    fs.cpSync(repoStaticDir, path.join(standaloneNextDir, 'static'), { recursive: true })
  }
  if (fs.existsSync(repoPublicDir)) {
    fs.rmSync(path.join(standaloneDir, 'public'), { recursive: true, force: true })
    fs.cpSync(repoPublicDir, path.join(standaloneDir, 'public'), { recursive: true })
  }
}

app = standaloneServerPath && fs.existsSync(standaloneServerPath)
  ? spawn('node', [standaloneServerPath], {
      cwd: repoRoot,
      env: baseEnv,
      stdio: 'inherit',
    })
  : spawn('pnpm', ['start'], {
      cwd: repoRoot,
      env: baseEnv,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
children.push(app)

function shutdown(signal = 'SIGTERM') {
  for (const child of children) {
    if (!child.killed) {
      try {
        child.kill(signal)
      } catch {
        // noop
      }
    }
  }
}

process.on('SIGINT', () => {
  shutdown('SIGINT')
  process.exit(130)
})
process.on('SIGTERM', () => {
  shutdown('SIGTERM')
  process.exit(143)
})

app.on('exit', (code) => {
  shutdown('SIGTERM')
  process.exit(code ?? 0)
})
