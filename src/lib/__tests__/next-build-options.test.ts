import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

/**
 * Tests for scripts/next-build.cjs option handling.
 *
 * A wrapping shell can export NODE_OPTIONS with a quoted preload. On Windows
 * that preload used to merge with the build guard's own --require argument, so
 * the Next build worker tried to load "<guard> <preload>" as one module. The
 * launcher now moves inherited preloads into their own --require arguments.
 */

const require = createRequire(import.meta.url)
const {
  buildPreloadShim,
  splitPreloads,
  tokenizeNodeOptions,
} = require('../../../scripts/next-build.cjs') as {
  buildPreloadShim: (entries: string[]) => string
  splitPreloads: (raw: string | undefined) => { nodeOptions: string; preloads: string[] }
  tokenizeNodeOptions: (raw: string | undefined) => string[]
}

describe('next-build NODE_OPTIONS handling', () => {
  it('removes a quoted inherited preload and keeps the rest of the options', () => {
    const result = splitPreloads('--require "C:/Users/me/.config/freebed/node-loopback.cjs" --max-old-space-size=4096')
    expect(result.preloads).toEqual(['C:/Users/me/.config/freebed/node-loopback.cjs'])
    expect(result.nodeOptions).toBe('--max-old-space-size=4096')
  })

  it('handles an unquoted preload and repeated preloads in order', () => {
    const result = splitPreloads('--require C:/a/one.cjs -r C:/b/two.cjs --no-warnings')
    expect(result.preloads).toEqual(['C:/a/one.cjs', 'C:/b/two.cjs'])
    expect(result.nodeOptions).toBe('--no-warnings')
  })

  it('handles the --require=path form', () => {
    const result = splitPreloads('--require=C:/a/one.cjs --enable-source-maps')
    expect(result.preloads).toEqual(['C:/a/one.cjs'])
    expect(result.nodeOptions).toBe('--enable-source-maps')
  })

  it('returns no preloads and an empty string for empty input', () => {
    expect(splitPreloads('')).toEqual({ nodeOptions: '', preloads: [] })
    expect(splitPreloads(undefined)).toEqual({ nodeOptions: '', preloads: [] })
  })

  it('keeps a quoted path with spaces as one token', () => {
    const tokens = tokenizeNodeOptions('--require "C:/Program Files/helper/preload.cjs" --trace-warnings')
    expect(tokens).toEqual(['--require', 'C:/Program Files/helper/preload.cjs', '--trace-warnings'])
  })

  it('puts the guard and an inherited preload into one require file', () => {
    const shim = buildPreloadShim(['D:/repo/scripts/build-process-guard.cjs', 'C:/x/node-loopback.cjs'])
    try {
      const content = require('node:fs').readFileSync(shim, 'utf8')
      const required = content.split('\n').filter((line: string) => line.startsWith('require('))
      expect(required).toEqual([
        'require("D:/repo/scripts/build-process-guard.cjs")',
        'require("C:/x/node-loopback.cjs")',
      ])
      // A single file means exactly one --require reaches next.
      expect(shim.endsWith('.cjs')).toBe(true)
    } finally {
      require('node:fs').rmSync(shim, { force: true })
    }
  })

  it('never leaves the guard and an inherited preload in one token', () => {
    const { preloads, nodeOptions } = splitPreloads('--require "C:/x/node-loopback.cjs"')
    expect(nodeOptions).toBe('')
    expect(preloads).toHaveLength(1)
    // Each preload is a standalone module path: no joined "<guard> <preload>".
    for (const preload of preloads) expect(preload.trim()).toBe(preload)
  })
})
