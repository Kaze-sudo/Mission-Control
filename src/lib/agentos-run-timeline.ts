/**
 * Recorded execution history for one AgentOS task.
 *
 * Two operator questions need real answers, not a field grid:
 *
 *   - "What happened to this run, in order?"  → `buildRunTimeline`
 *   - "How many times did it run, and why did each attempt end?"
 *     → `listTaskAttempts`
 *
 * Both read only rows that Mission Control actually wrote: the task record,
 * delegation ledger rows, quality-review records and activity entries. No
 * step is synthesized, inferred from the clock, or copied from the UI. If a
 * transition was never recorded it does not appear in the timeline.
 *
 * Attempts are grouped by the recorded `attempt` number on the delegation
 * ledger so a retry chain reads as one ordered history instead of loose
 * feed rows.
 */
import { getDatabase } from './db'
import { classifyRunError } from './agentos-runs'
import { aggregateAttemptCost, type AttemptCost, type AttemptCostRow } from './attempt-cost'

export type RunTimelineKind = 'task' | 'delegation' | 'review' | 'activity'

export interface RunTimelineEntry {
  /** Unix seconds of the recorded row. */
  at: number
  kind: RunTimelineKind
  title: string
  detail: string | null
  /** Identity of the recorded source row (never a synthesized marker). */
  ref: string
}

export interface RunAttempt {
  delegationId: string
  attempt: number
  status: string
  /** True for the newest attempt while it is still active. */
  live: boolean
  startedAt: number | null
  completedAt: number | null
  durationSeconds: number | null
  errorClass: string | null
  errorMessage: string | null
  resultSummary: string | null
  routingAgentName: string | null
  specialistName: string | null
  ecosystem: string | null
  /** Recorded spend for this attempt, or null when no usage was recorded. */
  cost: AttemptCost | null
}

export interface TaskRunHistory {
  task: {
    id: number
    title: string
    status: string
    projectId: number | null
    projectName: string | null
    objectiveId: number | null
    objectiveTitle: string | null
    createdAt: number | null
    updatedAt: number | null
  } | null
  attempts: RunAttempt[]
  timeline: RunTimelineEntry[]
}

const LIVE_DELEGATION_STATUSES = new Set(['claimed', 'accepted', 'pending', 'retrying'])
const TERMINAL_DELEGATION_STATUSES = new Set(['completed', 'failed', 'cancelled'])

interface DelegationRow {
  id: string
  task_id: number
  project_id: number | null
  objective_id: number | null
  platoon_id: string | null
  specialist_name: string | null
  routing_agent_name: string | null
  runtime_type: string | null
  native_session_id: string | null
  status: string
  attempt: number | null
  result_summary: string | null
  error_message: string | null
  created_at: number | null
  updated_at: number | null
  completed_at: number | null
}

function durationSeconds(startedAt: number | null, completedAt: number | null): number | null {
  if (startedAt === null || completedAt === null || completedAt < startedAt) return null
  return completedAt - startedAt
}

function attemptNumber(row: DelegationRow, fallback: number): number {
  return typeof row.attempt === 'number' && row.attempt > 0 ? row.attempt : fallback
}

/** Group delegation rows into ordered per-attempt history. */
export function groupDelegationAttempts(
  rows: DelegationRow[],
  costByDelegation: Map<string, AttemptCost> = new Map(),
): RunAttempt[] {
  const groups = new Map<number, DelegationRow[]>()
  rows.forEach((row, index) => {
    const attempt = attemptNumber(row, index + 1)
    const bucket = groups.get(attempt)
    if (bucket) bucket.push(row)
    else groups.set(attempt, [row])
  })

  const ordered = [...groups.entries()].sort((a, b) => a[0] - b[0])
  const newestAttempt = ordered.length > 0 ? ordered[ordered.length - 1][0] : null

  return ordered.map(([attempt, bucket]) => {
    const representative = bucket[bucket.length - 1]
    const startedAt = bucket.reduce<number | null>((min, row) => {
      if (row.created_at === null) return min
      return min === null ? row.created_at : Math.min(min, row.created_at)
    }, null)
    const completedAt = bucket.reduce<number | null>((max, row) => {
      if (row.completed_at === null) return max
      return max === null ? row.completed_at : Math.max(max, row.completed_at)
    }, null)
    return {
      delegationId: representative.id,
      attempt,
      status: representative.status,
      live: attempt === newestAttempt && LIVE_DELEGATION_STATUSES.has(representative.status),
      startedAt,
      completedAt,
      durationSeconds: durationSeconds(startedAt, completedAt),
      errorClass: classifyRunError(representative.error_message),
      errorMessage: representative.error_message ?? null,
      resultSummary: representative.result_summary ?? null,
      routingAgentName: representative.routing_agent_name ?? null,
      specialistName: representative.specialist_name ?? null,
      ecosystem: representative.platoon_id ?? representative.runtime_type ?? null,
      // A merged bucket has several rows; take the newest recorded cost.
      cost: bucket.reduceRight<AttemptCost | null>(
        (found, row) => found ?? costByDelegation.get(row.id) ?? null,
        null,
      ),
    }
  })
}

function timelineTitleForActivity(type: string, description: string): string {
  switch (type) {
    case 'agentos_retry_scheduled': return 'Retry scheduled'
    case 'agentos_retry_held': return 'Retry held'
    case 'agentos_cancelled': return 'Run cancelled'
    case 'task_status_change': return 'Task status changed'
    default: return description || type
  }
}

/**
 * Build the chronological history for one task in a workspace.
 *
 * Returns `task: null` when the task does not belong to this workspace, so a
 * cross-workspace id can never leak history through this read model.
 */
export function buildTaskRunHistory(input: {
  workspaceId: number
  taskId: number
}): TaskRunHistory {
  const db = getDatabase()

  const taskRow = db.prepare(`
    SELECT t.id, t.title, t.status, t.created_at, t.updated_at,
           t.project_id, p.name AS project_name,
           json_extract(t.metadata, '$.agentos.objectiveId') AS objective_id,
           o.title AS objective_title
    FROM tasks t
    LEFT JOIN projects p ON p.id = t.project_id AND p.workspace_id = t.workspace_id
    LEFT JOIN agentos_objectives o
      ON o.id = json_extract(t.metadata, '$.agentos.objectiveId') AND o.workspace_id = t.workspace_id
    WHERE t.id = ? AND t.workspace_id = ?
  `).get(input.taskId, input.workspaceId) as
    | {
        id: number
        title: string
        status: string
        created_at: number | null
        updated_at: number | null
        project_id: number | null
        project_name: string | null
        objective_id: number | null
        objective_title: string | null
      }
    | undefined

  if (!taskRow) return { task: null, attempts: [], timeline: [] }

  const delegations = db.prepare(`
    SELECT id, task_id, project_id, objective_id, platoon_id, specialist_name,
           routing_agent_name, runtime_type, native_session_id, status, attempt,
           result_summary, error_message, created_at, updated_at, completed_at
    FROM agentos_delegations
    WHERE task_id = ? AND workspace_id = ?
    ORDER BY attempt ASC, created_at ASC, rowid ASC
  `).all(input.taskId, input.workspaceId) as DelegationRow[]

  const reviews = db.prepare(`
    SELECT id, reviewer, status, notes, created_at
    FROM quality_reviews
    WHERE task_id = ? AND workspace_id = ?
    ORDER BY created_at ASC, id ASC
  `).all(input.taskId, input.workspaceId) as Array<{
    id: number
    reviewer: string
    status: string
    notes: string | null
    created_at: number | null
  }>

  const activities = db.prepare(`
    SELECT id, type, actor, description, created_at
    FROM activities
    WHERE entity_type = 'task' AND entity_id = ? AND workspace_id = ?
    ORDER BY created_at ASC, id ASC
  `).all(input.taskId, input.workspaceId) as Array<{
    id: number
    type: string
    actor: string
    description: string
    created_at: number | null
  }>

  // Recorded spend per attempt. Ledger rows are attempt-bound; token rows are
  // session-bound, so they count under the delegation that recorded the session.
  const ledgerCostRows = db.prepare(`
    SELECT delegation_id, amount, currency, input_tokens, output_tokens
    FROM agentos_execution_costs
    WHERE task_id = ? AND workspace_id = ? AND kind = 'actual'
  `).all(input.taskId, input.workspaceId) as Array<AttemptCostRow & { delegation_id: string | null }>

  const ledgerRowsByDelegation = new Map<string, AttemptCostRow[]>()
  for (const row of ledgerCostRows) {
    if (!row.delegation_id) continue
    const bucket = ledgerRowsByDelegation.get(row.delegation_id)
    if (bucket) bucket.push(row)
    else ledgerRowsByDelegation.set(row.delegation_id, [row])
  }

  const tokenRows = db.prepare(`
    SELECT session_id, cost_usd AS amount, 'USD' AS currency, input_tokens, output_tokens
    FROM token_usage
    WHERE task_id = ? AND workspace_id = ?
  `).all(input.taskId, input.workspaceId) as Array<AttemptCostRow & { session_id: string }>

  const tokenRowsBySession = new Map<string, AttemptCostRow[]>()
  for (const row of tokenRows) {
    if (!row.session_id) continue
    const bucket = tokenRowsBySession.get(row.session_id)
    if (bucket) bucket.push(row)
    else tokenRowsBySession.set(row.session_id, [row])
  }

  const costByDelegation = new Map<string, AttemptCost>()
  for (const [delegationId, rows] of ledgerRowsByDelegation) {
    costByDelegation.set(delegationId, aggregateAttemptCost(rows, 'execution_ledger'))
  }
  for (const delegation of delegations) {
    if (costByDelegation.has(delegation.id)) continue
    const rows = delegation.native_session_id ? tokenRowsBySession.get(delegation.native_session_id) : undefined
    if (rows && rows.length > 0) costByDelegation.set(delegation.id, aggregateAttemptCost(rows, 'token_usage'))
  }

  const entries: RunTimelineEntry[] = []

  if (taskRow.created_at !== null && taskRow.created_at > 0) {
    entries.push({
      at: taskRow.created_at,
      kind: 'task',
      title: 'Task created',
      detail: `Initial status: ${taskRow.status}`,
      ref: `task:${taskRow.id}`,
    })
  }

  for (const delegation of delegations) {
    const attempt = attemptNumber(delegation, 1)
    const who = delegation.specialist_name || delegation.routing_agent_name || delegation.platoon_id || 'specialist'
    if (delegation.created_at !== null) {
      entries.push({
        at: delegation.created_at,
        kind: 'delegation',
        title: `Attempt ${attempt} claimed by ${who}`,
        detail: delegation.platoon_id ? `Ecosystem: ${delegation.platoon_id}` : null,
        ref: `delegation:${delegation.id}:claimed`,
      })
    }
    if (TERMINAL_DELEGATION_STATUSES.has(delegation.status)) {
      const at = delegation.completed_at ?? delegation.updated_at
      if (at !== null) {
        entries.push({
          at,
          kind: 'delegation',
          title: `Attempt ${attempt} ${delegation.status}`,
          detail: delegation.error_message || delegation.result_summary || null,
          ref: `delegation:${delegation.id}:${delegation.status}`,
        })
      }
    }
  }

  for (const review of reviews) {
    if (review.created_at === null) continue
    entries.push({
      at: review.created_at,
      kind: 'review',
      title: `Review ${review.status} by ${review.reviewer}`,
      detail: review.notes ?? null,
      ref: `review:${review.id}`,
    })
  }

  for (const activity of activities) {
    if (activity.created_at === null) continue
    entries.push({
      at: activity.created_at,
      kind: 'activity',
      title: timelineTitleForActivity(activity.type, activity.description),
      detail: activity.description || null,
      ref: `activity:${activity.id}`,
    })
  }

  // One entry per recorded row. Equal timestamps keep their recorded insertion
  // order because Array#sort is stable.
  entries.sort((a, b) => a.at - b.at)

  return {
    task: {
      id: taskRow.id,
      title: taskRow.title,
      status: taskRow.status,
      projectId: taskRow.project_id ?? null,
      projectName: taskRow.project_name ?? null,
      objectiveId: taskRow.objective_id ?? null,
      objectiveTitle: taskRow.objective_title ?? null,
      createdAt: taskRow.created_at ?? null,
      updatedAt: taskRow.updated_at ?? null,
    },
    attempts: groupDelegationAttempts(delegations, costByDelegation),
    timeline: entries,
  }
}
