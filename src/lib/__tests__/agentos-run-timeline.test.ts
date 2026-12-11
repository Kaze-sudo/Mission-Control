import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildTaskRunHistory, groupDelegationAttempts } from '@/lib/agentos-run-timeline'

const state = vi.hoisted(() => ({
  db: null as InstanceType<typeof Database> | null,
}))

vi.mock('@/lib/db', () => ({
  getDatabase: () => state.db,
  db_helpers: { logActivity: () => {} },
}))

vi.mock('@/lib/gamut-host', () => ({ terminateGamutSession: () => Promise.resolve({ terminated: true, alreadyEnded: false }) }))
vi.mock('@/lib/project-command', () => ({ getProjectCommand: () => ({ state: 'active' }) }))
vi.mock('@/lib/project-task-routing', () => ({ routeTaskWithinProject: () => ({ routed: true }) }))

function seedSchema(db: InstanceType<typeof Database>): void {
  db.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT, workspace_id INTEGER NOT NULL);
    CREATE TABLE agentos_objectives (
      id INTEGER PRIMARY KEY, title TEXT, status TEXT DEFAULT 'active', workspace_id INTEGER NOT NULL
    );
    CREATE TABLE tasks (
      id INTEGER PRIMARY KEY, title TEXT, status TEXT, metadata TEXT,
      project_id INTEGER, workspace_id INTEGER NOT NULL,
      created_at INTEGER, updated_at INTEGER
    );
    CREATE TABLE agentos_delegations (
      id TEXT PRIMARY KEY, task_id INTEGER NOT NULL, project_id INTEGER, workspace_id INTEGER NOT NULL,
      objective_id INTEGER, platoon_id TEXT, specialist_name TEXT, routing_agent_name TEXT,
      runtime_type TEXT, status TEXT NOT NULL DEFAULT 'claimed',
      native_session_id TEXT, native_run_id TEXT, attempt INTEGER NOT NULL DEFAULT 1,
      result_summary TEXT, error_message TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()), completed_at INTEGER
    );
    CREATE TABLE quality_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, reviewer TEXT NOT NULL,
      status TEXT NOT NULL, notes TEXT, created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      workspace_id INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL, actor TEXT NOT NULL, description TEXT NOT NULL,
      data TEXT, created_at INTEGER NOT NULL DEFAULT (unixepoch()), workspace_id INTEGER NOT NULL DEFAULT 1
    );
  `)
}

function seedBase(db: InstanceType<typeof Database>): void {
  db.prepare('INSERT INTO projects (id, name, workspace_id) VALUES (1, ?, 1)').run('Alpha')
  db.prepare('INSERT INTO agentos_objectives (id, title, workspace_id) VALUES (7, ?, 1)').run('Ship it')
  db.prepare(`
    INSERT INTO tasks (id, title, status, metadata, project_id, workspace_id, created_at, updated_at)
    VALUES (42, 'Build the thing', 'review', ?, 1, 1, 1000, 1500)
  `).run(JSON.stringify({ agentos: { objectiveId: 7 } }))
}

function insertDelegation(db: InstanceType<typeof Database>, row: {
  id: string
  status: string
  attempt: number
  createdAt: number
  completedAt?: number | null
  error?: string | null
  result?: string | null
  specialist?: string | null
}): void {
  db.prepare(`
    INSERT INTO agentos_delegations
      (id, task_id, project_id, workspace_id, objective_id, platoon_id, specialist_name,
       routing_agent_name, status, attempt, result_summary, error_message,
       created_at, updated_at, completed_at)
    VALUES (?, 42, 1, 1, 7, 'gamut', ?, 'Aegis', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.id,
    row.specialist ?? 'Forge',
    row.status,
    row.attempt,
    row.result ?? null,
    row.error ?? null,
    row.createdAt,
    row.completedAt ?? row.createdAt,
    row.completedAt ?? null,
  )
}

describe('buildTaskRunHistory', () => {
  let db: InstanceType<typeof Database>

  beforeEach(() => {
    db = new Database(':memory:')
    state.db = db
    seedSchema(db)
    seedBase(db)
  })

  it('returns null task history for a task outside the workspace', () => {
    const history = buildTaskRunHistory({ workspaceId: 2, taskId: 42 })
    expect(history.task).toBeNull()
    expect(history.attempts).toEqual([])
    expect(history.timeline).toEqual([])
  })

  it('groups every delegation into ordered attempts with real durations and errors', () => {
    insertDelegation(db, { id: 'd1', status: 'failed', attempt: 1, createdAt: 1100, completedAt: 1160, error: 'Insufficient balance (402)' })
    insertDelegation(db, { id: 'd2', status: 'failed', attempt: 2, createdAt: 1200, completedAt: 1290, error: 'Connection timed out' })
    insertDelegation(db, { id: 'd3', status: 'accepted', attempt: 3, createdAt: 1300, specialist: 'Nova' })

    const history = buildTaskRunHistory({ workspaceId: 1, taskId: 42 })

    expect(history.attempts.map(a => a.attempt)).toEqual([1, 2, 3])
    expect(history.attempts.map(a => a.status)).toEqual(['failed', 'failed', 'accepted'])
    expect(history.attempts.map(a => a.durationSeconds)).toEqual([60, 90, null])
    expect(history.attempts[0].errorClass).toBe('insufficient_balance')
    expect(history.attempts[1].errorClass).toBe('timeout')
    expect(history.attempts[2].specialistName).toBe('Nova')
    // Only the newest attempt is live.
    expect(history.attempts.map(a => a.live)).toEqual([false, false, true])
  })

  it('merges duplicate ledger rows for one attempt number', () => {
    insertDelegation(db, { id: 'd1a', status: 'retrying', attempt: 1, createdAt: 1100 })
    insertDelegation(db, { id: 'd1b', status: 'failed', attempt: 1, createdAt: 1100, completedAt: 1190, error: 'dispatch failed' })

    const attempts = groupDelegationAttempts([
      { id: 'd1a', task_id: 42, project_id: 1, objective_id: 7, platoon_id: 'gamut', specialist_name: 'Forge', routing_agent_name: 'Aegis', runtime_type: null, status: 'retrying', attempt: 1, result_summary: null, error_message: null, created_at: 1100, updated_at: 1100, completed_at: null },
      { id: 'd1b', task_id: 42, project_id: 1, objective_id: 7, platoon_id: 'gamut', specialist_name: 'Forge', routing_agent_name: 'Aegis', runtime_type: null, status: 'failed', attempt: 1, result_summary: null, error_message: 'dispatch failed', created_at: 1100, updated_at: 1190, completed_at: 1190 },
    ])

    expect(attempts).toHaveLength(1)
    expect(attempts[0].status).toBe('failed')
    expect(attempts[0].delegationId).toBe('d1b')
    expect(attempts[0].errorClass).toBe('dispatch_rejected')
    expect(attempts[0].durationSeconds).toBe(90)
    expect(attempts[0].live).toBe(false)
  })

  it('orders the timeline chronologically across recorded transitions only', () => {
    insertDelegation(db, { id: 'd1', status: 'failed', attempt: 1, createdAt: 1100, completedAt: 1160, error: 'Insufficient balance (402)' })
    insertDelegation(db, { id: 'd2', status: 'completed', attempt: 2, createdAt: 1200, completedAt: 1300, result: 'Delivered' })
    db.prepare("INSERT INTO quality_reviews (task_id, reviewer, status, notes, created_at) VALUES (42, 'Aegis', 'approved', 'Looks good', 1400)").run()
    db.prepare("INSERT INTO activities (type, entity_type, entity_id, actor, description, created_at, workspace_id) VALUES ('agentos_retry_scheduled', 'task', 42, 'operator', 'Retry scheduled for task 42', 1199, 1)").run()

    const { timeline } = buildTaskRunHistory({ workspaceId: 1, taskId: 42 })
    const times = timeline.map(entry => entry.at)
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(timeline.map(entry => entry.kind)).toEqual([
      'task', 'delegation', 'delegation', 'activity', 'delegation', 'delegation', 'review',
    ])
    expect(timeline.map(entry => entry.title)).toEqual([
      'Task created',
      'Attempt 1 claimed by Forge',
      'Attempt 1 failed',
      'Retry scheduled',
      'Attempt 2 claimed by Forge',
      'Attempt 2 completed',
      'Review approved by Aegis',
    ])
    // Every entry points at a recorded row.
    expect(timeline.every(entry => /^(task|delegation|review|activity):/.test(entry.ref))).toBe(true)
  })

  it('never reads a review row from another workspace', () => {
    db.prepare("INSERT INTO quality_reviews (task_id, reviewer, status, notes, created_at, workspace_id) VALUES (42, 'Other', 'approved', 'elsewhere', 1300, 2)").run()
    db.prepare("INSERT INTO quality_reviews (task_id, reviewer, status, notes, created_at, workspace_id) VALUES (42, 'Aegis', 'approved', 'here', 1400, 1)").run()

    const { timeline } = buildTaskRunHistory({ workspaceId: 1, taskId: 42 })

    expect(timeline.map(entry => entry.title)).toEqual([
      'Task created',
      'Review approved by Aegis',
    ])
  })

  it('emits no timeline steps when nothing was recorded beyond the task row', () => {
    const { timeline, attempts } = buildTaskRunHistory({ workspaceId: 1, taskId: 42 })
    expect(attempts).toEqual([])
    expect(timeline).toHaveLength(1)
    expect(timeline[0].ref).toBe('task:42')
  })
})
