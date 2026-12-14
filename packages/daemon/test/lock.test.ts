import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { lockFile, lockProfile } from '../src/lock'

const dirs: string[] = []
const profile = () => { const d = mkdtempSync(join(tmpdir(), 'kefir-lock-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
/** a live process that is not this one, as another kefird would be */
const other = () => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'])
const aged = (file: string) => utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))

describe('the profile lock', () => {
  // two daemons on one profile would record into the same database and fight over the socket
  it('is taken with this pid, and refused while another live daemon answers', async () => {
    const p = profile()
    const proc = other()
    try {
      writeFileSync(lockFile(p), String(proc.pid))
      aged(lockFile(p))
      expect(await lockProfile(p, { answers: async () => true })).toEqual({ heldBy: proc.pid })
    } finally { proc.kill() }
  })
  it("waits for a daemon that is starting, even before it answers (its lock is fresh)", async () => {
    const p = profile()
    const proc = other()
    try {
      writeFileSync(lockFile(p), String(proc.pid))
      expect(await lockProfile(p, { answers: async () => false })).toEqual({ heldBy: proc.pid })
    } finally { proc.kill() }
  })
  it('takes over a lock whose process is gone (a crash), so a restarted service can start', async () => {
    const p = profile()
    writeFileSync(lockFile(p), '999999999')
    const lock = await lockProfile(p, { answers: async () => false })
    expect('release' in lock).toBe(true)
    expect(readFileSync(lockFile(p), 'utf8')).toBe(String(process.pid))
  })
  it("takes over an old lock whose pid lives on in another program (it doesn't answer on the socket)", async () => {
    const p = profile()
    const proc = other()
    try {
      writeFileSync(lockFile(p), String(proc.pid))
      aged(lockFile(p))
      expect('release' in await lockProfile(p, { answers: async () => false })).toBe(true)
    } finally { proc.kill() }
  })
  it('gives way when another daemon took over the same stale lock right after it (both started at once)', async () => {
    const p = profile()
    writeFileSync(lockFile(p), '999999999')
    // the other daemon removes this one's fresh lock and writes its own a moment later
    setTimeout(() => writeFileSync(lockFile(p), '424242'), 20)
    expect(await lockProfile(p, { answers: async () => false, settleMs: 100 })).toEqual({ heldBy: 424242 })
  })
  it('waits while another daemon is taking over the same stale lock, then gives way to the lock it published', async () => {
    // the other daemon holds the takeover token: whatever this one found stale may already be replaced. Without the
    // token this one removed the stale lock at once and kept its own, and the other's then replaced it: two daemons
    const p = profile()
    const proc = other()
    try {
      writeFileSync(lockFile(p), '999999999')
      writeFileSync(join(p, 'kefird.takeover'), String(proc.pid))
      setTimeout(() => { rmSync(lockFile(p)); writeFileSync(lockFile(p), String(proc.pid)); rmSync(join(p, 'kefird.takeover')) }, 150)
      expect(await lockProfile(p, { answers: async () => false, settleMs: 20 })).toEqual({ heldBy: proc.pid })
      expect(readFileSync(lockFile(p), 'utf8')).toBe(String(proc.pid))
    } finally { proc.kill() }
  })
  it('clears a takeover token left by a daemon that died while taking over', async () => {
    const p = profile()
    writeFileSync(lockFile(p), '999999999')
    writeFileSync(join(p, 'kefird.takeover'), '999999999')
    aged(join(p, 'kefird.takeover'))
    expect('release' in await lockProfile(p, { answers: async () => false, settleMs: 20 })).toBe(true)
    expect(readFileSync(lockFile(p), 'utf8')).toBe(String(process.pid))
    expect(existsSync(join(p, 'kefird.takeover'))).toBe(false)
  })
  it('lets exactly one of several daemons started at once on a stale lock through (each its own process)', async () => {
    const p = profile()
    writeFileSync(lockFile(p), '999999999')
    const src = pathToFileURL(join(__dirname, '../src/lock.ts')).href
    const script = `const { lockProfile } = await import(${JSON.stringify(src)})
      const r = await lockProfile(${JSON.stringify(p)}, { answers: async () => false })
      console.log('release' in r ? 'mine' : 'held ' + r.heldBy)
      setTimeout(() => {}, 3000)`
    const procs = Array.from({ length: 6 }, () => spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] }))
    try {
      const said = await Promise.all(procs.map((c) => new Promise<string>((ok) => {
        let out = ''
        c.stdout.on('data', (b) => { out += b; if (out.includes('\n')) ok(out.trim()) })
      })))
      const winners = procs.filter((_, i) => said[i] === 'mine')
      expect(winners).toHaveLength(1)
      expect(readFileSync(lockFile(p), 'utf8')).toBe(String(winners[0].pid))
      expect(said.filter((s) => s.startsWith('held '))).toHaveLength(5)
    } finally { for (const c of procs) c.kill() }
  }, 20_000)
  it('is removed on release, but only when it is still ours', async () => {
    const p = profile()
    const lock = await lockProfile(p, { answers: async () => false })
    if (!('release' in lock)) throw new Error('not locked')
    writeFileSync(lockFile(p), '12345')
    lock.release()
    expect(existsSync(lockFile(p))).toBe(true)
    writeFileSync(lockFile(p), String(process.pid))
    lock.release()
    expect(existsSync(lockFile(p))).toBe(false)
  })
})
