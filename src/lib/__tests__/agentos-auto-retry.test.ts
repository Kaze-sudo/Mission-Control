import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import {
  AUTO_RETRY_MAX_DELAY_SECONDS,
  DISPATCH_RETRY_DUE_SQL,
  autoRetryDelaySeconds,
  isDispatchRetryDue,
} from '@/lib/agentos-auto-retry'

describe('auto-retry backoff', () => {
  it('waits 30 s after the first failure and doubles up to the cap', () => {
    expect(autoRetryDelaySeconds(0)).toBe(0)
    expect(autoRetryDelaySeconds(1)).toBe(30)
    expect(autoRetryDelaySeconds(2)).toBe(60)
    expect(autoRetryDelaySeconds(3)).toBe(120)
    expect(autoRetryDelaySeconds(4)).toBe(240)
    expect(autoRetryDelaySeconds(5)).toBe(480)
    expect(autoRetryDelaySeconds(6)).toBe(AUTO_RETRY_MAX_DELAY_SECONDS)
    expect(autoRetryDelaySeconds(500)).toBe(AUTO_RETRY_MAX_DELAY_SECONDS)
    expect(autoRetryDelaySeconds(-1)).toBe(0)
    expect(autoRetryDelaySeconds(Number.NaN)).toBe(0)
  })

  it('holds a retry until its delay has passed, then allows it', () => {
    expect(isDispatchRetryDue({ attempts: 0, lastAttemptAt: 1000, now: 1000 })).toBe(true)
    expect(isDispatchRetryDue({ attempts: null, lastAttemptAt: 1000, now: 1000 })).toBe(true)
    expect(isDispatchRetryDue({ attempts: 1, lastAttemptAt: 1000, now: 1029 })).toBe(false)
    expect(isDispatchRetryDue({ attempts: 1, lastAttemptAt: 1000, now: 1030 })).toBe(true)
    expect(isDispatchRetryDue({ attempts: 3, lastAttemptAt: 1000, now: 1119 })).toBe(false)
    expect(isDispatchRetryDue({ attempts: 3, lastAttemptAt: 1000, now: 1120 })).toBe(true)
    // A task with no recorded attempt time is never held back by this rule.
    expect(isDispatchRetryDue({ attempts: 2, lastAttemptAt: null, now: 1000 })).toBe(true)
  })

  it('applies the same rule in the scheduler SQL and in code', () => {
    const db = new Database(':memory:')
    db.exec(`CREATE TABLE tasks (id INTEGER PRIMARY KEY, dispatch_attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER)`)
    const insert = db.prepare('INSERT INTO tasks (id, dispatch_attempts, updated_at) VALUES (?, ?, ?)')
    const cases: Array<{ attempts: number; lastAttemptAt: number | null; now: number }> = []
    let id = 1
    for (const attempts of [0, 1, 2, 3, 5, 6, 9]) {
      for (const lastAttemptAt of [null, 1000]) {
        for (const now of [1000, 1029, 1030, 1060, 1180, 1900, 2500]) {
          cases.push({ attempts, lastAttemptAt, now })
          insert.run(id, attempts, lastAttemptAt)
          id += 1
        }
      }
    }

    const due = db.prepare(`SELECT ${DISPATCH_RETRY_DUE_SQL} AS due FROM tasks t WHERE t.id = ?`)
    cases.forEach((input, index) => {
      // Bind order follows the statement text: the delay clause comes first.
      const row = due.get(input.now, index + 1) as { due: number }
      expect(Boolean(row.due), `SQL and code disagree for ${JSON.stringify(input)}`)
        .toBe(isDispatchRetryDue(input))
    })
    db.close()
  })
})
