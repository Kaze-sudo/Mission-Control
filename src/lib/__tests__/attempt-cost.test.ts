import { describe, expect, it } from 'vitest'
import { aggregateAttemptCost, describeAttemptCost } from '@/lib/attempt-cost'

describe('attempt cost', () => {
  it('sums recorded rows and keeps the source', () => {
    const cost = aggregateAttemptCost([
      { amount: 0.25, currency: 'USD', input_tokens: 1200, output_tokens: 300 },
      { amount: 0.25, currency: 'USD', input_tokens: 800, output_tokens: 100 },
    ], 'execution_ledger')

    expect(cost).toMatchObject({
      amount: 0.5,
      currency: 'USD',
      inputTokens: 2000,
      outputTokens: 400,
      source: 'execution_ledger',
      partial: false,
    })
  })

  it('reports no source for an empty set instead of a zero cost', () => {
    const cost = aggregateAttemptCost([], 'execution_ledger')
    expect(cost.source).toBe('none')
    expect(cost.amount).toBeNull()
    expect(describeAttemptCost(cost)).toBeNull()
  })

  it('marks a subtotal as partial and never mixes currencies', () => {
    const cost = aggregateAttemptCost([
      { amount: 1, currency: 'USD', input_tokens: 10, output_tokens: 10 },
      { amount: 2, currency: 'EUR', input_tokens: 10, output_tokens: 10 },
    ], 'token_usage')

    expect(cost.amount).toBeNull()
    expect(cost.currency).toBeNull()
    expect(cost.partial).toBe(true)
    expect(describeAttemptCost(cost)).toBe('40 tokens (partial)')
  })

  it('writes one short line, and states when a figure is partial', () => {
    expect(describeAttemptCost({
      amount: 0.0042, currency: 'USD', inputTokens: 900, outputTokens: 100,
      source: 'token_usage', partial: false,
    })).toBe('$0.0042 · 1.0k tokens')

    expect(describeAttemptCost({
      amount: null, currency: null, inputTokens: 40, outputTokens: 0,
      source: 'token_usage', partial: false,
    })).toBe('40 tokens')

    expect(describeAttemptCost(null)).toBeNull()
  })
})
