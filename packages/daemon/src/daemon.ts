import { accessSync, chmodSync, constants, mkdirSync, rmSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { Server } from 'node:net'
import pkg from '../package.json'
import { isFake, userDataDir } from '../../../app/src/main/paths'
import { logToFile } from '../../../app/src/main/log'
import { createHelperRunner, helperPath, runHelper } from '../../../app/src/main/calendar'
import { audioHelperPath } from '../../../app/src/main/capture'
import { micsView, parseMicDevices } from '../../../app/src/main/micDevice'
import { helperFile, micListHelper } from '../../../app/src/shared/platform'
import { parakeetServerPath, whisperServerPath } from '../../../app/src/main/asr/server'
import { parseStatus, type Access } from '../../../app/src/main/permissions'
import { exportBackup, importBackup } from '../../../app/src/main/backup'
import { loadSettings } from '../../../app/src/main/settings'
import { isId } from '../../../app/src/main/ipcArgs'
import type { MicApp } from '../../../app/src/main/detect'
import { createCore } from './core'
import { CONFIG_KEYS, detectMode, getConfig, isConfigKey, loadState, logFile, setConfig, socketFile, stateFile } from './config'
import { notifier, startDetection } from './detection'
import { lockProfile } from './lock'
import { answers, listen, RpcError, type Handler } from './rpc'
import { createUpdateCheck } from './updates'

export const VERSION: string = pkg.version

/** what Kefir runs; whisper-server only for the languages Parakeet does not cover (and for the speed check off a Mac) */
const helpers = () => [
  { name: helperFile('audio', process.platform), path: audioHelperPath(), required: true },
  { name: helperFile('system', process.platform), path: helperPath(), required: true },
  { name: helperFile('parakeet', process.platform), path: parakeetServerPath(), required: true },
  { name: helperFile('whisper', process.platform), path: whisperServerPath(), required: false },
]
const executable = (path: string) => { try { accessSync(path, constants.X_OK); return true } catch { return false } }
/** the mic and call audio as macOS has them for this process (yogurt-mac permissions; unknown when it can't say) */
async function macPermissions(): Promise<{ mic: Access; systemAudio: Access }> {
  let raw: unknown = null
  try { raw = await runHelper(['permissions']) } catch (e) { console.warn("couldn't read the permissions", e) }
  const { mic, systemAudio } = parseStatus(raw)
  return { mic, systemAudio }
}

const str = (v: unknown, name: string): string => { if (typeof v !== 'string' || !v.trim()) throw new RpcError(`${name} is required`, -32602); return v }
const optStr = (v: unknown, name: string): string | undefined => (v === undefined || v === null ? undefined : str(v, name))
const meetingId = (v: unknown): string => { if (!isId(v)) throw new RpcError('id is not a meeting id', -32602); return v }
const absolutePath = (v: unknown, name: string): string => { const p = str(v, name); if (!isAbsolute(p)) throw new RpcError(`${name} must be an absolute path`, -32602); return p }

/**
 * kefird: Yogurt's meeting core behind a local socket. Locks the profile, logs to logs/kefird.log (two files of 4 MB at
 * most, log.ts), answers JSON-RPC on kefir.sock, watches for calls and checks for new versions once a day. SIGTERM, SIGINT
 * or `shutdown` stop it cleanly: a recording going on is stopped and saved, and what was left to do after it (the
 * transcript, the notes) carries on at the next start.
 */
export async function runDaemon(o: { workerDir: string }): Promise<void> {
  const profile = userDataDir()
  mkdirSync(profile, { recursive: true })
  // the profile holds every meeting and the socket: the person's alone
  chmodSync(profile, 0o700)
  // under launchd stdout is a file that never rotates: the log is written to logs/kefird.log only (service.ts)
  if (process.env.KEFIR_LOG_STDOUT === '0') for (const level of ['log', 'info', 'warn', 'error'] as const) console[level] = () => {}
  logToFile(logFile(profile))
  // Yogurt's modules also log with console.log, which log.ts leaves out of the file (under launchd it went nowhere)
  console.log = console.info
  process.on('unhandledRejection', (err) => console.error('unhandled rejection', err))
  process.on('uncaughtException', (err) => console.error('uncaught exception', err))
  const sock = socketFile(profile)
  const lock = await lockProfile(profile, { answers: () => answers(sock, 10_000) }) // a busy daemon (a backup) can be slow to answer
  if ('heldBy' in lock) {
    // 0, so a service manager does not start it again and again
    console.info(`kefird is already running for ${profile} (pid ${lock.heldBy})`)
    process.exit(0)
  }
  console.info(`kefird ${VERSION} starting pid=${process.pid} profile=${profile}${isFake() ? ' (fake mode)' : ''}`)

  const core = createCore({ profile, workerDir: o.workerDir })
  const kefirFile = stateFile(profile)
  const notify = notifier()
  const detection = startDetection({ core, profile, mode: () => detectMode(loadState(kefirFile)), notify })
  const updates = createUpdateCheck({ file: kefirFile, current: VERSION, on: () => !isFake() && process.env.KEFIR_NO_UPDATE_CHECK !== '1' })
  updates.start()
  const audioHelper = createHelperRunner(audioHelperPath)
  const micHelper = micListHelper(process.platform) === 'system' || isFake() ? runHelper : audioHelper.run

  const meetingView = (id: string) => {
    const m = core.store.meeting(id)
    return m && m.trashedAt == null ? m : undefined
  }
  const methods: Record<string, Handler> = {
    ping: () => 'pong',
    version: () => ({ version: VERSION, node: process.versions.node, platform: process.platform, arch: process.arch }),
    status: () => {
      const m = core.active()
      return {
        version: VERSION, pid: process.pid, profile, fake: isFake(),
        recording: m ? { id: m.id, title: m.title, startedAt: m.startedAt, app: m.app } : null,
        // the models: idle (not needed yet), checking, downloading (with fraction, bytes and time left), ready or error;
        // the voice model on its own
        models: core.models(), voices: core.voicesModel.state(),
        // meetings stopped and still being worked on: transcript, voices, notes
        processing: core.store.meetings({ limit: 50 }).filter((x) => x.state === 'stopped').map((x) => ({ id: x.id, title: x.title, transcription: x.transcriptionState ?? null, pending: !!x.transcriptionPending })),
        detect: detection.view(), update: updates.view(),
      }
    },
    start: (p) => {
      if (core.active()) throw new RpcError('Already recording', 1, { id: core.active()!.id })
      const mic = optStr(p.mic, 'mic')
      // the mic chosen is remembered for the next recordings, as Yogurt's picker does (checked as `config set mic` is)
      if (mic) { const r = setConfig(profile, 'mic', mic); if (!r.ok) throw new RpcError(r.error, -32602) }
      const m = core.start({ title: optStr(p.title, 'title') })
      detection.started(m.id)
      return { id: m.id, title: m.title, startedAt: m.startedAt }
    },
    stop: (p) => {
      const m = core.active()
      if (!m || (p.id !== undefined && p.id !== m.id)) throw new RpcError('Nothing is recording', 1)
      const stopped = core.stop(m.id)
      return { id: m.id, title: m.title, startedAt: m.startedAt, endedAt: stopped?.endedAt ?? null }
    },
    list: (p) => {
      const limit = Number.isInteger(p.limit) && (p.limit as number) > 0 ? Math.min(p.limit as number, 1000) : 20
      const search = optStr(p.search, 'search')
      if (!search) return core.store.meetings({ limit })
      const ids = [...new Set(core.store.search(search, limit * 5).map((h) => h.meetingId))]
      return ids.flatMap((id) => meetingView(id) ?? []).slice(0, limit)
    },
    show: (p) => {
      const id = meetingId(p.id)
      const meeting = meetingView(id)
      if (!meeting) throw new RpcError('No such meeting', 1)
      return { meeting, notes: core.store.notes(id), segments: core.store.segments(id) }
    },
    delete: async (p) => {
      const r = await core.remove(meetingId(p.id))
      if (r !== 'deleted') throw new RpcError(r === 'missing' ? 'No such meeting' : r === 'recording' ? 'It is still recording' : 'Could not delete it', 1, { result: r })
      return { deleted: true }
    },
    devices: async () => {
      let devices: ReturnType<typeof parseMicDevices> = []
      try { devices = parseMicDevices(await micHelper(['mic-devices'])) } catch (e) { console.warn("couldn't list the microphones", e) }
      return micsView(devices, loadSettings(core.settingsFile).mic, null)
    },
    'config.get': (p) => {
      const all = getConfig(profile)
      if (p.key === undefined) return all
      if (!isConfigKey(p.key)) throw new RpcError(`Unknown key; one of ${CONFIG_KEYS.join(', ')}`, -32602)
      return { [p.key]: all[p.key] }
    },
    'config.set': (p) => {
      if (!isConfigKey(p.key)) throw new RpcError(`Unknown key; one of ${CONFIG_KEYS.join(', ')}`, -32602)
      const r = setConfig(profile, p.key, str(p.value, 'value'))
      if (!r.ok) throw new RpcError(r.error, -32602)
      return getConfig(profile)
    },
    'backup.export': async (p) => {
      const out = absolutePath(p.path, 'path')
      // a recording writes into the database all the time: one thing at a time (as Yogurt)
      if (core.active()) throw new RpcError('Stop the recording first', 1)
      return exportBackup({ db: core.store.db, meetingsDir: join(profile, 'meetings'), out, appVersion: `Kefir ${VERSION}` })
    },
    'backup.import': async (p) => {
      const zip = absolutePath(p.path, 'path')
      if (core.active()) throw new RpcError('Stop the recording first', 1)
      const r = await importBackup({ db: core.store.db, meetingsDir: join(profile, 'meetings'), zip })
      if (!r.ok) throw new RpcError(r.error === 'newer' ? 'The backup is from a newer version' : r.error === 'invalid' ? 'Not a Kefir or Yogurt backup' : 'The import failed', 1, { error: r.error })
      return { added: r.added, skipped: r.skipped }
    },
    'update.check': () => updates.check(),
    // `kefir doctor`: the helpers this build runs, and (on a Mac) the permissions as the daemon, which records, has them
    doctor: async () => ({
      helpers: helpers().map((h) => ({ ...h, ok: executable(h.path) })),
      permissions: process.platform === 'darwin' || isFake() ? await macPermissions() : null,
    }),
    shutdown: () => { setImmediate(() => void stop('shutdown')); return { stopping: true } },
  }
  // fake mode (tests): pretend a call app is on the mic, or nothing is (micApps: []), and how long the tracks were quiet
  if (isFake()) methods['fake.signals'] = async (p) => {
    const micApps = Array.isArray(p.micApps) ? p.micApps as MicApp[] : []
    await detection.fakeSignals({ micApps, events: [] }, typeof p.silentMs === 'number' ? p.silentMs : undefined)
    return detection.view()
  }

  let server: Server | undefined
  let stopping: Promise<void> | undefined
  const stop = (why: string) => stopping ??= (async () => {
    console.info(`kefird stopping (${why})`)
    detection.stop(); updates.stop()
    // the socket keeps answering ping while the recording is saved, so a kefird started meanwhile sees this one is
    // still here and leaves, instead of taking the lock over; anything else is refused
    for (const name of Object.keys(methods)) if (name !== 'ping') methods[name] = () => { throw new RpcError('kefird is stopping', 1, { stopping: true }) }
    const done = core.shutdown().catch((e) => console.error('stopping the core failed', e))
    // never hang a logout: what is not saved in 30 s is left for the next start
    await Promise.race([done, new Promise((r) => setTimeout(r, 30_000).unref())])
    audioHelper.killAll()
    server?.close()
    // a kefird that took the lock over meanwhile (this one stopped answering) has its own socket there now
    if (lock.ours()) rmSync(sock, { force: true })
    lock.release()
    console.info('kefird stopped')
    process.exit(0)
  })()
  process.on('SIGTERM', () => void stop('SIGTERM'))
  process.on('SIGINT', () => void stop('SIGINT'))
  // the profile settings Kefir relies on, once more for the log
  console.info(`kefird config ${JSON.stringify(getConfig(profile))}`)
  server = await listen(sock, methods)
  console.info(`kefird ready socket=${sock}`)
}
