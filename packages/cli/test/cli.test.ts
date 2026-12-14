import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listen, RpcError, type Handler } from '../../daemon/src/rpc'
import { CONFIG_KEYS, setConfig, socketFile } from '../../daemon/src/config'
import { lockFile } from '../../daemon/src/lock'
import { startDaemon, stopDaemon } from '../src/daemonctl'
import { exportText, listText, showText, statusText, type Shown, type Status } from '../src/format'
import { cliLanguage, t, TABLES, useLanguage } from '../src/i18n'
import { run } from '../src/run'

const dirs: string[] = [], servers: Server[] = []
const profile = () => { const d = mkdtempSync(join(tmpdir(), 'kefir-cli-')); dirs.push(d); return d }
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r))
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  useLanguage('en')
})

/** runs a command line against a profile; what it printed and its exit code */
async function kefir(argv: string[], o: { profile?: string; lang?: string; timeoutMs?: number } = {}) {
  const out: string[] = [], err: string[] = []
  const code = await run(argv, { io: { out: (s) => out.push(s), err: (s) => err.push(s), tty: false }, profile: o.profile ?? profile(), languages: [o.lang ?? 'en-US'], timeoutMs: o.timeoutMs })
  return { code, out: out.join('\n'), err: err.join('\n') }
}
/** a stand-in kefird on the profile's socket, answering with these methods */
async function daemon(methods: Record<string, Handler>) {
  const p = profile()
  servers.push(await listen(socketFile(p), methods))
  return p
}

const meeting = (id: string, o: Partial<Shown['meeting']> = {}): Shown['meeting'] => ({ id, title: 'Launch plan', startedAt: Date.UTC(2026, 11, 13, 9, 30), endedAt: Date.UTC(2026, 11, 13, 9, 42), eventId: null, app: null, attendees: [], state: 'done', language: 'english', titleSource: 'user', ...o })
const shown: Shown = {
  meeting: meeting('a101cae2-6d97-4ed3-8da9-5f2c473ee699'),
  notes: { mine: '', enhanced: '## Launch plan\n- The site goes live on **Tuesday**.', edited: false },
  segments: [
    { id: 1, meetingId: 'a101cae2', track: 'me', startMs: 0, endMs: 4000, text: 'Can we go over the launch plan?', speaker: null },
    { id: 2, meetingId: 'a101cae2', track: 'them', startMs: 5000, endMs: 9000, text: 'Sure, it goes live on Tuesday.', speaker: null },
  ],
}
const status: Status = {
  version: '0.1.0', pid: 4242, profile: '/p', fake: false, recording: null, models: { phase: 'idle' }, voices: { phase: 'waiting' },
  processing: [], detect: { mode: 'notify', offer: null }, update: { current: '0.1.0', latest: null, available: false, url: null },
}

describe('exit codes: 0 done, 1 error, 2 kefird not running (the plan)', () => {
  it('2 when nothing answers on the socket, with what to do; as JSON on stderr with --json', async () => {
    const r = await kefir(['status'])
    expect(r).toMatchObject({ code: 2, out: '' })
    expect(r.err).toContain('kefir daemon start')
    const j = await kefir(['list', '--json'])
    expect(j.code).toBe(2)
    expect(JSON.parse(j.err)).toEqual({ error: { code: 2, message: expect.stringContaining('kefird') } })
  })
  it('2 while kefird is stopping (it answers only ping then): it is not there to do it', async () => {
    const p = await daemon({ status: () => { throw new RpcError('kefird is stopping', 1, { stopping: true }) } })
    expect((await kefir(['status'], { profile: p })).code).toBe(2)
  })
  it('2 when kefird is there but does not answer (hung): it is not available either', async () => {
    const p = await daemon({ status: () => new Promise(() => {}) })
    const r = await kefir(['status'], { profile: p, timeoutMs: 200, lang: 'es-ES' })
    expect(r).toMatchObject({ code: 2, err: expect.stringContaining('kefir daemon stop') })
  })
  it('1 when kefird refuses, with its reason in the CLI language', async () => {
    const p = await daemon({ start: () => { throw new RpcError('Already recording', 1) } })
    expect(await kefir(['start'], { profile: p })).toMatchObject({ code: 1, err: 'Already recording' })
    expect(await kefir(['start'], { profile: p, lang: 'es-ES' })).toMatchObject({ code: 1, err: 'Ya se está grabando' })
  })
  it('1 for a mistake in the command line, before asking kefird', async () => {
    expect((await kefir(['bogus'])).code).toBe(1)
    expect((await kefir(['list', '--nope'])).code).toBe(1)
    expect((await kefir(['show'])).code).toBe(1)
    expect((await kefir(['export', 'x', '--format', 'pdf'])).code).toBe(1)
    expect((await kefir(['list', '--limit', '0'])).code).toBe(1)
    expect((await kefir([])).code).toBe(1)
    expect((await kefir(['help'])).code).toBe(0)
  })
  it('0 and the daemon answer as JSON with --json, wherever the flag is', async () => {
    const p = await daemon({ status: () => status })
    for (const argv of [['status', '--json'], ['--json', 'status']]) {
      const r = await kefir(argv, { profile: p })
      expect(r.code).toBe(0)
      expect(JSON.parse(r.out)).toEqual(status)
    }
  })
})

describe('commands', () => {
  it('start passes the title and mic on; stop says where the transcript and notes will be', async () => {
    const got: unknown[] = []
    const p = await daemon({
      start: (q) => { got.push(q); return { id: 'm1-0000000', title: 'Daily', startedAt: 1 } },
      stop: () => ({ id: 'm1-0000000', title: 'Daily', startedAt: 1, endedAt: 2 }),
    })
    expect((await kefir(['start', '--title', 'Daily', '--mic', 'fake-yeti'], { profile: p })).code).toBe(0)
    expect(got).toEqual([{ title: 'Daily', mic: 'fake-yeti' }])
    expect((await kefir(['stop'], { profile: p })).out).toContain('kefir show m1-00000')
  })
  it('takes a meeting by the start of its id, as list shows it, and refuses one that fits two', async () => {
    const asked: unknown[] = []
    const p = await daemon({
      list: () => [meeting('a101cae2-0000-0000-0000-000000000000'), meeting('a101ffff-0000-0000-0000-000000000000')],
      show: (q) => { asked.push(q.id); return shown },
    })
    expect((await kefir(['show', 'a101c'], { profile: p })).code).toBe(0)
    expect(asked).toEqual(['a101cae2-0000-0000-0000-000000000000'])
    expect((await kefir(['show', 'a101'], { profile: p })).code).toBe(1)
  })
  it('never picks a meeting from an empty or very short id, nor passes on one that fits none (rm cannot be undone)', async () => {
    const deleted: unknown[] = []
    const p = await daemon({ list: () => [meeting('a101cae2-0000-0000-0000-000000000000')], delete: (q) => { deleted.push(q.id); return { deleted: true } } })
    for (const id of ['', 'a', 'a10']) expect((await kefir(['rm', id], { profile: p })).code).toBe(1)
    expect(await kefir(['rm', 'ffff'], { profile: p })).toMatchObject({ code: 1, err: 'No such meeting' })
    expect(deleted).toEqual([])
  })
  it('export writes the file whole, in the format asked', async () => {
    const p = await daemon({ show: () => shown, list: () => [shown.meeting] })
    const file = join(p, 'out.json')
    expect((await kefir(['export', shown.meeting.id, '--format', 'json', '-o', file], { profile: p })).code).toBe(0)
    expect(JSON.parse(readFileSync(file, 'utf8')).meeting.id).toBe(shown.meeting.id)
    expect(readdirSync(p).filter((f) => f.includes('kefir-tmp'))).toEqual([])
  })
  it('update --check does not call an old answer new: no reach to GitHub is an error', async () => {
    const p = await daemon({ 'update.check': () => ({ current: '0.1.0', latest: null, available: false, url: null, checkedAt: 1 }) })
    expect((await kefir(['update', '--check'], { profile: p })).code).toBe(1)
  })
  it('--version names every model it downloads with its licence, and the CC BY credits (the plan)', async () => {
    const r = await kefir(['--version'])
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/Parakeet TDT 0\.6B v3: CC-BY-4\.0\n\s+Parakeet TDT 0\.6B v3 by NVIDIA/)
    expect(r.out).toMatch(/TitaNet Large: CC-BY-4\.0\n\s+TitaNet Large by NVIDIA/)
    expect(r.out).toContain('Whisper large-v3-turbo: MIT')
    // the catalog's credits are Yogurt's, but the program that downloads the converted weights here is Kefir
    expect(r.out).toContain('Kefir downloads converted weights')
    expect(r.out).not.toContain('Yogurt downloads')
  })
})

describe('kefir daemon stop', () => {
  it('returns only once kefird has gone, so a start right after it does not meet one still saving', async () => {
    const p = profile(), sock = socketFile(p)
    // a kefird that takes a while to save after shutdown: answers, then leaves 600 ms later
    const script = join(p, 'slow.mjs')
    writeFileSync(script, `import { createServer } from 'node:net'
import { rmSync } from 'node:fs'
const server = createServer((s) => s.on('data', () => {
  s.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { stopping: true } }) + '\\n')
  setTimeout(() => { server.close(); rmSync(${JSON.stringify(lockFile(p))}, { force: true }); process.exit(0) }, 600)
}))
server.listen(${JSON.stringify(sock)}, () => console.log('ready'))
`)
    const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise((r) => child.stdout!.once('data', r))
    writeFileSync(lockFile(p), String(child.pid))
    const exited = new Promise((r) => child.on('exit', r))
    const t0 = Date.now()
    expect(await stopDaemon(p)).toBe(true)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(550)
    await exited
  })
  it('starts kefird by hand when the service is there but cannot be started (no systemd user session)', async () => {
    const p = profile(), sock = socketFile(p)
    const script = join(p, 'kefird.mjs')
    writeFileSync(script, `import { createServer } from 'node:net'
createServer((s) => s.on('data', () => s.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { pid: process.pid } }) + '\\n'))).listen(${JSON.stringify(sock)})
setTimeout(() => process.exit(0), 5000)
`)
    const r = await startDaemon({ profile: p, script, service: () => { throw new Error('Failed to connect to bus') } })
    expect(r).toMatchObject({ already: false, service: false })
    process.kill(r.pid, 'SIGTERM')
  })
  it('says it was not running when nothing answers', async () => {
    expect(await stopDaemon(profile())).toBe(false)
  })
})

describe('Spanish when the computer is in Spanish, English otherwise (the plan)', () => {
  it('picks the language from the computer', () => {
    expect(cliLanguage(['es-ES'])).toBe('es')
    expect(cliLanguage(['es-MX', 'en-US'])).toBe('es')
    expect(cliLanguage(['en-GB'])).toBe('en')
    // Yogurt has French, the CLI does not: English
    expect(cliLanguage(['fr-FR', 'es-ES'])).toBe('en')
  })
  it('has every text of the CLI in Spanish, with the same blanks', () => {
    const src = join(import.meta.dirname, '../src')
    const texts = readdirSync(src).filter((f) => f.endsWith('.ts')).flatMap((f) => [...readFileSync(join(src, f), 'utf8').matchAll(/\bt\(\s*(?:'((?:\\'|[^'])*)'|"([^"]*)")/g)].map((m) => m[1] !== undefined ? m[1].replace(/\\'/g, "'") : m[2]))
    expect(texts.length).toBeGreaterThan(80)
    const missing = texts.filter((x) => typeof TABLES.es[x] !== 'string')
    expect(missing).toEqual([])
    const blanks = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    for (const x of texts) expect(blanks(TABLES.es[x] as string), x).toEqual(blanks(x))
  })
  it("has kefird's refusals in Spanish too, as the CLI shows them", () => {
    useLanguage('es')
    const daemonSrc = readFileSync(join(import.meta.dirname, '../../daemon/src/daemon.ts'), 'utf8')
    const refusals = daemonSrc.split('\n').filter((l) => l.includes('RpcError(')).flatMap((l) => [...l.matchAll(/'([^'\n]*)'/g)].map((m) => m[1]).filter((x) => /\w+ \w+/.test(x)))
    expect(refusals).toContain('Already recording')
    const p = profile()
    const config = (['detect', 'mic', 'spoken', 'speakers'] as const).map((k) => { const r = setConfig(p, k, k === 'mic' ? '' : 'nonsense'); return r.ok ? '' : r.error })
    for (const x of [...refusals, ...config, `Unknown key; one of ${CONFIG_KEYS.join(', ')}`]) expect(t(x), x).not.toBe(x)
  })
})

describe('what people read', () => {
  it("export md is Yogurt's file in the CLI language, txt the same without Markdown, json everything", () => {
    useLanguage('es')
    const md = exportText('md', shown)
    expect(md).toMatch(/^# Launch plan\n\n13 de diciembre de 2026/)
    expect(md).toContain('## Transcripción')
    expect(md).toContain('**Tú** (0:00)')
    expect(md).not.toContain('Yogurt')
    const txt = exportText('txt', shown)
    expect(txt).not.toMatch(/\*\*|^#/m)
    expect(txt).toContain('Los demás (0:05)')
    expect(JSON.parse(exportText('json', shown)).segments).toHaveLength(2)
  })
  it('show --notes and --transcript print only that part', () => {
    expect(showText(shown, 'notes')).toBe('## Launch plan\n- The site goes live on **Tuesday**.')
    const transcript = showText(shown, 'transcript')
    expect(transcript).toContain('Sure, it goes live on Tuesday.')
    expect(transcript).not.toContain('Launch plan\n-')
  })
  it('status says the models download at the first recording, and how far a download is', () => {
    expect(statusText(status)).toContain('they download at the first recording')
    expect(statusText({ ...status, models: { phase: 'downloading', fraction: 0.42 } })).toContain('downloading (42%)')
    useLanguage('es')
    expect(statusText({ ...status, recording: { id: 'abcdef123', title: 'Daily', startedAt: 0, app: 'Teams' } }, 65_000)).toMatch(/Grabando “Daily” desde las .+ \(1:05\) · Teams {2}\[abcdef12\]/)
  })
  it('status points to kefir update only where it can install the update: a copy installed with install.sh', () => {
    const out = { ...status, update: { current: '0.1.0', latest: '0.2.0', available: true, url: null } }
    expect(statusText(out, Date.now(), true)).toContain('Kefir 0.2.0 is out (this is 0.1.0): kefir update')
    // a build from the repo: kefir update would only refuse, so status names the version and no command
    expect(statusText(out)).toContain('Kefir 0.2.0 is out (this is 0.1.0)')
    expect(statusText(out)).not.toContain('kefir update')
  })
  it('list shows the short id the other commands take', () => {
    expect(listText([shown.meeting])).toMatch(/^a101cae2 {2}.+12 min {2}done {8}Launch plan$/)
  })
})
