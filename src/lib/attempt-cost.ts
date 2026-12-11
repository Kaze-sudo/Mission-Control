/**
 * Recorded usage for one execution attempt.
 *
 * An operator who retries a run needs to know what each try cost. Mission
 * Control records that in two places, and they are not interchangeable:
 *
 *   - `agentos_execution_costs` (kind = 'actual') is bound to a delegation, so
 *     its rows prove which attempt spent the money.
 *   - `token_usage` is bound to a native session, so it only proves an attempt
 *     when the delegation recorded that session id.
 *
 * Everything here is a sum of recorded rows. A missing value stays null — it is
 * never reported as 0, and no estimate is invented.
 */

export type AttemptCostSource = 'execution_ledger' | 'token_usage' | 'none'

export interface AttemptCostRow {
  amount: number | null
  currency: string | null
  input_tokens: number | null
  output_tokens: number | null
}

export interface AttemptCost {
  amount: number | null
  currency: string | null
  inputTokens: number | null
  outputTokens: number | null
  source: AttemptCostSource
  /** True when a row that was counted lacks a usable value. */
  partial: boolean
}

function isValidNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** Sum recorded rows. Absent or invalid values are skipped, never coerced to 0. */
export function aggregateAttemptCost(rows: AttemptCostRow[], source: AttemptCostSource): AttemptCost {
  const sum = (key: keyof AttemptCostRow): number | null => {
    const values = rows.map(row => (key === 'currency' ? null : row[key])).filter(isValidNumber)
    return values.length ? values.reduce((total, value) => total + value, 0) : null
  }
  const currencies = new Set(rows.map(row => row.currency).filter((value): value is string => !!value))
  const mixedCurrencies = currencies.size > 1
  return {
    amount: mixedCurrencies ? null : sum('amount'),
    currency: !mixedCurrencies && currencies.size === 1 ? [...currencies][0] : null,
    inputTokens: sum('input_tokens'),
    outputTokens: sum('output_tokens'),
    source: rows.length ? source : 'none',
    partial: mixedCurrencies
      || rows.some(row => !isValidNumber(row.amount) || !isValidNumber(row.input_tokens) || !isValidNumber(row.output_tokens)),
  }
}

function formatAmount(amount: number, currency: string | null): string {
  const value = amount < 0.01 && amount > 0 ? amount.toFixed(4) : amount.toFixed(2)
  if (!currency || currency === 'USD') return `$${value}`
  return `${value} ${currency}`
}

function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens)
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`
  return `${(tokens / 1_000_000).toFixed(1)}M`
}

/**
 * One short line for an attempt row, or null when nothing was recorded. A
 * partial figure says so, because a subtotal is not a total.
 */
export function describeAttemptCost(cost: AttemptCost | null | undefined): string | null {
  if (!cost || cost.source === 'none') return null
  const parts: string[] = []
  if (cost.amount !== null) parts.push(formatAmount(cost.amount, cost.currency))
  const tokens = (cost.inputTokens ?? 0) + (cost.outputTokens ?? 0)
  if (tokens > 0) parts.push(`${formatTokens(tokens)} tokens`)
  if (parts.length === 0) return null
  return `${parts.join(' · ')}${cost.partial ? ' (partial)' : ''}`
}
