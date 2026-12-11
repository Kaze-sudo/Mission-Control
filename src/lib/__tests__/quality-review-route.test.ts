/**
 * Contract coverage for POST/GET /api/quality-review — the authoritative review
 * decision path behind the Review Queue.
 *
 * Complements `agentos-reviews.test.ts` (read-model listing, counts, ordering,
 * telemetry mapping) by asserting what a read-model test cannot: that a real
 * approve/reject decision is persisted with workspace scoping, that the
 * canonical task transition happens, that the task then leaves the review read
 * model, and that invalid/unauthorized requests persist nothing.
 *
 * Only the DB and boundary modules are mocked here: the route, the validation
 * schema, the read model and the task transitions all run for real.
 */
import Database from 'better-sqlite3'
import { NextRequest, NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, POST } from '@/app/api/quality-review/route'
import { listReviewableTasks } from '@/lib/agentos-reviews'

interface LoggedActivity {
  type: string
  entity: string
  entityId: number
  actor: string
  description: string
  workspaceId: number
}

const state = vi.hoisted(() => ({
  db: null as InstanceType<typeof Database> | null,
  activities: [] as LoggedActivity[],
}))

// Hoisted alongside the mock factories: the route is imported statically, so the
// factories run before module-level `const` initialisers would otherwise exist.
const { requireRoleMock, mutationLimiterMock, broadcastMock } = vi.hoisted(() => ({
  requireRoleMock: vi.fn(),
  mutationLimiterMock: vi.fn<(request: Request) => NextResponse | null>(() => null),
  broadcastMock: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  getDatabase: () => state.db,
  db_helpers: {
    logActivity: (
      type: string,
      entity: string,
      entityId: number,
      actor: string,
      description: string,
      data: unknown,
      workspaceId: number,
    ) => {
      // `data` is asserted on the persisted review rows; the activity payload is
      // recorded only to prove the decision was audited.
      void data
      state.activities.push({ type, entity, entityId, actor, description, workspaceId })
    },
  },
}))

vi.mock('@/lib/auth', () => ({ requireRole: requireRoleMock }))
vi.mock('@/lib/rate-limit', () => ({ mutationLimiter: mutationLimiterMock }))
vi.mock('@/lib/event-bus', () => ({ eventBus: { broadcast: broadcastMock } }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

const WORKSPACE = 1

function operatorFor(workspaceId: number = WORKSPACE) {
  return { user: { id: 7, username: 'operator', role: 'operator', workspace_id: workspaceId } }
}

function post(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/quality-review', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function get(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/quality-review${query}`, { method: 'GET' })
}

function seedSchema(db: InstanceType<typeof Database>): void {
  db.exec(`
    CREATE TABLE projects (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL,
      workspace_id INTEGER NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, description TEXT, status TEXT,
      priority TEXT, project_id INTEGER, assigned_to TEXT, error_message TEXT,
      dispatch_attempts INTEGER NOT NULL DEFAULT 0,
      metadata TEXT, created_at INTEGER, updated_at INTEGER, workspace_id INTEGER
    );
    CREATE TABLE agentos_objectives (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL,
      workspace_id INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'planned',
      plan_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE agentos_delegations (
      id TEXT PRIMARY KEY,
      task_id INTEGER NOT NULL,
      project_id INTEGER,
      workspace_id INTEGER NOT NULL,
      objective_id INTEGER,
      platoon_id TEXT,
      specialist_name TEXT,
      routing_agent_name TEXT,
      runtime_type TEXT,
      status TEXT NOT NULL DEFAULT 'claimed',
      native_session_id TEXT,
      native_run_id TEXT,
      attempt INTEGER NOT NULL DEFAULT 1,
      result_summary TEXT,
      error_message TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      completed_at INTEGER
    );
    CREATE TABLE quality_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      reviewer TEXT NOT NULL,
      status TEXT NOT NULL,
      notes TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      workspace_id INTEGER NOT NULL DEFAULT 1
    );
  `)
}

function insertTask(
  db: InstanceType<typeof Database>,
  task: {
    id: number
    title: string
    status: string
    workspaceId?: number
    projectId?: number | null
    errorMessage?: string | null
    updatedAt?: number
  },
): void {
  db.prepare(`
    INSERT INTO tasks (id, title, status, project_id, metadata, error_message, workspace_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)
  `).run(
    task.id,
    task.title,
    task.status,
    task.projectId ?? null,
    task.errorMessage ?? null,
    task.workspaceId ?? WORKSPACE,
    task.updatedAt ?? 1000,
    task.updatedAt ?? 1000,
  )
}

function insertReview(
  db: InstanceType<typeof Database>,
  review: { taskId: number; reviewer: string; status: string; notes?: string | null; workspaceId?: number; createdAt?: number },
): void {
  db.prepare(`
    INSERT INTO quality_reviews (task_id, reviewer, status, notes, workspace_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    review.taskId,
    review.reviewer,
    review.status,
    review.notes ?? null,
    review.workspaceId ?? WORKSPACE,
    review.createdAt ?? 3000,
  )
}

function taskRow(db: InstanceType<typeof Database>, id: number) {
  return db.prepare('SELECT status, error_message FROM tasks WHERE id = ?').get(id) as
    | { status: string; error_message: string | null }
    | undefined
}

function reviewRows(db: InstanceType<typeof Database>, taskId: number) {
  return db.prepare(`
    SELECT reviewer, status, notes, workspace_id
    FROM quality_reviews WHERE task_id = ? ORDER BY id ASC
  `).all(taskId) as Array<{ reviewer: string; status: string; notes: string | null; workspace_id: number }>
}

function reviewCount(db: InstanceType<typeof Database>): number {
  const row = db.prepare('SELECT COUNT(*) AS count FROM quality_reviews').get() as { count: number }
  return row.count
}

describe('POST /api/quality-review — approve decision', () => {
  beforeEach(() => {
    state.db = new Database(':memory:')
    seedSchema(state.db)
    state.activities = []
    vi.clearAllMocks()
    requireRoleMock.mockReturnValue(operatorFor())
    mutationLimiterMock.mockReturnValue(null)
  })

  afterEach(() => {
    state.db?.close()
    state.db = null
  })

  it('persists the approval, advances the task to done, and removes it from the review queue', async () => {
    const db = state.db!
    insertTask(db, { id: 10, title: 'Executor output', status: 'review', projectId: null })

    const response = await POST(post({ taskId: 10, reviewer: 'operator', status: 'approved', notes: 'Looks good' }))

    expect(response.status).toBe(200)
    const body = await response.json() as { success: boolean; id: number }
    expect(body.success).toBe(true)
    expect(typeof body.id).toBe('number')

    const rows = reviewRows(db, 10)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toEqual({
      reviewer: 'operator',
      status: 'approved',
      notes: 'Looks good',
      workspace_id: WORKSPACE,
    })

    expect(taskRow(db, 10)).toEqual({ status: 'done', error_message: null })
    expect(state.activities).toHaveLength(1)
    expect(state.activities[0]).toMatchObject({
      type: 'quality_review',
      entity: 'task',
      entityId: 10,
      actor: 'operator',
      workspaceId: WORKSPACE,
    })
    expect(broadcastMock).toHaveBeenCalledWith('task.status_changed', expect.objectContaining({
      workspace_id: WORKSPACE,
      id: 10,
      status: 'done',
      previous_status: 'review',
    }))

    // Canonical read model is the authority: a done task is no longer REVIEWING.
    const queue = listReviewableTasks(WORKSPACE)
    expect(queue.summary.total).toBe(0)
    expect(queue.items).toEqual([])
  })

  it('defaults the reviewer to aegis when the request omits it', async () => {
    const db = state.db!
    insertTask(db, { id: 11, title: 'Aegis-reviewed output', status: 'review' })

    const response = await POST(post({ taskId: 11, status: 'approved', notes: 'Passes checks' }))

    expect(response.status).toBe(200)
    expect(reviewRows(db, 11)[0].reviewer).toBe('aegis')
  })
})

describe('POST /api/quality-review — reject decision', () => {
  beforeEach(() => {
    state.db = new Database(':memory:')
    seedSchema(state.db)
    state.activities = []
    vi.clearAllMocks()
    requireRoleMock.mockReturnValue(operatorFor())
    mutationLimiterMock.mockReturnValue(null)
  })

  afterEach(() => {
    state.db?.close()
    state.db = null
  })

  it('persists the rejection and parks an unassigned task in inbox with the notes as failure context', async () => {
    const db = state.db!
    insertTask(db, { id: 12, title: 'Needs rework', status: 'review' })

    const response = await POST(post({
      taskId: 12,
      reviewer: 'operator',
      status: 'rejected',
      notes: 'Fix the failing case',
    }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      success: true,
      id: expect.any(Number),
      taskTitle: 'Needs rework',
      previousStatus: 'review',
      taskStatus: 'inbox',
      reworkQueued: false,
      needsAssignment: true,
    })

    const rows = reviewRows(db, 12)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: 'rejected', notes: 'Fix the failing case', workspace_id: WORKSPACE })

    // No executor is assigned, so the rejection needs a new assignment instead
    // of quietly re-queuing the same worker.
    expect(taskRow(db, 12)).toEqual({
      status: 'inbox',
      error_message: 'Quality review rejected by operator: Fix the failing case',
    })
    expect(broadcastMock).toHaveBeenCalledWith('task.status_changed', expect.objectContaining({
      id: 12,
      status: 'inbox',
      previous_status: 'review',
    }))

    // Rejected work returned to the executor must not stay in the review queue.
    expect(listReviewableTasks(WORKSPACE).summary.total).toBe(0)
  })
})

describe('POST /api/quality-review — invalid and missing records', () => {
  beforeEach(() => {
    state.db = new Database(':memory:')
    seedSchema(state.db)
    state.activities = []
    vi.clearAllMocks()
    requireRoleMock.mockReturnValue(operatorFor())
    mutationLimiterMock.mockReturnValue(null)
  })

  afterEach(() => {
    state.db?.close()
    state.db = null
  })

  it('returns 404 for an unknown review target and persists nothing', async () => {
    const db = state.db!

    const response = await POST(post({ taskId: 9999, reviewer: 'operator', status: 'approved', notes: 'Ghost' }))

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ error: 'Task not found' })
    expect(reviewCount(db)).toBe(0)
    expect(state.activities).toHaveLength(0)
    expect(broadcastMock).not.toHaveBeenCalled()
  })

  it('refuses a task owned by another workspace without leaking its existence', async () => {
    const db = state.db!
    insertTask(db, { id: 20, title: 'Other workspace output', status: 'review', workspaceId: 2 })

    const response = await POST(post({ taskId: 20, reviewer: 'operator', status: 'approved', notes: 'Nope' }))

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ error: 'Task not found' })
    expect(reviewCount(db)).toBe(0)
    // The foreign task is untouched.
    expect(taskRow(db, 20)?.status).toBe('review')
  })

  it.each([
    ['missing taskId', { reviewer: 'operator', status: 'approved', notes: 'No target' }],
    ['string taskId', { taskId: '10', reviewer: 'operator', status: 'approved', notes: 'Wrong type' }],
    ['unknown verdict', { taskId: 10, reviewer: 'operator', status: 'failed', notes: 'Not a verdict' }],
    ['empty notes', { taskId: 10, reviewer: 'operator', status: 'approved', notes: '' }],
  ])('rejects %s with a validation error and no side effects', async (_label, body) => {
    const db = state.db!
    insertTask(db, { id: 10, title: 'Still in review', status: 'review' })

    const response = await POST(post(body))

    expect(response.status).toBe(400)
    const payload = await response.json() as { error: string; details: string[] }
    expect(payload.error).toBe('Validation failed')
    expect(Array.isArray(payload.details)).toBe(true)
    expect(reviewCount(db)).toBe(0)
    expect(taskRow(db, 10)?.status).toBe('review')
    expect(state.activities).toHaveLength(0)
    expect(broadcastMock).not.toHaveBeenCalled()
  })

  it('refuses a second decision on a finalized task and keeps the first', async () => {
    const db = state.db!
    insertTask(db, { id: 13, title: 'Already approved', status: 'review' })

    const first = await POST(post({ taskId: 13, reviewer: 'operator', status: 'approved', notes: 'First pass' }))
    const second = await POST(post({ taskId: 13, reviewer: 'operator', status: 'approved', notes: 'Second pass' }))

    // Current contract: decisions persist only while the task is still in
    // review, so a stale second decision is refused and writes nothing.
    expect(first.status).toBe(200)
    expect(second.status).toBe(409)
    await expect(second.json()).resolves.toEqual({ error: 'Task is done; refresh the review queue before deciding' })
    expect(reviewRows(db, 13)).toHaveLength(1)
    expect(reviewRows(db, 13)[0]).toMatchObject({ status: 'approved', notes: 'First pass' })
    expect(taskRow(db, 13)?.status).toBe('done')
    expect(broadcastMock).toHaveBeenCalledTimes(1)
  })
})

describe('quality-review route contract', () => {
  beforeEach(() => {
    state.db = new Database(':memory:')
    seedSchema(state.db)
    state.activities = []
    vi.clearAllMocks()
    requireRoleMock.mockReturnValue(operatorFor())
    mutationLimiterMock.mockReturnValue(null)
  })

  afterEach(() => {
    state.db?.close()
    state.db = null
  })

  it('requires the operator role for decisions and the viewer role for reads', async () => {
    insertTask(state.db!, { id: 14, title: 'Role check', status: 'review' })

    await POST(post({ taskId: 14, reviewer: 'operator', status: 'approved', notes: 'ok' }))
    expect(requireRoleMock).toHaveBeenCalledWith(expect.any(NextRequest), 'operator')

    requireRoleMock.mockClear()
    await GET(get('?taskId=14'))
    expect(requireRoleMock).toHaveBeenCalledWith(expect.any(NextRequest), 'viewer')
  })

  it('fails closed on authentication before the rate limiter or any write', async () => {
    const db = state.db!
    insertTask(db, { id: 15, title: 'Unauthenticated', status: 'review' })
    requireRoleMock.mockReturnValue({ error: 'Authentication required', status: 401 })

    const response = await POST(post({ taskId: 15, reviewer: 'operator', status: 'approved', notes: 'nope' }))

    expect(response.status).toBe(401)
    expect(mutationLimiterMock).not.toHaveBeenCalled()
    expect(reviewCount(db)).toBe(0)
    expect(broadcastMock).not.toHaveBeenCalled()
  })

  it('applies the mutation rate limit before persisting anything', async () => {
    const db = state.db!
    insertTask(db, { id: 16, title: 'Rate limited', status: 'review' })
    mutationLimiterMock.mockReturnValueOnce(
      NextResponse.json({ error: 'Too many requests' }, { status: 429 }),
    )

    const response = await POST(post({ taskId: 16, reviewer: 'operator', status: 'approved', notes: 'nope' }))

    expect(response.status).toBe(429)
    expect(reviewCount(db)).toBe(0)
    expect(broadcastMock).not.toHaveBeenCalled()
  })

  it('returns only the caller workspace reviews for a single task', async () => {
    const db = state.db!
    insertTask(db, { id: 17, title: 'Scoped', status: 'review', workspaceId: WORKSPACE })
    insertReview(db, { taskId: 17, reviewer: 'mine', status: 'approved', notes: 'workspace 1', workspaceId: WORKSPACE })
    insertReview(db, { taskId: 17, reviewer: 'theirs', status: 'rejected', notes: 'workspace 2', workspaceId: 2 })

    const response = await GET(get('?taskId=17'))

    expect(response.status).toBe(200)
    const body = await response.json() as { reviews: Array<{ reviewer: string; notes: string; workspace_id: number }> }
    expect(body.reviews).toHaveLength(1)
    expect(body.reviews[0]).toMatchObject({ reviewer: 'mine', workspace_id: WORKSPACE })
  })

  it('returns a latest-per-task map for a batch lookup, null where no review exists', async () => {
    const db = state.db!
    insertTask(db, { id: 18, title: 'Reviewed', status: 'review' })
    insertTask(db, { id: 19, title: 'Unreviewed', status: 'review' })
    insertReview(db, { taskId: 18, reviewer: 'aegis', status: 'approved', notes: 'older', createdAt: 3000 })
    insertReview(db, { taskId: 18, reviewer: 'aegis', status: 'rejected', notes: 'newer', createdAt: 4000 })

    const response = await GET(get('?taskIds=18,19'))

    expect(response.status).toBe(200)
    const body = await response.json() as {
      latest: Record<number, { status?: string; reviewer?: string; created_at?: number } | null>
    }
    expect(body.latest[18]).toMatchObject({ status: 'rejected', reviewer: 'aegis', created_at: 4000 })
    expect(body.latest[19]).toBeNull()
  })

  it('rejects read requests without a usable task identifier', async () => {
    const missing = await GET(get(''))
    expect(missing.status).toBe(400)
    await expect(missing.json()).resolves.toEqual({ error: 'taskId is required' })

    const nonNumeric = await GET(get('?taskIds=abc,def'))
    expect(nonNumeric.status).toBe(400)
    await expect(nonNumeric.json()).resolves.toEqual({ error: 'taskIds must include at least one numeric id' })
  })
})
