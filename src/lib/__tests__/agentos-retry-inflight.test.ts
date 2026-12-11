import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { retryAgentOSRun } from '@/lib/agentos-runs'

const state = vi.hoisted(() => ({
  db: null as InstanceType<typeof Database> | null,
  routeCalls: 0,
}))

vi.mock('@/lib/db', () => ({
  getDatabase: () => state.db,
  db_helpers: { logActivity: () => {} },
}))

vi.mock('@/lib/gamut-host', () => ({ terminateGamutSession: () => Promise.resolve({ terminated: true, alreadyEnded: false }) }))

vi.mock('@/lib/project-command', () => ({ getProjectCommand: () => ({ state: 'active' }) }))

vi.mock('@/lib/project-task-routing', () => ({
  routeTaskWithinProject: () => {
    state.routeCalls += 1
    return { routed: true }
  },
}))

function seed(db: InstanceType<typeof Database>): void {
  db.exec(`
    CREATE TABLE tasks (
      id INTEGER PRIMARY KEY, title TEXT, status TEXT, project_id INTEGER,
      workspace_id INTEGER NOT NULL, error_message TEXT,
      dispatch_attempts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER
    );
    CREATE TABLE agentos_delegations (
      id TEXT PRIMARY KEY, task_id INTEGER NOT NULL, project_id INTEGER,
      workspace_id INTEGER NOT NULL, objective_id INTEGER, platoon_id TEXT,
      specialist_name TEXT, routing_agent_name TEXT, runtime_type TEXT,
      status TEXT NOT NULL DEFAULT 'claimed', native_session_id TEXT, native_run_id TEXT,
      attempt INTEGER NOT NULL DEFAULT 1, result_summary TEXT, error_message TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()), completed_at INTEGER
    );
    INSERT INTO tasks (id, title, status, project_id, workspace_id, error_message, updated_at)
      VALUES (5, 'Retry me', 'failed', NULL, 1, 'Insufficient balance (402)', 1000);
    INSERT INTO agentos_delegations (id, task_id, project_id, workspace_id, status, attempt, error_message, created_at, completed_at)
      VALUES ('d1', 5, NULL, 1, 'failed', 1, 'Insufficient balance (402)', 1000, 1100);
  `)
}

describe('retryAgentOSRun in-flight guard', () => {
  let db: InstanceType<typeof Database>

  beforeEach(() => {
    db = new Database(':memory:')
    state.db = db
    state.routeCalls = 0
    seed(db)
  })

  it('cannot start a second retry while the first one is still in flight', () => {
    const first = retryAgentOSRun({ workspaceId: 1, taskId: 5 })
    expect(first.ok).toBe(true)
    expect(first.scheduled).toBe(true)
    expect(state.routeCalls).toBe(1)

    // The retry put the task back into inbox; it is no longer terminal-failed.
    const second = retryAgentOSRun({ workspaceId: 1, taskId: 5 })
    expect(second.ok).toBe(false)
    expect(second.scheduled).toBeUndefined()
    expect(second.reason).toContain('not in a terminal failed state')
    expect(state.routeCalls).toBe(1)

    const attempts = db.prepare('SELECT COUNT(*) AS n FROM agentos_delegations WHERE task_id = 5').get() as { n: number }
    expect(attempts.n).toBe(1)
  })

  it('refuses a retry while a live attempt holds the task, even with a failed delegation row attached', () => {
    // The real duplicate-dispatch case: the task is running again, but the
    // failed row from the earlier attempt is still the newest ledger entry.
    db.prepare("UPDATE tasks SET status = 'in_progress' WHERE id = 5").run()

    const result = retryAgentOSRun({ workspaceId: 1, taskId: 5 })

    expect(result.ok).toBe(false)
    expect(result.reason).toContain('still in flight')
    expect(state.routeCalls).toBe(0)
    const attempts = db.prepare('SELECT COUNT(*) AS n FROM agentos_delegations WHERE task_id = 5').get() as { n: number }
    expect(attempts.n).toBe(1)
  })

  it('refuses retry for a workspace that does not own the task', () => {
    const result = retryAgentOSRun({ workspaceId: 2, taskId: 5 })
    expect(result.ok).toBe(false)
    expect(state.routeCalls).toBe(0)
  })
})
