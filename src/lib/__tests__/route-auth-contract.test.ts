import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Route auth contract.
 *
 * `pnpm api:parity` proves that every route operation is documented. It cannot
 * prove that a route asks who is calling. A new endpoint that forgets its guard
 * still passes parity, typecheck and its own happy-path test, because those
 * tests authenticate on purpose.
 *
 * This test walks every `src/app/api/**\/route.ts` and requires a known guard,
 * unless the route is listed below as public with a reason. A stale entry fails
 * too, so the list cannot quietly grow.
 */

const API_ROOT = path.join(process.cwd(), 'src', 'app', 'api')

/** Routes that may answer without a session, each with the reason why. */
const PUBLIC_ROUTES: Record<string, string> = {
  'auth/login': 'The caller has no session yet. Rate limited, and it verifies the password itself.',
  'auth/logout': 'Clears the caller\'s own cookie; needs no session to do so.',
  'auth/google': 'Exchanges a Google ID token for a session, so the caller has none yet.',
  'setup': 'First-run admin creation, only while no admin exists.',
  'health': 'Liveness probe for a container or load balancer; returns no workspace data.',
  'docs': 'Serves the committed openapi.json file that ships in the repo.',
  'index': 'Static list of endpoint names and auth levels, compiled into the route.',
  'openclaw/version': 'Version string of the local CLI, cached; no workspace data.',
  'releases/check': 'Upstream release check, cached for an hour; no workspace data.',
}

/** Guards the codebase uses to establish identity on a route. */
const GUARD_PATTERNS = [/requireRole\(/, /getUserFromRequest\(/]

/**
 * Routes that only forward to a guarded handler in `src/lib`. The guard lives
 * in the target file, so the contract is checked there instead.
 */
const DELEGATING_ROUTES: Record<string, string> = {
  'sessions/transcript': 'src/lib/session-transcript-route.ts',
}

function collectRouteFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) found.push(...collectRouteFiles(full))
    else if (entry.isFile() && entry.name === 'route.ts') found.push(full)
  }
  return found
}

function routeKey(file: string): string {
  return path.relative(API_ROOT, path.dirname(file)).split(path.sep).join('/')
}

function guards(content: string): boolean {
  return GUARD_PATTERNS.some(pattern => pattern.test(content))
}

const routeFiles = collectRouteFiles(API_ROOT)

describe('route auth contract', () => {
  it('finds the API routes (guards against a wrong working directory)', () => {
    expect(routeFiles.length).toBeGreaterThan(50)
  })

  it('exposes at least one HTTP method per route file', () => {
    const method = /export (async )?function (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b|export const (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/
    const missing = routeFiles.filter(file => !method.test(fs.readFileSync(file, 'utf8')))
    expect(missing.map(file => routeKey(file))).toEqual([])
  })

  it('requires a guard on every route that is not explicitly public', () => {
    const unguarded: string[] = []
    for (const file of routeFiles) {
      const key = routeKey(file)
      if (key in PUBLIC_ROUTES) continue
      const content = fs.readFileSync(file, 'utf8')
      if (guards(content)) continue
      const delegate = DELEGATING_ROUTES[key]
      if (delegate && guards(fs.readFileSync(path.join(process.cwd(), delegate), 'utf8'))) continue
      unguarded.push(key)
    }
    // Add a guard, or list the route as public with a reason. Never both.
    expect(unguarded).toEqual([])
  })

  it('keeps the public list honest: every entry exists and states a reason', () => {
    const keys = new Set(routeFiles.map(file => routeKey(file)))
    for (const [key, reason] of Object.entries(PUBLIC_ROUTES)) {
      expect(keys.has(key), `public route /api/${key} no longer exists`).toBe(true)
      expect(reason.length, `public route /api/${key} needs a reason`).toBeGreaterThan(10)
    }
    for (const key of Object.keys(DELEGATING_ROUTES)) {
      expect(keys.has(key), `delegating route /api/${key} no longer exists`).toBe(true)
    }
  })

})
