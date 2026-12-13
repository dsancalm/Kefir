/**
 * Kefir phase 4, end to end: the built CLI (out/kefir/kefir.js) drives a real kefird in fake mode, as a person would from
 * the terminal. Run by Kefir CI on Linux and macOS:
 *   pnpm -C app exec vite build -c kefir.vite.config.ts && node app/out/kefir/e2e-cli.js
 * It checks the exit codes (2 without kefird), kefir daemon start|status|stop (stop waits until kefird has gone, so a
 * start right after it works), start, stop and show with the transcript and notes, list and search, export in the
 * three formats, config, devices, doctor, backup, rm, Spanish output and --version. Exits 0 when every check passes.
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const failures: string[] = []
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what) }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const cli = join(__dirname, 'kefir.js')

const profile = mkdtempSync(join(tmpdir(), 'kefir-cli-e2e-'))
const files = mkdtempSync(join(tmpdir(), 'kefir-cli-out-'))
const env = { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: profile, KEFIR_LANGUAGES: 'en-US', KEFIR_NO_UPDATE_CHECK: '1' }

type Run = { code: number; out: string; err: string }
function kefir(args: string[], lang?: string): Promise<Run> {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { env: lang ? { ...env, KEFIR_LANGUAGES: lang } : env, timeout: 120_000 }, (err, out, errOut) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out, err: errOut })
    })
  })
}
const json = async <T>(args: string[]): Promise<T> => {
  const r = await kefir([...args, '--json'])
  if (r.code !== 0) throw new Error(`kefir ${args.join(' ')} exited ${r.code}: ${r.err}`)
  return JSON.parse(r.out) as T
}
const until = async <T>(ms: number, what: string, get: () => Promise<T>, done: (v: T) => boolean): Promise<T> => {
  const end = Date.now() + ms
  for (;;) {
    const v = await get()
    if (done(v)) return v
    if (Date.now() > end) throw new Error(`${what}: not after ${ms / 1000} s (last: ${JSON.stringify(v).slice(0, 400)})`)
    await sleep(300)
  }
}
/** the process is there; a zombie (a sandbox whose init does not reap the orphaned kefird) counts as gone */
const alive = (pid: number) => {
  try { process.kill(pid, 0) } catch { return false }
  try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.[0] !== 'Z' } catch { return true }
}

type Status = { pid: number; recording: { id: string } | null; models: { phase: string } }
type Shown = { meeting: { id: string; state: string }; notes: { enhanced: string | null }; segments: Array<{ track: string; text: string }> }

async function main() {
  console.log(`profile: ${profile}`)
  // without kefird: exit 2, and the same as JSON
  let r = await kefir(['status'])
  check(r.code === 2 && r.err.includes('kefir daemon start'), 'without kefird, status exits 2 and says how to start it')
  r = await kefir(['list', '--json'])
  check(r.code === 2 && JSON.parse(r.err).error.code === 2, 'without kefird, --json gives the error as JSON')
  check((await kefir(['daemon', 'status'])).code === 2, 'daemon status exits 2 while kefird is not running')

  r = await kefir(['daemon', 'start'])
  check(r.code === 0 && /kefird is running \(pid \d+\)/.test(r.out), `daemon start starts kefird (${r.out.trim()})`)
  check((await kefir(['daemon', 'start'])).out.includes('already running'), 'daemon start again: already running')
  const first = await json<Status>(['status'])
  check((await kefir(['daemon', 'status'])).code === 0, 'daemon status exits 0 while it runs')

  check((await kefir(['start', '--mic', 'a\nb'])).code === 1, 'start refuses a mic id kefird would not take (exit 1)')
  const started = await json<{ id: string }>(['start', '--title', 'Launch plan'])
  check((await json<Status>(['status'])).recording?.id === started.id, 'start: kefir status shows it recording')
  r = await kefir(['start'])
  check(r.code === 1 && r.err.includes('Already recording'), 'a second start exits 1: already recording')
  // the fixtures play in real time (16.5 s); the models download meanwhile
  await sleep(17_000)
  check((await json<Status>(['status'])).models.phase === 'ready', 'the models downloaded at the first recording')
  r = await kefir(['stop'])
  check(r.code === 0 && r.out.includes('Stopped “Launch plan”') && r.out.includes(`kefir show ${started.id.slice(0, 8)}`), 'stop: stopped, and says how to see the meeting')

  const shown = await until(90_000, 'the transcript and notes', () => json<Shown>(['show', started.id]), (s) => s.meeting.state === 'done' && !!s.notes.enhanced?.trim())
  check(shown.segments.some((l) => l.track === 'me' && /launch plan/i.test(l.text)), 'show --json: the transcript has what the mic heard')
  r = await kefir(['show', started.id.slice(0, 8)])
  check(r.code === 0 && r.out.startsWith('# Launch plan') && r.out.includes('## Transcript') && r.out.includes('**You** (0:00)'), 'show <short id>: the meeting with its notes and transcript')
  r = await kefir(['show', started.id, '--notes'])
  check(r.code === 0 && r.out.trim() === shown.notes.enhanced!.trim(), 'show --notes: only the notes')
  r = await kefir(['show', started.id, '--transcript'])
  check(r.code === 0 && /goes live on Tuesday/.test(r.out) && !r.out.includes('# Launch plan'), 'show --transcript: only the transcript')
  check((await kefir(['show', '00000000'])).code === 1, 'show of a meeting that is not there exits 1')

  check((await kefir(['list'])).out.includes(started.id.slice(0, 8)), 'list has the meeting')
  check((await json<Array<{ id: string }>>(['list', '--search', 'draft'])).some((m) => m.id === started.id), 'list --search finds it by its transcript')

  for (const format of ['md', 'txt', 'json'] as const) {
    const file = join(files, `meeting.${format}`)
    r = await kefir(['export', started.id, '--format', format, '-o', file])
    const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
    const ok = format === 'json' ? JSON.parse(text).meeting.id === started.id : format === 'md' ? text.startsWith('# Launch plan') && text.includes('## Transcript') : text.startsWith('Launch plan') && !text.includes('**')
    check(r.code === 0 && ok, `export --format ${format} -o writes the file`)
  }

  check((await json<Record<string, string>>(['config', 'get'])).detect === 'notify', 'config get: detect is notify by default')
  check((await json<Record<string, string>>(['config', 'set', 'detect', 'off'])).detect === 'off', 'config set detect off')
  check((await kefir(['config', 'set', 'detect', 'loud'])).code === 1, 'config set refuses a value it does not know (exit 1)')
  check((await json<{ devices: unknown[] }>(['devices'])).devices.length > 0, 'devices lists the microphones')
  r = await kefir(['doctor', '--json'])
  const doctor = JSON.parse(r.out) as { running: boolean; checks: Array<{ what: string; ok: unknown }> }
  check(r.code !== 2 && doctor.running && doctor.checks.some((c) => c.what === 'kefird' && c.ok === true), `doctor checks kefird and the rest (exit ${r.code})`)

  const zip = join(files, 'backup.zip')
  r = await kefir(['backup', 'export', zip])
  check(r.code === 0 && readFileSync(zip).subarray(0, 2).toString() === 'PK', 'backup export writes a zip')

  // Spanish when the computer is
  r = await kefir(['status'], 'es-ES')
  check(r.code === 0 && r.out.includes('Modelos: listos') && r.out.includes('No se está grabando'), 'status in Spanish when the computer is in Spanish')
  r = await kefir(['export', started.id], 'es-ES')
  check(r.out.includes('## Transcripción') && r.out.includes('**Tú** (0:00)'), 'export in Spanish: Yogurt’s Spanish headings and names')
  r = await kefir(['--version'])
  check(r.code === 0 && r.out.includes('Parakeet TDT 0.6B v3: CC-BY-4.0') && r.out.includes('TitaNet Large: CC-BY-4.0'), '--version lists the models’ licences')

  r = await kefir(['rm', started.id])
  check(r.code === 0 && (await kefir(['show', started.id])).code === 1, 'rm deletes the meeting')

  // stop waits until kefird has gone, so a start right after it gets a new one (not one that leaves)
  r = await kefir(['daemon', 'stop'])
  check(r.code === 0 && !alive(first.pid) && !existsSync(join(profile, 'kefir.sock')) && !existsSync(join(profile, 'kefird.pid')), 'daemon stop returns once kefird has exited and let go of the socket and the lock')
  r = await kefir(['daemon', 'start'])
  const second = await json<Status>(['status'])
  check(r.code === 0 && !r.out.includes('already') && second.pid !== first.pid, 'daemon start right after stop starts a new kefird')
  check((await kefir(['daemon', 'logs', '-n', '5'])).out.split('\n').filter(Boolean).length === 5, 'daemon logs shows the last lines of the log')
  await kefir(['daemon', 'stop'])
  check((await kefir(['status'])).code === 2, 'after daemon stop, status exits 2 again')
}

main().catch((e) => { console.error(e); failures.push(String(e)) }).finally(async () => {
  // never leave a kefird behind
  await kefir(['daemon', 'stop'])
  rmSync(profile, { recursive: true, force: true }); rmSync(files, { recursive: true, force: true })
  console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed')
  process.exit(failures.length ? 1 : 0)
})
