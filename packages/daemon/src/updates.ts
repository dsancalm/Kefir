import { updateCheckDue } from '../../../app/src/main/updates'
import { loadState, updateState, type KefirState } from './config'

/** Kefir's releases on GitHub: <base>/latest is the newest (drafts and pre-releases left out), <base>/tags/v<version> one
 * version; KEFIR_RELEASES_URL stands in for the base (tests) */
export const RELEASES_URL = 'https://api.github.com/repos/dsancalm/kefir/releases'
export const releasesUrl = () => process.env.KEFIR_RELEASES_URL ?? RELEASES_URL
const TICK_MS = 15 * 60_000

/**
 * a newer than b, in SemVer's order (a leading v left out): 0.10.0 > 0.9.1, and a pre-release comes before its release,
 * 0.2.0-beta.1 < 0.2.0-beta.2 < 0.2.0 (numbered parts compare as numbers, and below named ones)
 */
export function newer(a: string, b: string): boolean {
  const split = (v: string) => {
    const [core, ...pre] = v.replace(/^v/, '').split('+')[0].split('-')
    return { core: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre: pre.length ? pre.join('-').split('.') : [] }
  }
  const x = split(a), y = split(b)
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i++) if ((x.core[i] ?? 0) !== (y.core[i] ?? 0)) return (x.core[i] ?? 0) > (y.core[i] ?? 0)
  // the same a.b.c: the release is newer than any of its pre-releases
  if (!x.pre.length || !y.pre.length) return !x.pre.length && y.pre.length > 0
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i]
    if (p === q) continue
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q)
    if (pn && qn) return Number(p) > Number(q)
    if (pn !== qn) return qn
    return p > q
  }
  return x.pre.length > y.pre.length
}

export type UpdateView = { current: string; latest: string | null; available: boolean; url: string | null; checkedAt: number | null }
export const updateView = (current: string, s: KefirState): UpdateView => {
  const latest = s.updates?.latest ?? null
  return { current, latest, available: !!latest && newer(latest, current), url: s.updates?.url ?? null, checkedAt: s.updates?.last ?? null }
}

/**
 * Asks GitHub Releases for Kefir's newest version about once a day (Yogurt's rule: once per UTC day, with this copy's own
 * jitter, updates.ts) and keeps the answer in kefir.json; `kefir status` and `kefir update --check` say when there is a
 * newer one. Installing it is `kefir update` (phase 5). Nothing else leaves the computer.
 */
export function createUpdateCheck(d: { file: string; current: string; on: () => boolean; fetch?: typeof fetch; url?: string; now?: () => number; jitterMs?: number }) {
  const now = d.now ?? Date.now
  const jitterMs = d.jitterMs ?? Math.floor(Math.random() * 60 * 60_000)
  let checking: Promise<UpdateView> | undefined
  const check = (): Promise<UpdateView> => checking ??= (async () => {
    try {
      const res = await (d.fetch ?? fetch)(d.url ?? `${releasesUrl()}/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'kefird' }, signal: AbortSignal.timeout(30_000) })
      // no release yet (404) counts as checked: nothing newer
      if (res.status === 404) updateState(d.file, { updates: { last: now() } })
      else if (!res.ok) throw new Error(`HTTP ${res.status}`)
      else {
        const body = await res.json() as { tag_name?: unknown; html_url?: unknown }
        const latest = typeof body.tag_name === 'string' ? body.tag_name.replace(/^v/, '') : undefined
        updateState(d.file, { updates: { last: now(), ...(latest ? { latest } : {}), ...(typeof body.html_url === 'string' ? { url: body.html_url } : {}) } })
        if (latest && newer(latest, d.current)) console.info(`UPDATE Kefir ${latest} is out (this is ${d.current})`)
      }
    } catch (e) { console.warn('the update check failed', (e as Error).message) }
    return updateView(d.current, loadState(d.file))
  })().finally(() => { checking = undefined })
  const tick = () => { if (updateCheckDue({ now: now(), last: loadState(d.file).updates?.last, jitterMs, on: d.on() })) void check() }
  let timer: NodeJS.Timeout | undefined
  return {
    check,
    view: () => updateView(d.current, loadState(d.file)),
    start() { tick(); timer = setInterval(tick, TICK_MS); timer.unref() },
    stop() { clearInterval(timer) },
  }
}
