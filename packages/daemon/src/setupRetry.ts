import type { SetupState } from '../../../app/src/shared/types'

/** a minute, five, then every ten, as Yogurt waits between tries of the first notes model */
export const SETUP_RETRY_MS = [60_000, 5 * 60_000, 10 * 60_000]

/**
 * Yogurt's setup stops at an error (the network went, the disk was full) until the person presses Try again. kefird
 * has nobody to press it: it tries again by itself, a minute later, then five, then every ten (a download picks up where
 * it stopped), until the models are in. Not while it is shutting down.
 */
export function retrySetup(setup: { readonly state: SetupState; onState(cb: (s: SetupState) => void): unknown; retry(): Promise<void> }, o: { stopped(): boolean; delaysMs?: number[] }) {
  const delays = o.delaysMs ?? SETUP_RETRY_MS
  let tries = 0, timer: NodeJS.Timeout | undefined
  setup.onState((s) => {
    if (s.phase === 'ready') tries = 0
    if (s.phase !== 'error' || o.stopped() || timer) return
    const wait = delays[Math.min(tries++, delays.length - 1)]
    console.warn(`MODELS setup failed (${s.message ?? 'no message'}): trying again in ${Math.round(wait / 1000)} s`)
    timer = setTimeout(() => { timer = undefined; if (setup.state.phase === 'error' && !o.stopped()) void setup.retry() }, wait)
    timer.unref()
  })
  return { stop() { clearTimeout(timer); timer = undefined } }
}
