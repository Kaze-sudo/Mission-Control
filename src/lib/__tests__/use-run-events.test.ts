import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRunEventPulse } from '@/lib/use-run-events'

function emit(name: string): void {
  act(() => {
    window.dispatchEvent(new Event(name))
  })
}

describe('useRunEventPulse', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('coalesces a burst of run events into one reload', () => {
    const reload = vi.fn()
    renderHook(() => useRunEventPulse(reload))

    emit('mc:run-events')
    emit('mc:run-events')
    emit('mc:run-events')
    expect(reload).not.toHaveBeenCalled()

    act(() => { vi.advanceTimersByTime(249) })
    expect(reload).not.toHaveBeenCalled()

    act(() => { vi.advanceTimersByTime(1) })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('treats separate bursts as separate reloads', () => {
    const reload = vi.fn()
    renderHook(() => useRunEventPulse(reload, 100))

    emit('mc:run-events')
    act(() => { vi.advanceTimersByTime(100) })
    emit('mc:run-events')
    act(() => { vi.advanceTimersByTime(100) })

    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('reloads immediately on reconnect, bypassing the debounce', () => {
    const reload = vi.fn()
    renderHook(() => useRunEventPulse(reload))

    emit('mc:sse-reconnected')
    expect(reload).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('converges after a drop inside a pending burst without waiting for the debounce', () => {
    const reload = vi.fn()
    renderHook(() => useRunEventPulse(reload))

    emit('mc:run-events')
    emit('mc:sse-reconnected')
    expect(reload).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(250) })
    // The pending debounce still fires: backend reads remain authoritative.
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('removes listeners and clears the pending timer on unmount', () => {
    const reload = vi.fn()
    const { unmount } = renderHook(() => useRunEventPulse(reload))

    emit('mc:run-events')
    unmount()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(reload).not.toHaveBeenCalled()

    emit('mc:run-events')
    emit('mc:sse-reconnected')
    act(() => { vi.advanceTimersByTime(1000) })
    expect(reload).not.toHaveBeenCalled()
  })

  it('uses the latest callback without reopening listeners', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = renderHook(({ cb }) => useRunEventPulse(cb), { initialProps: { cb: first } })

    rerender({ cb: second })
    emit('mc:run-events')
    act(() => { vi.advanceTimersByTime(250) })

    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('opens no SSE connection of its own', () => {
    const constructorSpy = vi.fn()
    const original = globalThis.EventSource
    // @ts-expect-error test double
    globalThis.EventSource = class { constructor(...args: unknown[]) { constructorSpy(...args) } }
    try {
      renderHook(() => useRunEventPulse(() => {}))
      emit('mc:run-events')
      act(() => { vi.advanceTimersByTime(250) })
      expect(constructorSpy).not.toHaveBeenCalled()
    } finally {
      globalThis.EventSource = original
    }
  })
})
