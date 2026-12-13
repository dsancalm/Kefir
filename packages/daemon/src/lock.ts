import { linkSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** the profile's lock: the pid of the kefird that owns the profile */
export const lockFile = (profile: string) => join(profile, 'kefird.pid')

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

/**
 * One kefird per profile: two would record into the same database and fight over the socket. The lock is a file holding
 * the owner's pid, published whole with link() (which fails when the lock is there), so it is never seen half written.
 * One whose process is gone is stale and taken over. One whose pid is alive but whose daemon does not answer on the
 * socket (that pid went to another program after a crash or a restart) is stale too, once it is older than graceMs (a
 * daemon that is still starting has not opened its socket yet). After a takeover it looks again a moment later: two
 * daemons that found the same stale lock can each remove it and publish their own, and the later one's stands.
 */
export async function lockProfile(profile: string, o: { answers(): Promise<boolean>; graceMs?: number; settleMs?: number }): Promise<{ ours(): boolean; release(): void } | { heldBy: number }> {
  const file = lockFile(profile)
  const owner = () => { try { return Number(readFileSync(file, 'utf8').trim()) } catch { return NaN } }
  const mine = join(profile, `.kefird.pid.${process.pid}`)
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
      let pid = NaN, age = Infinity, ino = -1
      try {
        const st = statSync(file)
        pid = Number(readFileSync(file, 'utf8').trim()); age = Date.now() - st.mtimeMs; ino = st.ino
      } catch { /* removed meanwhile: try again */ continue }
      const held = Number.isInteger(pid) && pid > 0 && pid !== process.pid && alive(pid)
      if (held && (age < (o.graceMs ?? 10_000) || await o.answers())) return { heldBy: pid }
      // asking the socket takes a while: another daemon may have taken the lock meanwhile, and that one is not stale
      try { if (statSync(file).ino !== ino) continue } catch { continue }
      console.warn(`kefird: taking over a stale lock (pid ${pid || 'unknown'})`)
      rmSync(file, { force: true })
      tookOver = true
    }
    throw new Error(`could not lock the profile (${file})`)
  } finally { rmSync(mine, { force: true }) }
}
