#!/usr/bin/env node
/**
 * One command for the full check gate.
 *
 * Every step is a real pnpm script, run in order, with its full output echoed
 * and captured. The run ends with a report file in `docs/gates/` that names the
 * commit, the branch, each step's exit code and duration, and the tail of any
 * failing output. The board links to that file instead of copying numbers by
 * hand, so a recorded gate always points at the tree that produced it.
 *
 * Usage:
 *   pnpm gate                          # lint, typecheck, unit, parity, build, e2e
 *   pnpm gate --steps=lint,typecheck   # only these steps
 *   pnpm gate --skip=e2e               # all but these
 *   pnpm gate --keep-going             # do not stop at the first failure
 *   pnpm gate --out=docs/gates/x.md    # fixed report path
 */
import { spawn, spawnSync } from 'node:child_process'
import { recordFingerprint } from './e2e-openclaw/build-inputs.mjs'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const STEPS = [
  { id: 'lint', script: 'lint', label: 'ESLint' },
  { id: 'typecheck', script: 'typecheck', label: 'TypeScript' },
  { id: 'unit', script: 'test', label: 'Unit tests (vitest)' },
  { id: 'parity', script: 'api:parity', label: 'API parity' },
  { id: 'build', script: 'build', label: 'Production build' },
  { id: 'e2e', script: 'test:e2e', label: 'E2E (playwright)' },
]

const MAX_CAPTURE_CHARS = 40_000

function readOption(name) {
  const prefix = `--${name}=`
  const found = process.argv.find(arg => arg.startsWith(prefix))
  return found ? found.slice(prefix.length) : null
}

function listOption(name) {
  const value = readOption(name)
  if (!value) return null
  return new Set(value.split(',').map(item => item.trim()).filter(Boolean))
}

function selectSteps() {
  const only = listOption('steps')
  const skip = listOption('skip')
  const unknown = [...(only ?? []), ...(skip ?? [])].filter(id => !STEPS.some(step => step.id === id))
  if (unknown.length > 0) {
    process.stderr.write(`Unknown step(s): ${unknown.join(', ')}\nKnown steps: ${STEPS.map(s => s.id).join(', ')}\n`)
    process.exit(2)
  }
  return STEPS.filter(step => (only ? only.has(step.id) : true) && !(skip?.has(step.id) ?? false))
}

function gitValue(args, fallback) {
  const result = spawnSync('git', args, { encoding: 'utf8' })
  if (result.status !== 0) return fallback
  return result.stdout.trim() || fallback
}

function runStep(step) {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    const child = spawn('pnpm', ['run', step.script], {
      cwd: process.cwd(),
      env: process.env,
      // pnpm is a .cmd shim on Windows, which spawn cannot run without a shell.
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let capture = ''
    let truncated = false
    const record = (chunk) => {
      const text = chunk.toString()
      process.stdout.write(text)
      if (truncated) return
      capture += text
      if (capture.length > MAX_CAPTURE_CHARS) {
        capture = capture.slice(-MAX_CAPTURE_CHARS)
        truncated = true
      }
    }
    child.stdout.on('data', record)
    child.stderr.on('data', record)
    child.on('error', (err) => {
      record(`${String(err)}\n`)
      resolve({ step, code: 1, seconds: (Date.now() - startedAt) / 1000, output: capture, truncated })
    })
    child.on('close', (code, signal) => {
      resolve({
        step,
        code: code ?? (signal ? 1 : 0),
        seconds: (Date.now() - startedAt) / 1000,
        output: capture,
        truncated,
      })
    })
  })
}

function fmtSeconds(seconds) {
  return seconds >= 60 ? `${(seconds / 60).toFixed(1)} min` : `${seconds.toFixed(1)} s`
}

function writeReport(results) {
  const branch = gitValue(['rev-parse', '--abbrev-ref', 'HEAD'], 'unknown')
  const sha = gitValue(['rev-parse', '--short', 'HEAD'], 'unknown')
  const dirty = gitValue(['status', '--porcelain'], '') !== ''
  const stamp = new Date()
  const iso = stamp.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const outPath = readOption('out')
    ?? path.join('docs', 'gates', `${stamp.toISOString().slice(0, 10)}-${sha}${dirty ? '-dirty' : ''}-${iso.slice(11)}.md`)

  const lines = [
    `# Gate report — ${sha}${dirty ? ' (dirty tree)' : ''}`,
    '',
    `- Branch: \`${branch}\``,
    `- Commit: \`${sha}\`${dirty ? ' plus uncommitted changes' : ''}`,
    `- Run at: ${stamp.toISOString()}`,
    `- Node: ${process.version} on ${process.platform}`,
    `- Command: \`pnpm gate${process.argv.slice(2).join('')}\``,
    '',
    '| Step | Script | Result | Time |',
    '| --- | --- | --- | --- |',
  ]
  let ranSeconds = 0
  for (const result of results) {
    ranSeconds += result.seconds
    const status = result.skipped
      ? 'not run'
      : result.code === 0 ? 'pass' : `**fail** (exit ${result.code})`
    lines.push(`| ${result.step.label} | \`pnpm ${result.step.script}\` | ${status} | ${result.skipped ? '—' : fmtSeconds(result.seconds)} |`)
  }
  lines.push('', `Total step time: ${fmtSeconds(ranSeconds)}`, '')

  for (const result of results) {
    if (result.skipped || result.code === 0) continue
    lines.push(`## Failure — ${result.step.label}`, '', '```')
    lines.push(result.output.trim().split('\n').slice(-80).join('\n'))
    lines.push('```', '')
    if (result.truncated) lines.push('(output clipped to the last part of the run)', '')
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, `${lines.join('\n')}\n`)
  return outPath
}

const steps = selectSteps()
if (steps.length === 0) {
  process.stderr.write('No steps selected.\n')
  process.exit(2)
}

const keepGoing = process.argv.includes('--keep-going')
const results = []
let failed = false

for (const step of steps) {
  process.stdout.write(`\n[gate] ${step.label} — pnpm run ${step.script}\n`)
  const result = await runStep(step)
  results.push(result)
  process.stdout.write(`[gate] ${step.label}: ${result.code === 0 ? 'pass' : `FAIL (exit ${result.code})`} in ${fmtSeconds(result.seconds)}\n`)
  // Record what the build was made from, so the E2E harness that follows this
  // command does not rebuild the same tree a second time.
  if (result.code === 0 && step.id === 'build') recordFingerprint(process.cwd())
  if (result.code !== 0) {
    failed = true
    if (!keepGoing) {
      const rest = steps.slice(results.length)
      for (const skipped of rest) results.push({ step: skipped, code: null, seconds: 0, output: '', skipped: true })
      break
    }
  }
}

const reportPath = writeReport(results)
process.stdout.write(`\n[gate] report: ${reportPath}\n`)
process.stdout.write(`[gate] ${failed ? 'FAILED' : 'PASSED'} — ${results.filter(r => r.code === 0).length}/${results.length} steps passed\n`)
process.exit(failed ? 1 : 0)
