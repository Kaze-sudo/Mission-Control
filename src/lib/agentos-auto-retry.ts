/**
 * Auto-retry backoff for a failed dispatch.
 *
 * A dispatch failure already returns the task to `assigned`, and the scheduler
 * retries it on its next tick. Without a delay that means a five-attempt budget
 * burns in seconds against a host that is still down. This module owns the one
 * delay schedule and the one "is it due yet" rule, so the scheduler query and
 * any test agree instead of each carrying a copy.
 *
 * The rule only spaces out retries that were already going to happen. It never
 * makes a failure retryable, and it never retries a non-retryable provider
 * failure (that decision stays in `dispatchFailureIsTerminal`).
 */

/** Same budget the dispatch path already uses. */
export const AUTO_RETRY_MAX_ATTEMPTS = 5

/** First wait after one failed dispatch: 30 s, then 1 m, 2 m, 4 m, capped. */
export const AUTO_RETRY_BASE_SECONDS = 30

/** Never wait longer than this between attempts. */
export const AUTO_RETRY_MAX_DELAY_SECONDS = 15 * 60

/** Largest exponent the schedule uses; keeps the shift small and readable. */
const MAX_EXPONENT = 5

/**
 * Seconds to wait after the given number of recorded dispatch attempts.
 * 0 attempts means the task never failed, so it is due at once.
 */
export function autoRetryDelaySeconds(attempts: number): number {
  if (!Number.isFinite(attempts) || attempts <= 0) return 0
  const exponent = Math.min(Math.floor(attempts) - 1, MAX_EXPONENT)
  return Math.min(AUTO_RETRY_BASE_SECONDS * 2 ** exponent, AUTO_RETRY_MAX_DELAY_SECONDS)
}

/** True when the next dispatch attempt for this task is allowed yet. */
export function isDispatchRetryDue(input: {
  attempts: number | null | undefined
  lastAttemptAt: number | null | undefined
  now: number
}): boolean {
  const attempts = input.attempts ?? 0
  if (attempts <= 0) return true
  if (input.lastAttemptAt === null || input.lastAttemptAt === undefined) return true
  return input.now >= input.lastAttemptAt + autoRetryDelaySeconds(attempts)
}

/**
 * The same rule as SQL, for the scheduler's selection query. It must stay in
 * step with `isDispatchRetryDue`; `src/lib/__tests__/agentos-auto-retry.test.ts`
 * runs both against the same clock so a divergence fails a test.
 *
 * Bind one parameter: the current unix time in seconds.
 */
export const DISPATCH_RETRY_DUE_SQL = `(
  t.dispatch_attempts <= 0
  OR t.updated_at IS NULL
  OR t.updated_at + MIN(${AUTO_RETRY_MAX_DELAY_SECONDS}, ${AUTO_RETRY_BASE_SECONDS} * (1 << MIN(t.dispatch_attempts - 1, ${MAX_EXPONENT}))) <= ?
)`
