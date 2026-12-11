#!/usr/bin/env node
/**
 * Drop-in replacement for `next build` that preloads the Windows build guard
 * into the next process (see scripts/build-process-guard.cjs and
 * docs/BUILD-WINDOWS.md).
 *
 * `node scripts/next-build.cjs build --webpack` === `next build --webpack`,
 * with the guard installed before any build code runs.
 *
 * Heap is intentionally NOT configured here: the tracer guard removes the
 * machine-wide directory scans that caused the OOM, so default V8 heap sizing
 * is correct. Forcing a large fixed heap would mask regressions.
 *
 * NODE_OPTIONS preloads: a wrapping tool (for example a desktop shell) can
 * export `NODE_OPTIONS=--require "<other helper>.cjs"`. Next 16 re-parses every
 * `--require` it sees (its own execArgv plus NODE_OPTIONS) and joins repeated
 * values into ONE string (`values.require += ' ' + value` in
 * next/dist/server/lib/utils.js), so the build worker tries to load a module
 * named "<guard> <other helper>" and dies with "Cannot find module".
 *
 * Exactly one `--require` may therefore reach Next. The guard and any inherited
 * preload are listed in one generated preload file, and only that file is
 * passed as `--require`; the caller does not have to clear NODE_OPTIONS.
 */
'use strict'

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const repoRoot = path.resolve(__dirname, '..')
const nextBin = path.join(repoRoot, 'node_modules', 'next', 'dist', 'bin', 'next')
const guard = path.join(__dirname, 'build-process-guard.cjs')

/**
 * Split a NODE_OPTIONS string into whitespace-separated tokens, honouring
 * single and double quotes so a quoted path with spaces stays one token.
 * Quotes are removed from the token value.
 */
function tokenizeNodeOptions(raw) {
  const tokens = []
  let current = ''
  let quote = null
  let started = false
  for (const char of String(raw || '')) {
    if (quote) {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started) {
        tokens.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += char
    started = true
  }
  if (started) tokens.push(current)
  return tokens
}

/**
 * Remove every `--require` / `-r` preload from a NODE_OPTIONS string.
 * Returns the remaining options (re-joined with single spaces) and the
 * preload module paths in their original order.
 */
function splitPreloads(raw) {
  const tokens = tokenizeNodeOptions(raw)
  const rest = []
  const preloads = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--require' || token === '-r') {
      const value = tokens[index + 1]
      if (value !== undefined) {
        preloads.push(value)
        index += 1
      }
      continue
    }
    const inline = /^(?:--require|-r)=(.+)$/.exec(token)
    if (inline) {
      preloads.push(inline[1])
      continue
    }
    rest.push(token)
  }
  return { nodeOptions: rest.join(' '), preloads }
}

/**
 * Write one CommonJS file that requires `entries` in order and return its path.
 * Only this file is passed as `--require`, so Next never sees two preloads.
 */
function buildPreloadShim(entries) {
  const file = path.join(
    os.tmpdir(),
    `mc-next-build-preload-${process.pid}-${Date.now().toString(36)}.cjs`
  )
  const lines = ['\'use strict\'', ...entries.map((entry) => `require(${JSON.stringify(entry)})`)]
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
  return file
}

function run(argv) {
  // `next-build.cjs build --webpack ...` forwards verbatim; bare flags (e.g.
  // `next-build.cjs --webpack`) get the `build` command prepended.
  const nextArgs = argv[0] && !argv[0].startsWith('-') ? argv : ['build', ...argv]
  const { nodeOptions, preloads } = splitPreloads(process.env.NODE_OPTIONS)

  const env = { ...process.env }
  if (nodeOptions) env.NODE_OPTIONS = nodeOptions
  else delete env.NODE_OPTIONS

  let shim = null
  let preloadPath = guard
  if (preloads.length > 0) {
    preloadPath = buildPreloadShim([guard, ...preloads])
    shim = preloadPath
    console.warn(
      `[next-build] loading the build guard and inherited NODE_OPTIONS preload(s) from one file: ${preloads.join(', ')}`
    )
  }

  const result = spawnSync(process.execPath, ['--require', preloadPath, nextBin, ...nextArgs], {
    stdio: 'inherit',
    cwd: repoRoot,
    env,
  })

  if (shim) fs.rmSync(shim, { force: true })

  if (result.error) {
    console.error('next-build: failed to launch next:', result.error.message)
    process.exit(1)
  }
  process.exit(result.status ?? 1)
}

if (require.main === module) {
  run(process.argv.slice(2))
}

module.exports = { buildPreloadShim, splitPreloads, tokenizeNodeOptions }
