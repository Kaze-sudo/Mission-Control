import { describe, expect, it } from 'vitest'
import {
  HOLD_CODES,
  HOLD_META,
  UNKNOWN_HOLD_META,
  holdCodeFromErrorMessage,
  holdMeta,
  holdNextHref,
  isHoldCode,
} from '@/lib/agentos-hold-codes'

describe('AgentOS hold vocabulary', () => {
  it('has metadata for every code in the enum', () => {
    for (const code of HOLD_CODES) {
      const meta = HOLD_META[code]
      expect(meta, `missing metadata for ${code}`).toBeDefined()
      expect(meta.label.length).toBeGreaterThan(0)
      expect(meta.explanation.length).toBeGreaterThan(0)
      expect(meta.chip.length).toBeGreaterThan(0)
      // Every code states one concrete next step, even when no panel can
      // resolve it. "What is wrong" without "what to do" is not an answer.
      expect(meta.nextStep, `missing nextStep for ${code}`).toMatch(/[A-Za-z]/)
      expect(meta.nextStep.length, `nextStep for ${code} is too short`).toBeGreaterThan(15)
    }
    expect(UNKNOWN_HOLD_META.nextStep.length).toBeGreaterThan(15)
    expect(Object.keys(HOLD_META).sort()).toEqual([...HOLD_CODES].sort())
  })

  it('gives every resolvable code a next action that resolves to a real route', () => {
    const resolvable = HOLD_CODES.filter(code => HOLD_META[code].next !== null)
    expect(resolvable.length).toBeGreaterThan(0)
    for (const code of resolvable) {
      const target = HOLD_META[code].next!.target
      // Both targets need a destination: approvals panel or a project route.
      const href = holdNextHref(code, { projectId: 3, objectiveId: 9 })
      expect(href, `no route for ${code}`).toBeTruthy()
      if (target === 'approvals') expect(href).toBe('/approvals')
      else expect(href).toBe('/command?project=3&objective=9')
      expect(HOLD_META[code].next!.label.length).toBeGreaterThan(0)
    }
  })

  it('renders unresolved and unknown codes neutrally', () => {
    expect(isHoldCode('not_a_code')).toBe(false)
    expect(holdMeta(null)).toBe(UNKNOWN_HOLD_META)
    expect(holdMeta(undefined)).toBe(UNKNOWN_HOLD_META)
    expect(holdMeta('legacy_code')).toBe(UNKNOWN_HOLD_META)
    expect(holdNextHref('legacy_code', { projectId: 1 })).toBeNull()
    expect(HOLD_META.timeout.next).toBeNull()
    expect(holdNextHref('timeout', { projectId: 1 })).toBeNull()
  })

  it('never invents a project route without a project id', () => {
    expect(holdNextHref('project_paused', {})).toBeNull()
    expect(holdNextHref('project_paused', { projectId: 4 })).toBe('/command?project=4')
    expect(holdNextHref('approval_required', {})).toBe('/approvals')
  })

  it('maps raw executor errors onto the same codes the run feed emits', () => {
    expect(holdCodeFromErrorMessage('HTTP 402 insufficient balance')).toBe('provider_402')
    expect(holdCodeFromErrorMessage('401 Unauthorized: invalid API key')).toBe('provider_auth')
    expect(holdCodeFromErrorMessage('execution timed out after 600s')).toBe('timeout')
    expect(holdCodeFromErrorMessage('ECONNREFUSED 127.0.0.1:4000')).toBe('host_connection')
    expect(holdCodeFromErrorMessage('model not found: gpt-x')).toBe('model_unavailable')
    expect(holdCodeFromErrorMessage('dispatch failed: no eligible candidate')).toBe('dispatch_rejected')
    expect(holdCodeFromErrorMessage('something odd')).toBeNull()
    expect(holdCodeFromErrorMessage(null)).toBeNull()
  })
})
