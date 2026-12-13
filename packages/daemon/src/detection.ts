import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { isFake } from '../../../app/src/main/paths'
import { helperPath, runHelper, setHelper } from '../../../app/src/main/calendar'
import { useCallApps, watchEveryMs } from '../../../app/src/main/detect'
import { createSignals, type Reading } from '../../../app/src/main/detectSignals'
import { createMicWatch, spawnHelperWatch } from '../../../app/src/main/micWatch'
import { Watcher } from '../../../app/src/main/watch'
import { fakeHelper } from '../../../app/src/main/fake'
import { activeMeeting, bindMeetingApp } from '../../../app/src/main/meeting'
import { liveSilentMs } from '../../../app/src/main/asr'
import { loadSettings, stopsWhenCallEnds } from '../../../app/src/main/settings'
import type { Core } from './core'
import type { Detect } from './config'

/** what detection last said, for `kefir status` */
export type DetectView = { mode: Detect; offer: { app: string | null; at: number; started: string | null } | null }

/**
 * Notices calls with Yogurt's own watcher (watch.ts), from which call app holds the mic (no calendar in Kefir):
 *  off     nothing is watched
 *  notify  a call starting brings a notification to run `kefir start` (the default)
 *  auto    a call starting is recorded right away
 * Either way a recording tied to a call app stops by itself once that call ends (Yogurt's "Stop recording when the
 * call ends", on by default), and nothing is started without a call app on the mic.
 */
export function startDetection(d: { core: Core; profile: string; mode: () => Detect; notify: (title: string, body: string) => void }) {
  useCallApps(isFake() ? 'darwin' : process.platform)
  if (isFake()) setHelper(fakeHelper, { remember: false })
  let micWatch: ReturnType<typeof createMicWatch> | undefined
  // the Mac: one long-lived mic watch instead of a helper every few seconds (#143); Linux asks yogurt-system each time
  const signals = createSignals({ helper: runHelper, events: async () => [],
    micApps: process.platform === 'darwin' && !isFake() ? () => {
      micWatch ??= createMicWatch({ start: spawnHelperWatch(helperPath, 'mic-watch'), poll: () => runHelper(['mic-apps']), recording: () => !!activeMeeting() })
      return micWatch.read()
    } : undefined,
  })
  let offer: DetectView['offer'] = null
  const watcher = new Watcher({
    read: (at) => signals.read(at), now: Date.now, active: activeMeeting, bindApp: bindMeetingApp,
    offer: (p) => {
      const app = p.app ?? 'call'
      if (d.mode() === 'auto') {
        const m = d.core.start({ title: `${app} call`, app: p.app })
        offer = { app: p.app, at: Date.now(), started: m.id }
        console.info(`DETECT recording started app=${app} meeting=${m.id}`)
        d.notify('Kefir', `Recording your ${app} call. Stop with: kefir stop`)
      } else {
        offer = { app: p.app, at: Date.now(), started: null }
        console.info(`DETECT call offered app=${app}`)
        d.notify('Kefir', `${app} call started. Record it with: kefir start`)
      }
      // asked once per call (watch.ts keeps track of which call was offered)
      watcher.dismiss(p.key)
    },
    askStop: (m) => d.notify('Kefir', `The ${m.app ?? ''} call seems over. Stop recording with: kefir stop`),
    hide: () => {},
    autoStop: (m) => { console.info(`DETECT call ended meeting=${m.id}`); d.core.stop(m.id, 'call-ended'); d.notify('Kefir', `The ${m.app ?? ''} call ended: recording stopped`) },
    autoStopOn: () => stopsWhenCallEnds(loadSettings(join(d.profile, 'settings.json'))),
    silentMs: () => { const m = activeMeeting(); return m ? liveSilentMs(m.id) : 0 },
    graceMs: isFake() && process.env.YOGURT_FAKE_CALL_GONE_MS ? Number(process.env.YOGURT_FAKE_CALL_GONE_MS) : undefined,
  })
  let enabled = d.mode() !== 'off'
  watcher.setDetectionEnabled(enabled)
  let timer: NodeJS.Timeout | undefined, stopped = false
  const round = async () => {
    const on = d.mode() !== 'off'
    if (on !== enabled) { enabled = on; watcher.setDetectionEnabled(on); if (!on) { micWatch?.stop(); micWatch = undefined } }
    if (on) await watcher.tick()
  }
  const loop = () => { if (!stopped) timer = setTimeout(() => { void round().catch((e) => console.error('detect failed', e)).finally(loop) }, watchEveryMs(!!activeMeeting())) }
  loop()
  return {
    view: (): DetectView => ({ mode: d.mode(), offer }),
    /** fake mode (tests): pretend the computer said this, and look at once */
    async fakeSignals(r: Reading | undefined) { signals.override(r); await round() },
    stop() { stopped = true; clearTimeout(timer); micWatch?.stop() },
  }
}

/** A desktop notification, best effort: AppleScript on a Mac, notify-send on Linux. Fake mode only logs it. */
export function notifier(log: string[] = []) {
  return (title: string, body: string) => {
    log.push(`${title}: ${body}`)
    console.info(`NOTIFY ${body}`)
    if (isFake()) return
    const quote = (s: string) => `"${s.replace(/[\\"]/g, '\\$&')}"`
    const [cmd, args] = process.platform === 'darwin'
      ? ['osascript', ['-e', `display notification ${quote(body)} with title ${quote(title)}`]]
      : ['notify-send', ['--app-name=Kefir', title, body]]
    execFile(cmd, args, { timeout: 5000 }, (e) => { if (e) console.warn(`could not show a notification (${cmd})`, e.message) })
  }
}
