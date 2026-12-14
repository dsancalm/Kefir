import { linkSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** the profile's lock: the pid of the kefird that owns the profile */
export const lockFile = (profile: string) => join(profile, 'kefird.pid')

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

/** a token left this long is a daemon's that died while taking over (that takes a few milliseconds) */
const TOKEN_STALE_MS = 10_000
/** waits for the takeover token and takes it; false when it stayed taken (the caller looks again) */
async function takeoverToken(token: string): Promise<boolean> {
  const end = Date.now() + 2 * TOKEN_STALE_MS
  for (;;) {
    try { writeFileSync(token, String(process.pid), { flag: 'wx', mode: 0o600 }); return true } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    try { if (Date.now() - statSync(token).mtimeMs > TOKEN_STALE_MS) rmSync(token, { force: true }) } catch { /* gone: take it */ }
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, 20))
  }
}

/**
 * One kefird per profile: two would record into the same database and fight over the socket. The lock is a file holding
 * the owner's pid, published whole with link() (which fails when the lock is there), so it is never seen half written.
 * One whose process is gone is stale and taken over. One whose pid is alive but whose daemon does not answer on the
 * socket (that pid went to another program after a crash or a restart) is stale too, once it is older than graceMs (a
 * daemon that is still starting has not opened its socket yet). A takeover happens under kefird.takeover (made with
 * O_EXCL, so one daemon at a time): the lock is removed only if it is still the very one found stale, so a daemon that
 * was slow between looking and removing never removes the lock another daemon published meanwhile. After a takeover it
 * looks again a moment later, and gives way if another daemon's lock stands.
 */
export async function lockProfile(profile: string, o: { answers(): Promise<boolean>; graceMs?: number; settleMs?: number }): Promise<{ ours(): boolean; release(): void } | { heldBy: number }> {
  const file = lockFile(profile)
  const content = () => { try { return readFileSync(file, 'utf8') } catch { return null } }
  const owner = () => Number(content()?.trim() ?? NaN)
  const mine = join(profile, `.kefird.pid.${process.pid}`)
  const token = join(profile, 'kefird.takeover')
  writeFileSync(mine, String(process.pid), { mode: 0o600 })
  try {
    let tookOver = false
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        linkSync(mine, file)
        if (tookOver) {
          await new Promise((r) => setTimeout(r, o.settleMs ?? 250))
          const now = owner()
          if (now !== process.pid) return { heldBy: now }
        }
        return { ours: () => owner() === process.pid, release: () => { if (owner() === process.pid) rmSync(file, { force: true }) } }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
      let pid = NaN, age = Infinity, ino = -1, mtime = NaN, was: string | null = null
      try {
        const st = statSync(file)
        was = readFileSync(file, 'utf8'); pid = Number(was.trim()); age = Date.now() - st.mtimeMs; ino = st.ino; mtime = st.mtimeMs
      } catch { /* removed meanwhile: try again */ continue }
      const held = Number.isInteger(pid) && pid > 0 && pid !== process.pid && alive(pid)
      if (held && (age < (o.graceMs ?? 10_000) || await o.answers())) return { heldBy: pid }
      // one daemon at a time removes a stale lock; the others wait for it (a token left by a daemon killed right there
      // is cleared after TOKEN_STALE_MS)
      if (!(await takeoverToken(token))) continue
      try {
        // asking the socket takes a while, and a daemon can be paused anywhere: the lock is removed only if it is still
        // the one found stale (the same file, pid and time), never one another daemon published meanwhile
        let same = false
        try { const st = statSync(file); same = st.ino === ino && st.mtimeMs === mtime && content() === was } catch { /* gone */ }
        if (!same) continue
        console.warn(`kefird: taking over a stale lock (pid ${pid || 'unknown'})`)
        rmSync(file, { force: true })
        tookOver = true
        try { linkSync(mine, file) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; continue }
      } finally { try { if (readFileSync(token, 'utf8') === String(process.pid)) rmSync(token, { force: true }) } catch { /* cleared as stale */ } }
      await new Promise((r) => setTimeout(r, o.settleMs ?? 250))
      const now = owner()
      if (now !== process.pid) return { heldBy: now }
      return { ours: () => owner() === process.pid, release: () => { if (owner() === process.pid) rmSync(file, { force: true }) } }
    }
    throw new Error(`could not lock the profile (${file})`)
  } finally { rmSync(mine, { force: true }) }
}
