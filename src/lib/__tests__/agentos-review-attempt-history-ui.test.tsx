import { useEffect } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentOSReviewsPanel } from '@/components/panels/agentos-reviews-panel'

const api = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-client', () => ({ apiFetch: api, ApiError: class extends Error {} }))
vi.mock('@/store', () => ({ useMissionControl: () => ({ currentUser: { username: 'operator' } }) }))
vi.mock('@/lib/use-smart-poll', () => ({ useSmartPoll: (load: () => void) => useEffect(() => { load() }, [load]) }))
// Record every pulse subscriber so a test can fire a run event by hand.
const pulses = vi.hoisted(() => ({ callbacks: [] as Array<() => void> }))
vi.mock('@/lib/use-run-events', () => ({
  useRunEventPulse: (callback: () => void) => { pulses.callbacks.push(callback) },
}))
afterEach(cleanup)

const attempt = (n: number, overrides: Record<string, unknown> = {}) => ({
  delegationId: `d${n}`,
  attempt: n,
  status: n === 1 ? 'failed' : 'accepted',
  live: n === 2,
  startedAt: 1100 + n * 10,
  completedAt: n === 1 ? 1160 : null,
  durationSeconds: n === 1 ? 60 : null,
  errorClass: n === 1 ? 'insufficient_balance' : null,
  errorMessage: n === 1 ? 'Insufficient balance (402)' : null,
  resultSummary: null,
  routingAgentName: 'Aegis',
  specialistName: 'Forge',
  ecosystem: 'gamut',
  ...overrides,
})

function renderPanel(detail: unknown) {
  api.mockImplementation(async (url: string) => {
    if (url.includes('task_id=')) return { detail }
    return {
      items: [{
        taskId: 1,
        taskTitle: 'Review example',
        taskStatus: 'review',
        projectId: null,
        projectName: null,
        objectiveId: null,
        objectiveTitle: null,
        review: null,
        delegation: null,
        createdAt: null,
        updatedAt: null,
      }],
      summary: { total: 1, awaitingHumanReview: 1, aegisReviewing: 0 },
    }
  })
  render(<AgentOSReviewsPanel />)
}

it('loads the grouped attempt history for the review queue item, newest first', async () => {
  renderPanel({
    task: { id: 1, title: 'Review example', status: 'review' },
    attempts: [attempt(1), attempt(2)],
    timeline: [],
  })

  fireEvent.click(await screen.findByRole('button', { name: 'Attempt history' }))

  const first = await screen.findByText('attempt 1')
  expect(screen.getByText('attempt 2')).toBeInTheDocument()
  // Newest attempt leads the list; the older one stays as recorded history.
  expect(first.compareDocumentPosition(screen.getByText('attempt 2')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  expect(api).toHaveBeenCalledWith('/api/agentos/runs?task_id=1')
  expect(screen.getByText(/Insufficient balance \(402\)/)).toBeInTheDocument()
  // Only the newest attempt is marked live.
  expect(screen.getAllByText('live')).toHaveLength(1)
})

it('says so honestly when the task has no recorded attempt', async () => {
  renderPanel({ task: { id: 1, title: 'Review example', status: 'review' }, attempts: [], timeline: [] })

  fireEvent.click(await screen.findByRole('button', { name: 'Attempt history' }))

  expect(await screen.findByText('No attempt recorded for this task yet.')).toBeInTheDocument()
})

it('shows the load failure instead of an empty history', async () => {
  api.mockImplementation(async (url: string) => {
    if (url.includes('task_id=')) throw new Error('Failed to load execution history')
    return {
      items: [{
        taskId: 1, taskTitle: 'Review example', taskStatus: 'review', projectId: null,
        projectName: null, objectiveId: null, objectiveTitle: null, review: null,
        delegation: null, createdAt: null, updatedAt: null,
      }],
    }
  })
  render(<AgentOSReviewsPanel />)

  fireEvent.click(await screen.findByRole('button', { name: 'Attempt history' }))

  expect(await screen.findByText('Failed to load execution history')).toBeInTheDocument()
  expect(screen.queryByText('No attempt recorded for this task yet.')).not.toBeInTheDocument()
})

it('refreshes an open attempt history when a run event arrives', async () => {
  renderPanel({
    task: { id: 1, title: 'Review example', status: 'review' },
    attempts: [attempt(1)],
    timeline: [],
  })

  fireEvent.click(await screen.findByRole('button', { name: 'Attempt history' }))
  expect(await screen.findByText('attempt 1')).toBeInTheDocument()

  const callsBefore = api.mock.calls.filter(([url]) => String(url).includes('task_id=')).length
  // The card subscribes to the shared run pulse; fire it as the SSE hook would.
  for (const callback of pulses.callbacks) callback()

  await waitFor(() => {
    const callsAfter = api.mock.calls.filter(([url]) => String(url).includes('task_id=')).length
    expect(callsAfter).toBeGreaterThan(callsBefore)
  })
  // A refresh never replaces the shown history with a spinner or an error.
  expect(screen.getByText('attempt 1')).toBeInTheDocument()
})
