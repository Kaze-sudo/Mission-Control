/**
 * Contract coverage for the `?task_id=` branch of GET /api/agentos/runs.
 *
 * The timeline read model has its own DB tests; this file checks only the
 * route's parameter handling: a single-task request returns the detail instead
 * of the feed, a malformed id is a 400 (never a silent fall-through to the
 * feed), and a task outside the caller's workspace is a 404 that leaks nothing.
 */
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/agentos/runs/route'

const { requireRoleMock, buildTaskRunHistoryMock, listAgentOSRunsMock } = vi.hoisted(() => ({
  requireRoleMock: vi.fn(),
  buildTaskRunHistoryMock: vi.fn(),
  listAgentOSRunsMock: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ requireRole: requireRoleMock }))
vi.mock('@/lib/rate-limit', () => ({
  mutationLimiter: () => null,
  readLimiter: () => null,
}))
vi.mock('@/lib/agentos-runs', () => ({
  listAgentOSRuns: listAgentOSRunsMock,
  cancelAgentOSRun: vi.fn(),
  retryAgentOSRun: vi.fn(),
}))
vi.mock('@/lib/agentos-run-timeline', () => ({ buildTaskRunHistory: buildTaskRunHistoryMock }))

const detail = {
  task: {
    id: 42,
    title: 'Build the thing',
    status: 'review',
    projectId: 1,
    projectName: 'Alpha',
    objectiveId: 7,
    objectiveTitle: 'Ship it',
    createdAt: 1000,
    updatedAt: 1500,
  },
  attempts: [{
    delegationId: 'd1',
    attempt: 1,
    status: 'failed',
    live: false,
    startedAt: 1100,
    completedAt: 1160,
    durationSeconds: 60,
    errorClass: 'insufficient_balance',
    errorMessage: 'Insufficient balance (402)',
    resultSummary: null,
    routingAgentName: 'Aegis',
    specialistName: 'Forge',
    ecosystem: 'gamut',
  }],
  timeline: [{ at: 1000, kind: 'task', title: 'Task created', detail: null, ref: 'task:42' }],
}

function get(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/agentos/runs${query}`)
}

beforeEach(() => {
  requireRoleMock.mockReturnValue({ user: { id: 1, workspace_id: 3 } })
  buildTaskRunHistoryMock.mockReturnValue(detail)
  listAgentOSRunsMock.mockReturnValue({ runs: [], summary: { total: 0, byState: {} } })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('GET /api/agentos/runs?task_id=', () => {
  it('returns the recorded detail for one task instead of the feed', async () => {
    const response = await GET(get('?task_id=42'))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ ok: true, detail })
    expect(buildTaskRunHistoryMock).toHaveBeenCalledWith({ workspaceId: 3, taskId: 42 })
    expect(listAgentOSRunsMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed task id instead of silently returning the feed', async () => {
    for (const query of ['?task_id=abc', '?task_id=0', '?task_id=-4', '?task_id=1.5']) {
      const response = await GET(get(query))
      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toEqual({ error: 'task_id must be a positive integer' })
    }
    expect(buildTaskRunHistoryMock).not.toHaveBeenCalled()
    expect(listAgentOSRunsMock).not.toHaveBeenCalled()
  })

  it('returns 404 when the task is outside the caller workspace', async () => {
    buildTaskRunHistoryMock.mockReturnValue({ task: null, attempts: [], timeline: [] })

    const response = await GET(get('?task_id=42'))

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ error: 'Task not found in this workspace' })
  })

  it('keeps the feed path unchanged when task_id is absent or empty', async () => {
    for (const query of ['', '?task_id=', '?state=FAILED&limit=5']) {
      const response = await GET(get(query))
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ ok: true, runs: [], summary: { total: 0, byState: {} } })
    }
    expect(listAgentOSRunsMock).toHaveBeenCalledTimes(3)
    expect(buildTaskRunHistoryMock).not.toHaveBeenCalled()
  })
})
