import { closeSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs'
import { join } from 'node:path'

/** the profile's lock: the pid of the kefird that owns the profile */
export const lockFile = (profile: string) => join(profile, 'kefird.pid')

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

/**
 * One kefird per profile: two would record into the same database and fight over the socket. The lock is a file made
 * with O_EXCL holding the owner's pid. One whose process is gone is stale and taken over. One whose pid is alive but
 * whose daemon does not answer on the socket (that pid went to another program after a crash or a restart) is stale
 * too, once it is older than graceMs (a daemon that is still starting has not opened its socket yet).
 */
export async function lockProfile(profile: string, o: { answers(): Promise<boolean>; graceMs?: number; settleMs?: number }): Promise<{ release(): void } | { heldBy: number }> {
  const file = lockFile(profile)
  const owner = () => { try { return Number(readFileSync(file, 'utf8').trim()) } catch { return NaN } }
  let tookOver = false
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, 'wx', 0o600)
      writeSync(fd, String(process.pid))
      closeSync(fd)
      // two daemons that found the same stale lock can each remove it and make their own, one after the other: the
      // later one's stands, so after a takeover look again a moment later and give way if it is not ours any more
      if (tookOver) {
        await new Promise((r) => setTimeout(r, o.settleMs ?? 250))
        const now = owner()
        if (now !== process.pid) return { heldBy: now }
      }
      return { release: () => { if (owner() === process.pid) rmSync(file, { force: true }) } }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    let pid = NaN, age = Infinity
    try { pid = Number(readFileSync(file, 'utf8').trim()); age = Date.now() - statSync(file).mtimeMs } catch { /* removed meanwhile: try again */ continue }
    const held = Number.isInteger(pid) && pid > 0 && pid !== process.pid && alive(pid)
    if (held && (age < (o.graceMs ?? 10_000) || await o.answers())) return { heldBy: pid }
    console.warn(`kefird: taking over a stale lock (pid ${pid || 'unknown'})`)
    rmSync(file, { force: true })
    tookOver = true
  }
  throw new Error(`could not lock the profile (${file})`)
}
