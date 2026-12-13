import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SetupState } from '../../../app/src/shared/types'
import { retrySetup } from '../src/setupRetry'

/** a stand-in for Yogurt's SetupController: a state, its listeners, and Try again */
function fakeSetup() {
  const listeners: ((s: SetupState) => void)[] = []
  const setup = {
    state: { phase: 'checking', fraction: 0 } as SetupState,
    onState(cb: (s: SetupState) => void) { listeners.push(cb) },
    retry: vi.fn(async () => {}),
    set(s: SetupState) { setup.state = s; for (const l of listeners) l(s) },
  }
  return setup
}
afterEach(() => { vi.useRealTimers() })

describe("the models' setup after a failure", () => {
  // a dropped connection on the first recording must not leave meetings waiting for models until kefird restarts
  it('is tried again by itself, waiting longer each time, until it works', () => {
    vi.useFakeTimers()
    const setup = fakeSetup()
    retrySetup(setup, { stopped: () => false, delaysMs: [1000, 5000] })
    setup.set({ phase: 'error', fraction: 0, message: 'Download interrupted.' })
    vi.advanceTimersByTime(999)
    expect(setup.retry).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(setup.retry).toHaveBeenCalledTimes(1)
    setup.set({ phase: 'downloading', fraction: 0.1 })
    setup.set({ phase: 'error', fraction: 0.1 })
    vi.advanceTimersByTime(4999)
    expect(setup.retry).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(setup.retry).toHaveBeenCalledTimes(2)
    // once it works, a later failure starts from the shortest wait again
    setup.set({ phase: 'ready', fraction: 1 })
    setup.set({ phase: 'error', fraction: 1 })
    vi.advanceTimersByTime(1000)
    expect(setup.retry).toHaveBeenCalledTimes(3)
  })
  it('is not tried again when it recovered meanwhile (a start asked for it), or while kefird stops', () => {
    vi.useFakeTimers()
    const setup = fakeSetup()
    let stopping = false
    const r = retrySetup(setup, { stopped: () => stopping, delaysMs: [1000] })
    setup.set({ phase: 'error', fraction: 0 })
    setup.set({ phase: 'downloading', fraction: 0.5 })
    vi.advanceTimersByTime(1000)
    expect(setup.retry).not.toHaveBeenCalled()
    setup.set({ phase: 'error', fraction: 0 })
    stopping = true
    vi.advanceTimersByTime(1000)
    expect(setup.retry).not.toHaveBeenCalled()
    stopping = false
    setup.set({ phase: 'error', fraction: 0 })
    r.stop()
    vi.advanceTimersByTime(5000)
    expect(setup.retry).not.toHaveBeenCalled()
  })
})
