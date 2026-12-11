/**
 * Shared hold vocabulary for AgentOS operator surfaces (MC-09).
 *
 * The run read model already emits a machine-readable `holdCode` for work that
 * is blocked or queued. This module owns the single human contract for each
 * code — label, explanation, tone and the real next action — so Runs, run
 * detail, Overview attention items and the Review Queue cannot drift into
 * per-panel copies or collapse blocked work into a generic error.
 *
 * Unknown or absent codes render neutrally: an unrecognised state is "not
 * classified yet", never a failure claim.
 */
import { objectiveCommandHref, projectCommandHref } from './project-link'

export const HOLD_CODES = [
  'project_paused',
  'project_blocked',
  'project_inactive',
  'policy_concurrency',
  'approval_required',
  'approval_stale',
  'provider_402',
  'provider_auth',
  'timeout',
  'host_connection',
  'model_unavailable',
  'dispatch_rejected',
  'queued_dispatch',
] as const

export type HoldCode = (typeof HOLD_CODES)[number]

/** Where the operator must go to resolve a hold. */
export type HoldTarget = 'approvals' | 'command'

export interface HoldMeta {
  label: string
  explanation: string
  /** The one step an operator can take next, in plain words. */
  nextStep: string
  /** Chip styling plus a neutral chip for unknown codes. */
  chip: string
  /** Present only when an operator action can resolve the hold. */
  next: { label: string; target: HoldTarget } | null
}

export const HOLD_META: Record<HoldCode, HoldMeta> = {
  project_paused: {
    label: 'Project paused',
    nextStep: 'Resume the project in Project Command, then retry the run.',
    explanation: 'The project command state is paused, so no new work is dispatched. Resume the project to continue.',
    chip: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    next: { label: 'Resume in Project Command', target: 'command' },
  },
  project_blocked: {
    label: 'Project blocked',
    nextStep: 'Clear the activation blockers in Project Command, then retry.',
    explanation: 'The project is blocked by activation blockers. Clear them in Project Command before work can run.',
    chip: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
    next: { label: 'Resolve in Project Command', target: 'command' },
  },
  project_inactive: {
    label: 'Project not activated',
    nextStep: 'Activate the project in Project Command, then retry.',
    explanation: 'The project is still in a draft or ready state. Activate it so AgentOS may dispatch its missions.',
    chip: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    next: { label: 'Activate in Project Command', target: 'command' },
  },
  policy_concurrency: {
    label: 'Concurrency limit',
    nextStep: 'Wait for a slot to free up, or raise the limit in Project Command.',
    explanation: 'The work is held behind project, platoon or agent concurrency limits. It runs when a slot frees up.',
    chip: 'bg-violet-500/15 text-violet-300 border-violet-500/40',
    next: null,
  },
  approval_required: {
    label: 'Approval required',
    nextStep: 'Open the Approval Center and approve the current plan.',
    explanation: 'The stored execution plan has cost-bearing missions that need your approval before they can run.',
    chip: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
    next: { label: 'Approve plan', target: 'approvals' },
  },
  approval_stale: {
    label: 'Approval stale',
    nextStep: 'Refresh the plan preview in the Approval Center, then approve it again.',
    explanation: 'An approval exists but the plan no longer matches it. Refresh the preview and approve the current plan.',
    chip: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    next: { label: 'Re-approve plan', target: 'approvals' },
  },
  provider_402: {
    label: 'Provider 402 — insufficient balance',
    nextStep: 'Top up the provider balance, or move the run to a provider that has credit.',
    explanation: 'The provider refused the execution for insufficient balance. Top up the provider or switch the model.',
    chip: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
    next: null,
  },
  provider_auth: {
    label: 'Provider auth failure',
    nextStep: 'Replace the provider API key in Settings, then retry the run.',
    explanation: 'The provider rejected the credentials. Fix the provider API key before retrying.',
    chip: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
    next: null,
  },
  timeout: {
    label: 'Timed out',
    nextStep: 'Read the last recorded step, then retry with a larger time budget.',
    explanation: 'The execution exceeded its time budget and stopped. Retry once the cause is understood.',
    chip: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
    next: null,
  },
  host_connection: {
    label: 'Host connection failure',
    nextStep: 'Start the CLI host or restore the connection, then retry.',
    explanation: 'Mission Control could not reach the CLI host or its session. Check that the host is online.',
    chip: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
    next: null,
  },
  model_unavailable: {
    label: 'Model unavailable',
    nextStep: 'Pick a model the runtime can reach, then retry.',
    explanation: 'The selected model is not available to this runtime. Pick another model or make it reachable.',
    chip: 'bg-orange-500/15 text-orange-300 border-orange-500/40',
    next: null,
  },
  dispatch_rejected: {
    label: 'Dispatch rejected',
    nextStep: 'Bind an eligible specialist in the Agent Registry, then retry.',
    explanation: 'No eligible specialist was available at dispatch time. Bind or free a specialist, then retry.',
    chip: 'bg-orange-500/15 text-orange-300 border-orange-500/40',
    next: null,
  },
  queued_dispatch: {
    label: 'Queued for dispatch',
    nextStep: 'No action needed. The scheduler claims this work on its next tick.',
    explanation: 'The work is approved and waiting for the next scheduler tick to claim it. No action is needed.',
    chip: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
    next: null,
  },
}

/** Neutral chip + copy for an absent or unknown code. Never a failure claim. */
export const UNKNOWN_HOLD_META: HoldMeta = {
  label: 'Not classified',
  nextStep: 'Open the run detail and read the recorded reason.',
  explanation: 'This hold has no recorded classification yet. Open the run detail for the recorded reason.',
  chip: 'bg-secondary/50 text-muted-foreground border-border/60',
  next: null,
}

export function isHoldCode(code: string | null | undefined): code is HoldCode {
  return typeof code === 'string' && (HOLD_CODES as readonly string[]).includes(code)
}

/** Resolve a code to its shared metadata; unknown codes render neutrally. */
export function holdMeta(code: string | null | undefined): HoldMeta {
  return isHoldCode(code) ? HOLD_META[code] : UNKNOWN_HOLD_META
}

/**
 * Map a raw executor error message to a hold code using the same
 * classification the run read model uses, so a surface that only sees an
 * error string (Overview attention items, review rows) speaks the same
 * vocabulary as the Runs feed.
 */
export function holdCodeFromErrorMessage(message: string | null | undefined): HoldCode | null {
  if (!message) return null
  const text = String(message).toLowerCase()
  if (text.includes('402') || text.includes('insufficient balance') || text.includes('exhausted credit') || text.includes('billing')) return 'provider_402'
  if (text.includes('401') || text.includes('unauthorized') || text.includes('api key') || text.includes('authentication') || text.includes('invalid api')) return 'provider_auth'
  if (text.includes('timeout') || text.includes('timed out')) return 'timeout'
  if (text.includes('econnrefused') || text.includes('econnreset') || text.includes('host connection') || text.includes('cannot reach') || text.includes('offline')) return 'host_connection'
  if (text.includes('model not found') || text.includes('model unavailable') || text.includes('no model')) return 'model_unavailable'
  if (text.includes('dispatch failed') || text.includes('not routable') || text.includes('no eligible candidate') || text.includes('no_candidate')) return 'dispatch_rejected'
  return null
}

/**
 * Deep link for a hold's next action, or null when nothing the operator can
 * do resolves it. Uses the shared project/panel routing contract — no
 * hand-built hrefs in panels.
 */
export function holdNextHref(
  code: string | null | undefined,
  context: { projectId?: number | null; objectiveId?: number | null } = {},
): string | null {
  if (!isHoldCode(code)) return null
  const next = HOLD_META[code].next
  if (!next) return null
  if (next.target === 'approvals') return '/approvals'
  const projectId = context.projectId ?? null
  if (projectId === null) return null
  const objectiveId = context.objectiveId ?? null
  return objectiveId !== null && objectiveId > 0
    ? objectiveCommandHref(projectId, objectiveId)
    : projectCommandHref(projectId)
}
