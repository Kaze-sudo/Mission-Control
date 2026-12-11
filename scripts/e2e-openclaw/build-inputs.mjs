/**
 * Build-input fingerprint shared by the E2E harness and the gate command.
 *
 * The harness serves `.next/standalone`, so it must decide whether that
 * artifact can be proven current. Source mtimes are not enough: a checkout
 * restores old timestamps, and a lockfile, config or Node change leaves every
 * source file untouched. Both callers therefore hash the same inputs into the
 * same record file.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const BUILD_INPUTS = [
  'package.json',
  'pnpm-lock.yaml',
  'next.config.js',
  'tsconfig.json',
  'postcss.config.mjs',
]

export const FINGERPRINT_FILE = path.join('.next', 'e2e-build-inputs')

/** Newest mtime of the build inputs, so a fresh artifact is recognisable. */
export function newestBuildInputMtimeMs(repoRoot) {
  let newest = 0
  for (const entry of BUILD_INPUTS) {
    try {
      const { mtimeMs } = fs.statSync(path.join(repoRoot, entry))
      if (mtimeMs > newest) newest = mtimeMs
    } catch {
      // A missing input is hashed as "missing" and cannot be newer.
    }
  }
  return newest
}

export function buildInputsFingerprint(repoRoot) {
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

export function readRecordedFingerprint(repoRoot) {
  try {
    return fs.readFileSync(path.join(repoRoot, FINGERPRINT_FILE), 'utf8').trim()
  } catch {
    return ''
  }
}

export function recordFingerprint(repoRoot, value = buildInputsFingerprint(repoRoot)) {
  try {
    const file = path.join(repoRoot, FINGERPRINT_FILE)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${value}\n`)
    return true
  } catch {
    // A read-only artifact directory only costs a rebuild on the next run.
    return false
  }
}
