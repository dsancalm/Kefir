import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { isFake } from '../../../app/src/main/paths'
import { helperPath, runHelper, setHelper } from '../../../app/src/main/calendar'
import { callOnMic, useCallApps, watchEveryMs } from '../../../app/src/main/detect'
import { createSignals, type Reading } from '../../../app/src/main/detectSignals'
import { createMicWatch, spawnHelperWatch } from '../../../app/src/main/micWatch'
import { Watcher } from '../../../app/src/main/watch'
import { fakeHelper } from '../../../app/src/main/fake'
import { activeMeeting, bindMeetingApp, onMeetingStop } from '../../../app/src/main/meeting'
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
 * Either way a recording of a call (started by auto, or by `kefir start` while a call app holds the mic) stops by itself
 * once that call ends (Yogurt's "Stop recording when the call ends", on by default). One started with no call on the
 * mic (a meeting in a room) never stops by itself: at most a notification asks. Nothing starts without a call app on the mic.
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
  /** fake mode (tests): how long both tracks have been quiet, in place of the recording's own (a minute is too long to wait) */
  let fakeSilentMs: number | undefined
  /** what the last look saw: a recording started by hand during a call belongs to that call */
  let last: Reading | undefined
  const watcher = new Watcher({
    read: async (at) => (last = await signals.read(at)), now: Date.now, active: activeMeeting, bindApp: bindMeetingApp,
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
    silentMs: () => { const m = activeMeeting(); return fakeSilentMs ?? (m ? liveSilentMs(m.id) : 0) },
    graceMs: isFake() && process.env.YOGURT_FAKE_CALL_GONE_MS ? Number(process.env.YOGURT_FAKE_CALL_GONE_MS) : undefined,
  })
  let enabled = d.mode() !== 'off'
  watcher.setDetectionEnabled(enabled)
  onMeetingStop(() => watcher.cleared())
  let timer: NodeJS.Timeout | undefined, stopped = false
  const round = async () => {
    const on = d.mode() !== 'off'
    if (on !== enabled) { enabled = on; watcher.setDetectionEnabled(on); if (!on) { micWatch?.stop(); micWatch = undefined; last = undefined } }
    if (on) await watcher.tick()
  }
  const loop = () => { if (!stopped) timer = setTimeout(() => { void round().catch((e) => console.error('detect failed', e)).finally(loop) }, watchEveryMs(!!activeMeeting())) }
  loop()
  return {
    view: (): DetectView => ({ mode: d.mode(), offer }),
    /**
     * `kefir start` while a call app holds the mic: the recording is that call's, as Yogurt's Join and record (the
     * watcher binds the app at its next look, and stops the recording once the call has ended)
     */
    started(meetingId: string) { if (enabled && last && callOnMic(last)) watcher.joined(meetingId) },
    /** fake mode (tests): pretend the computer said this, and look at once */
    async fakeSignals(r: Reading | undefined, silentMs?: number) { signals.override(r); fakeSilentMs = silentMs; await round() },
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
