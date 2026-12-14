/**
 * kefir, Kefir's command line: every command talks to kefird over its socket (packages/daemon), except `daemon logs`,
 * `--version` and `help`. Every command takes --json. Exit codes: 0 done, 1 error, 2 kefird is not running (or stopping).
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs, promisify, type ParseArgsConfig } from 'node:util'
import pkg from '../package.json'
import catalog from '../../../catalog/catalog.json'
import { userDataDir } from '../../../app/src/main/paths'
import { SETTINGS_URL, type Access } from '../../../app/src/main/permissions'
import type { Meeting } from '../../../app/src/main/store'
import type { MicsView } from '../../../app/src/shared/types'
import { call, DaemonError, DaemonTimeoutError, NoDaemonError } from '../../daemon/src/client'
import { logFile, socketFile, systemLanguages } from '../../daemon/src/config'
import { install, installedService, SERVICE_ENV, serviceEnv, serviceFileEnv, uninstall } from '../../daemon/src/service'
import { newer, releasesUrl } from '../../daemon/src/updates'
import { isStopping, outLog, startDaemon, status, stopDaemon } from './daemonctl'
import { configText, devicesText, doctorText, exportText, listText, pendingNote, percent, shortId, showText, statusText, type Check, type Shown, type Status } from './format'
import { cliLanguage, t, useLanguage } from './i18n'
import { fetchPackage, installation, isVersion, packageOf, prune, readRelease, switchTo, unpack } from './update'

export const VERSION: string = pkg.version

/** a mistake in the command line itself */
export class UsageError extends Error {}

export type Io = { out(s: string): void; err(s: string): void; tty: boolean }
type Ctx = { args: string[]; values: Record<string, string | boolean | undefined>; json: boolean; profile: string; sock: string; io: Io; timeoutMs?: number }
type Command = { options?: ParseArgsConfig['options']; run(c: Ctx): Promise<number> }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const print = (c: Ctx, data: unknown, text: string | null) => {
  if (c.json) c.io.out(JSON.stringify(data, null, 2))
  else if (text) c.io.out(text)
}
const need = (c: Ctx, n: number, usage: string) => { if (c.args.length !== n) throw new UsageError(t('Usage: {usage}', { usage })) }
const ask = <T>(c: Ctx, method: string, params?: Record<string, unknown>, timeoutMs?: number) => call<T>(c.sock, method, params, { timeoutMs: timeoutMs ?? c.timeoutMs ?? 30_000 })
const quoted = (s: string) => `“${s}”`

/** a meeting by its id, or by the start of it as `list` shows it (when only one meeting starts that way) */
async function meetingId(c: Ctx, given: string): Promise<string> {
  if (given.length >= 36) return given
  // an empty or very short id (an empty variable in a script) must never pick a meeting: `rm` cannot be undone
  if (given.length < 4) throw new UsageError(t('Give at least 4 characters of the id, as kefir list shows it'))
  const hits = (await ask<Meeting[]>(c, 'list', { limit: 1000 })).filter((m) => m.id.startsWith(given))
  if (hits.length > 1) throw new UsageError(t('More than one meeting starts with {id}; give more of it', { id: given }))
  if (!hits.length) throw new Error(t('No such meeting'))
  return hits[0].id
}

/** kefird is not running: said once, with what to do */
const notRunning = () => t('kefird is not running. Start it with: kefir daemon start')

const COMMANDS: Record<string, Command> = {
  start: {
    options: { title: { type: 'string' }, mic: { type: 'string' } },
    async run(c) {
      need(c, 0, 'kefir start [--title "Daily"] [--mic <id>]')
      const m = await ask<{ id: string; title: string; startedAt: number }>(c, 'start', { title: c.values.title, mic: c.values.mic })
      print(c, m, `${t('Recording {title}', { title: quoted(m.title) })}  [${shortId(m.id)}]\n${t('Stop it with: kefir stop')}`)
      return 0
    },
  },
  stop: {
    async run(c) {
      need(c, 0, 'kefir stop')
      const m = await ask<{ id: string; title: string; startedAt: number; endedAt: number | null }>(c, 'stop')
      print(c, m, `${t('Stopped {title}', { title: quoted(m.title) })}  [${shortId(m.id)}]\n${t('The transcript and notes are being written: kefir status shows how it goes, then kefir show {id}', { id: shortId(m.id) })}`)
      return 0
    },
  },
  status: {
    options: { watch: { type: 'boolean' } },
    async run(c) {
      need(c, 0, 'kefir status [--watch]')
      const installed = !!installation(packageRoot())
      if (!c.values.watch) {
        const s = await ask<Status>(c, 'status')
        print(c, s, statusText(s, Date.now(), installed))
        return 0
      }
      // until Ctrl+C: the screen redrawn each second, or one JSON line each second
      let stopped = false
      process.once('SIGINT', () => { stopped = true })
      while (!stopped) {
        const s = await ask<Status>(c, 'status')
        if (c.json) c.io.out(JSON.stringify(s))
        else c.io.out(c.io.tty ? `\x1b[H\x1b[2J${statusText(s, Date.now(), installed)}` : `${statusText(s, Date.now(), installed)}\n`)
        for (let i = 0; i < 10 && !stopped; i++) await sleep(100)
      }
      return 0
    },
  },
  list: {
    options: { limit: { type: 'string' }, search: { type: 'string' } },
    async run(c) {
      need(c, 0, 'kefir list [--limit 20] [--search "budget"]')
      const limit = c.values.limit === undefined ? 20 : Number(c.values.limit)
      if (!Number.isInteger(limit) || limit < 1) throw new UsageError(t('--limit is a whole number from 1'))
      const meetings = await ask<Meeting[]>(c, 'list', { limit, search: c.values.search })
      print(c, meetings, listText(meetings))
      return 0
    },
  },
  show: {
    options: { notes: { type: 'boolean' }, transcript: { type: 'boolean' } },
    async run(c) {
      need(c, 1, 'kefir show <id> [--notes|--transcript]')
      if (c.values.notes && c.values.transcript) throw new UsageError(t('Use --notes or --transcript, not both'))
      const only = c.values.notes ? 'notes' : c.values.transcript ? 'transcript' : undefined
      const s = await ask<Shown>(c, 'show', { id: await meetingId(c, c.args[0]) })
      if (c.json) { print(c, only === 'notes' ? { meeting: s.meeting, notes: s.notes } : only === 'transcript' ? { meeting: s.meeting, segments: s.segments } : s, null); return 0 }
      const note = pendingNote(s.meeting)
      if (note) c.io.err(note)
      const text = showText(s, only)
      if (text.trim()) c.io.out(text.trimEnd())
      else c.io.err(only === 'transcript' ? t('This meeting has no transcript.') : t('No notes yet.'))
      return 0
    },
  },
  export: {
    options: { format: { type: 'string' }, output: { type: 'string', short: 'o' } },
    async run(c) {
      need(c, 1, 'kefir export <id> --format md|json|txt [-o file]')
      const format = (c.values.format ?? 'md') as string
      if (format !== 'md' && format !== 'json' && format !== 'txt') throw new UsageError(t('--format is md, json or txt'))
      const s = await ask<Shown>(c, 'show', { id: await meetingId(c, c.args[0]) })
      const text = exportText(format, s)
      const file = c.values.output as string | undefined
      if (!file) {
        if (c.json) print(c, { id: s.meeting.id, format, content: text }, null)
        else c.io.out(text.trimEnd())
        return 0
      }
      const path = resolve(file), tmp = `${path}.${process.pid}.kefir-tmp`
      // written whole and renamed into place: a failed write never leaves half a file where an older export was
      try { writeFileSync(tmp, text); renameSync(tmp, path) } catch (e) { rmSync(tmp, { force: true }); throw e }
      const note = pendingNote(s.meeting)
      if (note && !c.json) c.io.err(note)
      print(c, { id: s.meeting.id, format, path }, t('Exported to {path}', { path }))
      return 0
    },
  },
  rm: {
    async run(c) {
      need(c, 1, 'kefir rm <id>')
      const id = await meetingId(c, c.args[0])
      await ask(c, 'delete', { id })
      print(c, { id, deleted: true }, t('Deleted {id}', { id: shortId(id) }))
      return 0
    },
  },
  devices: {
    async run(c) {
      need(c, 0, 'kefir devices')
      const v = await ask<MicsView>(c, 'devices')
      print(c, v, devicesText(v))
      return 0
    },
  },
  config: {
    async run(c) {
      const [action, key, value] = c.args
      if (action === 'get' && c.args.length <= 2) {
        const r = await ask<Record<string, string>>(c, 'config.get', key === undefined ? undefined : { key })
        print(c, r, key === undefined ? configText(r) : r[key])
        return 0
      }
      if (action === 'set' && c.args.length === 3) {
        const r = await ask<Record<string, string>>(c, 'config.set', { key, value })
        print(c, r, t('{key} is now {value}', { key, value: r[key] }))
        return 0
      }
      throw new UsageError(t('Usage: {usage}', { usage: 'kefir config get [key] | kefir config set <key> <value>' }))
    },
  },
  backup: {
    async run(c) {
      const [action, file] = c.args
      if (c.args.length !== 2 || (action !== 'export' && action !== 'import')) throw new UsageError(t('Usage: {usage}', { usage: 'kefir backup export <file.zip> | kefir backup import <file.zip>' }))
      const path = resolve(file)
      // a big library takes a while to zip or read
      if (action === 'export') {
        const r = await ask<{ meetings: number }>(c, 'backup.export', { path }, 60 * 60_000)
        print(c, { path, ...r }, t('Backup saved to {path}. Meetings: {count}', { path, count: r.meetings }))
      } else {
        const r = await ask<{ added: number; skipped: number }>(c, 'backup.import', { path }, 60 * 60_000)
        print(c, { path, ...r }, t('Backup imported. Added: {added}. Already here: {skipped}', r))
      }
      return 0
    },
  },
  daemon: {
    options: { lines: { type: 'string', short: 'n' } },
    async run(c) {
      const [action] = c.args
      const usage = 'kefir daemon start|stop|status|logs|install|uninstall'
      if (c.args.length !== 1) throw new UsageError(t('Usage: {usage}', { usage }))
      const script = join(__dirname, 'kefird.js')
      switch (action) {
        case 'start': {
          const r = await startDaemon({ profile: c.profile, script })
          print(c, { running: true, ...r }, r.already ? t('kefird is already running (pid {pid})', { pid: String(r.pid) }) : t('kefird is running (pid {pid})', { pid: String(r.pid) }))
          return 0
        }
        case 'stop': {
          const was = await stopDaemon(c.profile)
          print(c, { stopped: was }, was ? t('kefird stopped') : t('kefird was not running'))
          return 0
        }
        case 'status': {
          let s: Status | null = null, stopping = false
          try { s = await status(c.profile) } catch (e) { if (isStopping(e)) stopping = true; else throw e }
          const service = installedService()
          const info = { running: !!s, stopping, pid: s?.pid ?? null, version: s?.version ?? null, profile: c.profile, socket: c.sock, log: logFile(c.profile), service }
          print(c, info, [
            s ? t('kefird {version} is running (pid {pid})', { version: s.version, pid: String(s.pid) }) : stopping ? t('kefird is stopping') : t('kefird is not running'),
            `${t('Profile')}: ${c.profile}`, `${t('Log')}: ${info.log}`,
            `${t('Service')}: ${service ?? t('not installed (kefir daemon install)')}`,
          ].join('\n'))
          return s ? 0 : 2
        }
        case 'logs': {
          const n = c.values.lines === undefined ? 100 : Number(c.values.lines)
          if (!Number.isInteger(n) || n < 1) throw new UsageError(t('-n is a whole number from 1'))
          let text: string
          // kefird.out.log has what a kefird that died before opening its log said
          const file = [logFile(c.profile), outLog(c.profile)].find((f) => existsSync(f))
          try { text = readFileSync(file ?? logFile(c.profile), 'utf8') } catch { throw new Error(t('No log yet ({file})', { file: logFile(c.profile) })) }
          const lines = text.trimEnd().split('\n').slice(-n)
          print(c, { file: file ?? logFile(c.profile), lines }, lines.join('\n'))
          return 0
        }
        case 'install': {
          // one started by hand gives way to the service's
          const wasRunning = await stopDaemon(c.profile)
          let file: string
          try { file = install({ node: process.execPath, script, env: serviceEnv() }, { logDir: join(c.profile, 'logs') }) } catch (e) {
            // nothing half done: no service file left for `daemon start` to trip on, and kefird back as it was
            try { uninstall() } catch { /* uninstall removes the file even when launchctl or systemctl fail */ }
            if (wasRunning) await startDaemon({ profile: c.profile, script, service: () => false })
            throw new Error(t('Could not install the service: {error}', { error: (e as Error).message.trim().split('\n').pop() ?? '' }))
          }
          const r = await startDaemon({ profile: c.profile, script, service: () => true })
          print(c, { file, pid: r.pid }, t('kefird is installed as a service ({file}) and running (pid {pid})', { file, pid: String(r.pid) }))
          return 0
        }
        case 'uninstall': {
          const file = uninstall()
          print(c, { file }, file ? t("kefird's service is removed ({file})", { file }) : t('kefird was not installed as a service'))
          return 0
        }
        default: throw new UsageError(t('Usage: {usage}', { usage }))
      }
    },
  },
  update: {
    options: { check: { type: 'boolean' }, to: { type: 'string' } },
    async run(c) {
      need(c, 0, 'kefir update [--check | --to <version>]')
      const to = typeof c.values.to === 'string' ? c.values.to.replace(/^v/, '') : undefined
      if (to !== undefined && (c.values.check || !isVersion(to))) throw new UsageError(t('Usage: {usage}', { usage: 'kefir update [--check | --to <version>]' }))
      if (!c.values.check) return installUpdate(c, to)
      const asked = Date.now()
      const u = await ask<{ current: string; latest: string | null; available: boolean; url: string | null; checkedAt: number | null }>(c, 'update.check')
      // kefird keeps the last answer when GitHub can't be reached: an old one is no answer to this question
      if (!u.checkedAt || u.checkedAt < asked) throw new Error(t('Could not reach GitHub to look for a newer Kefir (kefir daemon logs says why)'))
      if (!u.available) { print(c, u, t('Kefir {current} is the newest version', { current: u.current })); return 0 }
      print(c, u, `${t('Kefir {latest} is out (this is {current})', { latest: u.latest!, current: u.current })}${u.url ? `\n${u.url}` : ''}${installation(packageRoot()) ? `\n${t('Install it with: kefir update')}` : ''}`)
      return 0
    },
  },
  doctor: {
    async run(c) {
      need(c, 0, 'kefir doctor')
      const { checks, running } = await doctor(c)
      print(c, { running, checks }, doctorText(checks))
      return !running ? 2 : checks.some((x) => x.ok === false) ? 1 : 0
    },
  },
}

const ACCESS: Record<Access, () => string> = { granted: () => t('allowed'), denied: () => t('denied'), unknown: () => t('not asked yet'), restricted: () => t('managed by your organisation'), asked: () => t('not asked yet') }

/** what Kefir needs, checked: Node, the profile, kefird, the helpers, the Mac's permissions, a microphone, the models */
async function doctor(c: Ctx): Promise<{ checks: Check[]; running: boolean }> {
  const checks: Check[] = []
  const node = Number(process.versions.node.split('.')[0])
  checks.push({ ok: node >= 24, what: 'Node.js', detail: process.versions.node, ...(node >= 24 ? {} : { fix: t('Kefir needs Node.js 24 or later') }) })
  let mode: number | undefined
  try { mode = statSync(c.profile).mode & 0o777 } catch { /* not made yet */ }
  checks.push(mode === undefined ? { ok: 'warn', what: t('Profile'), detail: c.profile, fix: t('kefird makes it the first time it starts') }
    : { ok: mode === 0o700, what: t('Profile'), detail: `${c.profile} (${mode.toString(8)})`, ...(mode === 0o700 ? {} : { fix: t('Only you should reach it: chmod 700 "{path}"', { path: c.profile }) }) })
  let s: Status | null = null, stopping = false
  try { s = await status(c.profile) } catch (e) { if (isStopping(e)) stopping = true; else throw e }
  if (!s) {
    checks.push({ ok: false, what: 'kefird', detail: stopping ? t('kefird is stopping') : t('not running'), fix: t('Start it with: kefir daemon start. If it does not start, its log says why: kefir daemon logs') })
    return { checks, running: false }
  }
  checks.push(s.version === VERSION ? { ok: true, what: 'kefird', detail: `${s.version} · pid ${s.pid}${s.fake ? ` · ${t('fake mode')}` : ''}` }
    : { ok: 'warn', what: 'kefird', detail: `${s.version} · pid ${s.pid}`, fix: t('kefird {daemon} and kefir {cli} differ: restart kefird (kefir daemon stop, then kefir daemon start)', { daemon: s.version, cli: VERSION }) })
  const d = await ask<{ helpers: Array<{ name: string; path: string; required: boolean; ok: boolean }>; permissions: Record<'mic' | 'systemAudio', Access> | null }>(c, 'doctor')
  for (const h of d.helpers) {
    checks.push(h.ok ? { ok: true, what: h.name, detail: h.path }
      : { ok: h.required ? false : 'warn', what: h.name, detail: t('missing ({path})', { path: h.path }), fix: h.required ? t('Kefir cannot record or transcribe without it: install Kefir again') : t('Only needed for the languages Parakeet does not cover') })
  }
  if (d.permissions) {
    const panes = { mic: t('Microphone'), systemAudio: t('Screen & System Audio Recording') } as const
    for (const kind of ['mic', 'systemAudio'] as const) {
      const a = d.permissions[kind]
      checks.push({
        ok: a === 'granted' ? true : a === 'unknown' ? 'warn' : false, what: kind === 'mic' ? t('Microphone access') : t('Call audio access'), detail: ACCESS[a](),
        ...(a === 'granted' ? {} : { fix: a === 'unknown'
          ? t('macOS asks the first time Kefir records')
          : t('Allow it in System Settings → Privacy & Security → {pane}, for the app that runs kefird (your terminal, or node as a service): open "{url}"', { pane: panes[kind], url: SETTINGS_URL[kind] }) }),
      })
    }
  }
  let mics = -1
  try { mics = (await ask<MicsView>(c, 'devices')).devices.length } catch { /* below */ }
  checks.push({ ok: mics > 0, what: t('Microphones'), detail: mics < 0 ? t('could not list them') : String(mics), ...(mics > 0 ? {} : { fix: process.platform === 'linux' ? t('Is PipeWire (or PulseAudio) running, with a microphone?') : t('Connect a microphone, or check the permission above') }) })
  const m = s.models
  checks.push({ ok: m.phase === 'error' ? false : m.phase === 'downloading' || m.phase === 'checking' ? 'warn' : true, what: t('Models'),
    detail: m.phase === 'idle' ? t('not downloaded yet; they download at the first recording') : m.phase === 'error' ? m.message ?? '?' : m.phase === 'downloading' ? t('downloading ({percent})', { percent: percent(m.fraction) }) : m.phase,
    ...(m.phase === 'error' ? { fix: t('They are tried again by themselves, and at the next kefir start. Check the network and the free disk space') } : {}) })
  if (s.voices.phase === 'failed') checks.push({ ok: 'warn', what: t('Voice model'), detail: t('the download failed; it is tried again by itself') })
  checks.push({ ok: true, what: 'Socket', detail: c.sock })
  checks.push({ ok: true, what: t('Log'), detail: logFile(c.profile) })
  return { checks, running: true }
}

/** app/out/kefir/kefir.js: a package's root is three folders up (the repo's, in a build from the repo) */
const packageRoot = () => resolve(__dirname, '..', '..', '..')

/**
 * `kefir update`: the newest release, in place of this one when install.sh installed it (update.ts); with `to`, that
 * version, newer or older (a beta, or back to a release). Nothing changes until the new version is downloaded, checked
 * and runs; then `current` moves to it and kefird is started again on it (its service rewritten for it, when installed
 * as one). Not during a recording: stopping kefird would end it. Before going back to an older version, kefird makes a
 * backup of the meetings (an older version may not read what a newer one wrote).
 */
async function installUpdate(c: Ctx, to?: string): Promise<number> {
  const root = packageRoot()
  const here = installation(root)
  if (!here) throw new Error(t('This Kefir was not installed with install.sh, so kefir update cannot replace it: update it the way you installed it'))
  const found = await readRelease({ url: to ? `${releasesUrl()}/tags/v${to}` : `${releasesUrl()}/latest`, target: here.built.target })
  if (to && (!found || found.version !== to)) throw new Error(t('Kefir {version} is not published on GitHub', { version: to }))
  if (to ? found!.version === VERSION : !found || !newer(found.version, VERSION)) {
    print(c, { current: VERSION, latest: found?.version ?? null, installed: false }, to ? t('Kefir {current} is the version in use', { current: VERSION }) : t('Kefir {current} is the newest version', { current: VERSION }))
    return 0
  }
  const release = packageOf(found!, here.built.target)
  const back = newer(VERSION, release.version)
  // kefird as its service runs it: that profile and those helpers, even from a shell set up otherwise
  const service = installedService()
  if (service) {
    // the service's environment in place of the shell's (a variable the service was installed without is left out too)
    for (const k of SERVICE_ENV) delete process.env[k]
    Object.assign(process.env, serviceFileEnv(service))
  }
  const profile = service ? userDataDir() : c.profile
  const recording = async () => {
    let s: Status | null = null
    try { s = await status(profile) } catch (e) { if (!isStopping(e)) throw e }
    if (s?.recording) throw new Error(t('A meeting is being recorded. Stop it first (kefir stop), then update'))
  }
  await recording()
  const say = (s: string) => { if (!c.json) c.io.err(s) }
  say(t('Downloading Kefir {version}...', { version: release.version }))
  // a folder of its own, so another kefir update at the same time can't remove what this one downloads
  const downloads = mkdtempSync(join(here.home, '.download-'))
  let dest: string
  try {
    const archive = await fetchPackage({ release, target: here.built.target, dir: downloads })
    dest = unpack(archive, join(here.home, 'versions'), { version: release.version, target: here.built.target })
  } finally { rmSync(downloads, { recursive: true, force: true }) }
  const kefir = join(dest, 'bin', 'kefir')
  const exec = promisify(execFile)
  // the new one runs here before anything changes
  let said: string | undefined
  try { said = (JSON.parse((await exec(kefir, ['--version', '--json'], { timeout: 60_000 })).stdout) as { version?: string }).version } catch { /* below */ }
  // and nobody started a recording while it downloaded
  try {
    if (said !== release.version) throw new Error(t('Kefir {version} does not run on this computer; nothing was changed', { version: release.version }))
    await recording()
  } catch (e) { rmSync(dest, { recursive: true, force: true }); throw e }
  // going back: the meetings saved first, by this kefird (started for it if it was not running)
  let backup: string | null = null, startedForBackup = false
  if (back) {
    try {
      startedForBackup = !(await startDaemon({ profile, script: join(__dirname, 'kefird.js') })).already
      backup = join(here.home, 'backups', `kefir-${VERSION}-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`)
      mkdirSync(dirname(backup), { recursive: true })
      say(t('Saving a backup of your meetings before going back to {version}...', { version: release.version }))
      await call(socketFile(profile), 'backup.export', { path: backup }, { timeoutMs: 60 * 60_000 })
    } catch (e) {
      rmSync(dest, { recursive: true, force: true })
      if (startedForBackup) await stopDaemon(profile).catch(() => {})
      throw new Error(t('The backup before going back could not be made ({error}); nothing was changed', { error: (e as Error).message }))
    }
  }
  // kefird started only for the backup is not started again afterwards
  const wasRunning = (await stopDaemon(profile)) && !startedForBackup
  try { switchTo(here.home, release.version) } catch (e) {
    // still on this version: kefird back as it was
    if (wasRunning) await startDaemon({ profile, script: join(__dirname, 'kefird.js') }).catch(() => {})
    throw e
  }
  // kefird again, on the new version (as before: by hand, or as a service, whose file now names the new version's files)
  let restarted: string | null = null
  if (service || wasRunning) {
    const why = (e: unknown) => ((e as { stderr?: string }).stderr || (e as Error).message).trim().split('\n').pop() ?? ''
    try { await exec(kefir, ['daemon', service ? 'install' : 'start'], { timeout: 120_000 }) } catch (e) {
      const error = why(e)
      restarted = t('kefird could not be started again ({error}): kefir daemon start', { error })
      // a service that could not be installed again is removed (daemon install leaves nothing half done): kefird runs
      // by hand meanwhile, so calls are still noticed, until kefir daemon install works
      if (service) {
        restarted = t('kefird could not be installed again as a service ({error}): kefir daemon install', { error })
        try { await exec(kefir, ['daemon', 'start'], { timeout: 120_000 }) } catch (e2) { restarted += `\n${t('kefird could not be started again ({error}): kefir daemon start', { error: why(e2) })}` }
      }
    }
  }
  // the version before stays, for going back; one that cannot be removed now is removed by the next update
  try { prune(here.home, [release.version, basename(root)]) } catch { /* not needed to run */ }
  print(c, { current: release.version, previous: VERSION, installed: true, ...(backup ? { backup } : {}), daemon: restarted ? 'failed' : service ? 'service' : wasRunning ? 'started' : 'not running' },
    [t('Kefir {latest} is installed (it was {current})', { latest: release.version, current: VERSION }), ...(release.page ? [release.page] : []),
      ...(backup ? [t('Backup of your meetings from {current}: {file}', { current: VERSION, file: backup })] : []), ...(restarted ? [restarted] : [])].join('\n'))
  return restarted ? 1 : 0
}

/** the models Kefir downloads, from the catalog in this build, with their licences (`kefir --version`) */
export function modelNotices(): Array<{ name: string; license: string; attribution?: string }> {
  // the catalog is Yogurt's, so its credits say "Yogurt downloads converted weights": Kefir downloads the same files
  const one = (m: { name: string; license: string; attribution?: string }) => ({ name: m.name, license: m.license, ...(m.attribution ? { attribution: m.attribution.replace(/\bYogurt\b/g, 'Kefir') } : {}) })
  return [...catalog.models.map(one), ...catalog.asr.map(one), one(catalog.parakeet), one(catalog.voices), one(catalog.embedding)]
}

function versionText(): string {
  const models = modelNotices().map((m) => `  ${m.name}: ${m.license === 'Gemma' ? t('Gemma Terms of Use') : m.license}${m.attribution ? `\n    ${m.attribution}` : ''}`)
  return [`kefir ${VERSION}`, '', t("What Kefir adds is MIT licensed with the Commons Clause; Yogurt's code, which it is based on, stays MIT."), t('The models it downloads keep their own licences:'), ...models, '', t('Full credits: THIRD_PARTY_NOTICES.md')].join('\n')
}

export function helpText(): string {
  const rows: Array<[string, string]> = [
    ['start [--title "Daily"] [--mic <id>]', t('start recording')],
    ['stop', t('stop; the transcript and notes are written next')],
    ['status [--watch]', t('what kefird is doing, with downloads and meetings being processed')],
    [t('list [--limit 20] [--search "budget"]'), t('the meetings, newest first')],
    ['show <id> [--notes|--transcript]', t('a meeting with its notes and transcript')],
    [t('export <id> --format md|json|txt [-o file]'), t('a meeting to a file, or to the screen')],
    ['rm <id>', t('delete a meeting and its recording')],
    ['devices', t('the microphones')],
    [t('config get|set <key> [value]'), t('detect off|notify|auto, mic <id>|auto, spoken <language>, speakers on|off')],
    [t('backup export|import <file.zip>'), t("a backup in Yogurt's format")],
    ['daemon start|stop|status|logs', t('kefird, the background service')],
    ['daemon install|uninstall', t('kefird at login (launchd on macOS, systemd --user on Linux)')],
    ['update [--check]', t('look for a newer Kefir and install it')],
    [t('update --to <version>'), t('install that version, such as a beta, or go back to one (after a backup)')],
    ['doctor', t('permissions, helpers, models and socket')],
    ['--version', t('the version and the models’ licences')],
  ]
  const width = Math.max(...rows.map(([u]) => u.length))
  return [
    t('kefir: record, transcribe and summarize meetings from the terminal'), '', `${t('Usage')}:`,
    ...rows.map(([u, d]) => `  kefir ${u.padEnd(width)}  ${d}`), '',
    t('Every command takes --json. <id> can be the start of it that kefir list shows.'),
    t('Exit codes: 0 done, 1 error, 2 kefird is not running.'),
  ].join('\n')
}

const realIo: Io = { out: (s) => process.stdout.write(s.endsWith('\n') ? s : `${s}\n`), err: (s) => process.stderr.write(`${s}\n`), tty: !!process.stdout.isTTY }

/** runs one command line; returns the exit code */
export async function run(argv: string[], o: { io?: Io; profile?: string; languages?: string[]; timeoutMs?: number } = {}): Promise<number> {
  const io = o.io ?? realIo
  useLanguage(cliLanguage(o.languages ?? systemLanguages()))
  const json = argv.includes('--json')
  const fail = (code: number, message: string) => {
    io.err(json ? JSON.stringify({ error: { message, code } }) : message)
    return code
  }
  const name = argv.find((a) => !a.startsWith('-'))
  try {
    if (argv.includes('--version') || argv.includes('-V')) {
      if (json) io.out(JSON.stringify({ version: VERSION, models: modelNotices() }, null, 2)); else io.out(versionText())
      return 0
    }
    if (!name || name === 'help' || argv.includes('--help') || argv.includes('-h')) {
      if (json) io.out(JSON.stringify({ version: VERSION, commands: Object.keys(COMMANDS) }, null, 2)); else io.out(helpText())
      return name || argv.length ? 0 : 1
    }
    const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
    if (!command) throw new UsageError(t('Unknown command: {name}. See kefir help', { name }))
    const rest = argv.slice(argv.indexOf(name) + 1).concat(argv.slice(0, argv.indexOf(name)))
    let parsed: { values: Record<string, string | boolean | undefined>; positionals: string[] }
    try {
      parsed = parseArgs({ args: rest, options: { ...command.options, json: { type: 'boolean' } }, allowPositionals: true, strict: true }) as typeof parsed
    } catch (e) { throw new UsageError((e as Error).message) }
    const profile = o.profile ?? userDataDir()
    return await command.run({ args: parsed.positionals, values: parsed.values, json, profile, sock: socketFile(profile), io, timeoutMs: o.timeoutMs })
  } catch (e) {
    if (e instanceof NoDaemonError) return fail(2, notRunning())
    if (e instanceof DaemonTimeoutError) return fail(2, t('kefird did not answer in time. If it stays like this, stop it with kefir daemon stop and start it again'))
    if (isStopping(e)) return fail(2, t('kefird is stopping. Try again once it has stopped (kefir daemon status)'))
    if (e instanceof DaemonError) return fail(1, t(e.message))
    if (e instanceof UsageError) return fail(1, e.message)
    return fail(1, e instanceof Error ? t(e.message) : String(e))
  }
}
