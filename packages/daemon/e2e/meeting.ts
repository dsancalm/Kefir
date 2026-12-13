/**
 * Kefir phase 3, end to end: kefird (the built out/kefir/kefird.js) in fake mode records a meeting from start to finish
 * through its socket, as the CLI will. Run by Kefir CI on Linux and macOS:
 *   pnpm -C app exec vite build -c kefir.vite.config.ts && node app/out/kefir/e2e-meeting.js
 * It checks the socket and the profile lock, the models downloading the first time they are needed, start, stop,
 * the transcript and notes after the call, list and search, call detection (notify and auto), a stop by SIGTERM in the
 * middle of a recording and the work carrying on at the next start, a backup exported and imported into another profile,
 * the log file, and the voices worker answering from a plain Node process. Exits 0 when every check passes.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { fork } from 'node:child_process'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { call, DaemonError } from '../src/client'
import { workerEnv } from '../../../app/src/main/voices/process'

const failures: string[] = []
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what) }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async <T>(ms: number, what: string, get: () => Promise<T>, done: (v: T) => boolean): Promise<T> => {
  const end = Date.now() + ms
  for (;;) {
    const v = await get()
    if (done(v)) return v
    if (Date.now() > end) throw new Error(`${what}: not after ${ms / 1000} s (last: ${JSON.stringify(v).slice(0, 400)})`)
    await sleep(200)
  }
}
const kefird = join(__dirname, 'kefird.js')

type Daemon = { proc: ChildProcess; profile: string; sock: string; out: () => string; exit: Promise<number | null> }
async function startDaemon(profile: string): Promise<Daemon> {
  let out = ''
  // the fixtures in English; downloads slow enough to be seen in status
  const proc = spawn(process.execPath, [kefird], { env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: profile, YOGURT_FAKE_STEP_MS: '300', YOGURT_FAKE_CALL_GONE_MS: '1000', KEFIR_LANGUAGES: 'en-US' }, stdio: ['ignore', 'pipe', 'pipe'] })
  proc.stdout!.on('data', (d) => { out += d })
  proc.stderr!.on('data', (d) => { out += d })
  const exit = new Promise<number | null>((resolve) => proc.on('exit', resolve))
  const sock = join(profile, 'kefir.sock')
  await until(30_000, 'kefird ready', async () => out, (o) => o.includes('kefird ready') || proc.exitCode !== null)
  return { proc, profile, sock, out: () => out, exit }
}

type Status = { recording: { id: string; app: string | null } | null; models: { phase: string; fraction?: number }; processing: unknown[]; detect: { mode: string; offer: { app: string | null; started: string | null } | null } }
type Shown = { meeting: { state: string; title: string }; notes: { enhanced?: string | null }; segments: Array<{ track: string; text: string }> }
const finished = (s: Shown) => s.meeting.state === 'done' && !!s.notes.enhanced?.trim()

async function main() {
  const profile = mkdtempSync(join(tmpdir(), 'kefir-e2e-'))
  const other = mkdtempSync(join(tmpdir(), 'kefir-e2e-b-'))
  const backup = join(mkdtempSync(join(tmpdir(), 'kefir-e2e-zip-')), 'backup.zip')
  console.log(`profile: ${profile}`)
  let a = await startDaemon(profile)
  const status = () => call<Status>(a.sock, 'status')

  // the socket and the profile are the person's alone; one daemon per profile
  check((statSync(a.sock).mode & 0o777) === 0o600, `kefir.sock is 0600 (${(statSync(a.sock).mode & 0o777).toString(8)})`)
  check((statSync(profile).mode & 0o777) === 0o700, 'the profile folder is 0700')
  check(readFileSync(join(profile, 'kefird.pid'), 'utf8').trim() === String(a.proc.pid), 'the profile lock holds the daemon pid')
  const second = await startDaemon(profile)
  check(await second.exit === 0 && second.out().includes('already running'), 'a second kefird on the same profile leaves (exit 0) and says it is already running')
  check(await call(a.sock, 'ping') === 'pong', 'the first one still answers')
  try { await call(a.sock, 'nope'); check(false, 'an unknown method is refused') } catch (e) { check(e instanceof DaemonError && e.code === -32601, 'an unknown method is refused (-32601)') }

  // models: none until the first recording needs them
  check((await status()).models.phase === 'idle' && !existsSync(join(profile, 'models')), 'no model is downloaded before the first recording')

  const started = await call<{ id: string }>(a.sock, 'start', { title: 'Launch plan' })
  check((await status()).recording?.id === started.id, 'start: the meeting is recording')
  try { await call(a.sock, 'start'); check(false, 'a second start is refused') } catch (e) { check(e instanceof DaemonError && e.code === 1, 'a second start is refused while recording') }
  // the fixtures play in real time (16.5 s): meanwhile the models download, with their progress in status
  const phases = new Set<string>(), fractions = new Set<number>()
  const recordUntil = Date.now() + 17_000
  while (Date.now() < recordUntil) {
    const s = await status()
    phases.add(s.models.phase)
    if (s.models.phase === 'downloading' && typeof s.models.fraction === 'number') fractions.add(s.models.fraction)
    await sleep(150)
  }
  check(phases.has('downloading') && fractions.size > 1, `status shows the models downloading, with progress (${[...phases].join(' → ')}, ${fractions.size} steps)`)
  check(phases.has('ready'), 'the models are ready')
  const stopped = await call<{ id: string }>(a.sock, 'stop')
  check(stopped.id === started.id, 'stop: the meeting stopped')

  // after the call: the transcript from the recording, then the notes
  const shown = await until(90_000, 'the transcript and notes', () => call<Shown>(a.sock, 'show', { id: started.id }), finished)
  for (const l of shown.segments) console.log(`  [${l.track}] ${l.text}`)
  check(shown.segments.some((l) => l.track === 'me' && /launch plan/i.test(l.text)), 'the transcript has what the mic heard')
  check(shown.segments.some((l) => l.track === 'them' && /goes live on Tuesday/i.test(l.text)), 'the transcript has what the call said')
  check(!!shown.notes.enhanced?.trim(), 'the notes were written')
  const list = await call<Array<{ id: string }>>(a.sock, 'list')
  check(list.some((m) => m.id === started.id), 'list has the meeting')
  // a word that does not read as a date (search takes "Tuesday" for that day)
  const found = await call<Array<{ id: string }>>(a.sock, 'list', { search: 'draft' })
  check(found.some((m) => m.id === started.id), 'list --search finds it by its transcript')

  // call detection: notify offers and starts nothing; auto records the call by itself
  check((await call<Record<string, string>>(a.sock, 'config.get')).detect === 'notify', 'detection is notify by default')
  let view = await call<Status['detect']>(a.sock, 'fake.signals', { micApps: [{ bundleId: 'com.microsoft.teams2', name: 'Microsoft Teams' }] })
  check(view.offer?.app === 'Teams' && view.offer.started === null && !(await status()).recording, 'notify: a Teams call is offered, nothing records')
  // `kefir start` during that call: the recording is the call's, so it stops by itself once the call ends
  const during = await call<{ id: string }>(a.sock, 'start', { title: 'Weekly sync' })
  await call(a.sock, 'fake.signals', { micApps: [{ bundleId: 'com.microsoft.teams2', name: 'Microsoft Teams' }] })
  check((await status()).recording?.app === 'Teams', 'notify: a recording started by hand during a Teams call belongs to that call')
  // Teams lets go of the mic and both tracks have been quiet a minute: the call is over and its recording stops by itself
  const quiet = 120_000
  await call(a.sock, 'fake.signals', { micApps: [], silentMs: quiet })
  await sleep(1_500)
  await call(a.sock, 'fake.signals', { micApps: [], silentMs: quiet })
  check(!(await status()).recording && new RegExp(`CALL stop meeting=${during.id} app=Teams by=call-ended`).test(a.out()), 'a call recording stops by itself once the call has ended (by=call-ended)')
  // a meeting in a room (no call app on the mic) never stops by itself, however quiet: at most it is asked about
  const room = await call<{ id: string }>(a.sock, 'start', { title: 'Room' })
  for (let i = 0; i < 3; i++) { await call(a.sock, 'fake.signals', { micApps: [], silentMs: quiet }); await sleep(700) }
  check((await status()).recording?.id === room.id, 'a room recording does not stop by itself')
  await call(a.sock, 'stop', { id: room.id })
  await call(a.sock, 'fake.signals', { micApps: [] })
  await call(a.sock, 'config.set', { key: 'detect', value: 'auto' })
  view = await call<Status['detect']>(a.sock, 'fake.signals', { micApps: [{ bundleId: 'us.zoom.xos', name: 'zoom.us' }] })
  const auto = (await status()).recording
  check(view.offer?.app === 'Zoom' && !!auto && auto.id === view.offer.started && auto.app === 'Zoom', 'auto: a Zoom call is recorded by itself')
  try { await call(a.sock, 'config.set', { key: 'detect', value: 'loud' }); check(false, 'a wrong detect value is refused') } catch (e) { check(e instanceof DaemonError && e.code === -32602, 'a wrong detect value is refused') }

  // SIGTERM mid-recording: the recording is stopped and saved, the daemon cleans up; the next start finishes the work
  await sleep(6_000)
  a.proc.kill('SIGTERM')
  check(await a.exit === 0, 'SIGTERM: kefird exits 0')
  check(!existsSync(a.sock) && !existsSync(join(profile, 'kefird.pid')), 'SIGTERM: the socket and the lock are removed')
  check(/kefird stopping \(SIGTERM\)[\s\S]*CALL stop meeting=\S+ app=Zoom by=quit[\s\S]*kefird stopped/.test(a.out()), 'SIGTERM: the recording was stopped (by=quit) before exiting')
  // and nothing started on the way out: the stopped meeting waits for the next start, not half transcribed
  const db = new DatabaseSync(join(profile, 'yogurt.db'), { readOnly: true })
  const row = db.prepare('SELECT state, transcription_state FROM meetings WHERE id = ?').get(auto!.id) as { state: string; transcription_state: string | null } | undefined
  db.close()
  check(row?.state === 'stopped' && row.transcription_state !== 'transcribing', `SIGTERM: the meeting is saved as stopped and no transcript was started on the way out (${row?.state}, ${row?.transcription_state})`)
  a = await startDaemon(profile)
  const resumed = await until(90_000, 'the interrupted meeting', () => call<Shown>(a.sock, 'show', { id: auto!.id }), finished)
  check(resumed.segments.length > 0, `after a restart the stopped meeting is transcribed and summarized (${resumed.segments.length} lines)`)

  // backup: Yogurt's zip, into another profile
  const all = await call<Array<{ id: string }>>(a.sock, 'list')
  await call(a.sock, 'backup.export', { path: backup })
  check(existsSync(backup) && readFileSync(backup).subarray(0, 2).toString() === 'PK', 'backup export writes a zip')
  const b = await startDaemon(other)
  const imported = await call<{ added: number }>(b.sock, 'backup.import', { path: backup })
  const copied = await call<Shown>(b.sock, 'show', { id: started.id })
  check(imported.added === all.length && all.length === 4 && copied.notes.enhanced === shown.notes.enhanced && copied.segments.length === shown.segments.length, `backup import brings the meetings into another profile (${imported.added})`)
  await call(b.sock, 'shutdown')
  check(await b.exit === 0, 'shutdown: kefird exits 0')

  // delete
  await call(a.sock, 'delete', { id: auto!.id })
  check(!(await call<Array<{ id: string }>>(a.sock, 'list')).some((m) => m.id === auto!.id) && !existsSync(join(profile, 'meetings', auto!.id)), 'delete removes the meeting and its recording')
  a.proc.kill('SIGTERM')
  await a.exit

  const log = readFileSync(join(profile, 'logs', 'kefird.log'), 'utf8')
  check(log.includes('kefird ready') && log.includes('kefird stopped'), 'logs/kefird.log has the daemon lines')
  // Linux: the notes engine's allocator shim is found outside Electron once the helpers are built (pnpm -C app native)
  if (process.platform === 'linux' && existsSync(join(__dirname, '../../resources/bin/libyogurt-bigalloc.so'))) check(log.includes('big allocations go through'), 'Linux: the notes engine gets the allocator shim')

  // the voices worker runs in a plain Node process: asked with a model that is not there, it answers with an error
  const voices = fork(join(__dirname, 'voices.js'), [], { serialization: 'advanced', env: workerEnv(process.env) })
  voices.send({ embed: true, embedding: join(profile, 'no-such-model.onnx'), clips: [['k', new Float32Array(16_000)]] })
  const reply = await Promise.race([new Promise<{ type?: string; message?: string }>((resolve) => voices.once('message', resolve as never)), sleep(60_000).then(() => ({ type: 'no answer', message: '' }))])
  check(reply.type === 'error', `the voices worker answers from its own Node process (${reply.type}: ${reply.message ?? ''})`)
  voices.kill()

  for (const dir of [profile, other, join(backup, '..')]) rmSync(dir, { recursive: true, force: true })
}

main().then(() => {
  console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed')
  process.exit(failures.length ? 1 : 0)
}, (e) => { console.error(e); process.exit(1) })
