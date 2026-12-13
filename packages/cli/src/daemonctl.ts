/**
 * `kefir daemon start|stop`: kefird in the background, by hand or through its service. Waits are real: start returns
 * once kefird answers, stop once the process has gone, so a start right after a stop never meets a kefird still
 * saving its recording (that one answers only ping, and a kefird started meanwhile leaves).
 */
import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { call, DaemonError, NoDaemonError } from '../../daemon/src/client'
import { lockFile } from '../../daemon/src/lock'
import { answers } from '../../daemon/src/rpc'
import { startService } from '../../daemon/src/service'
import { logFile, socketFile } from '../../daemon/src/config'
import type { Status } from './format'
import { t } from './i18n'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** kefird refused because it is on its way out (it still answers ping while it saves the recording) */
export const isStopping = (e: unknown) => e instanceof DaemonError && (e.data as { stopping?: unknown } | undefined)?.stopping === true
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }
const lockPid = (profile: string) => { try { return Number(readFileSync(lockFile(profile), 'utf8').trim()) } catch { return NaN } }

/** kefird's status, or null when nothing answers; throws while it stops */
export async function status(profile: string): Promise<Status | null> {
  try { return await call<Status>(socketFile(profile), 'status', undefined, { timeoutMs: 10_000 }) } catch (e) {
    if (e instanceof NoDaemonError) return null
    throw e
  }
}

/** until the kefird that held the profile has gone: its process ended, or the lock is no longer its */
async function gone(profile: string, pid: number, ms: number): Promise<void> {
  const end = Date.now() + ms
  for (;;) {
    if (Number.isInteger(pid) && pid > 0 ? !alive(pid) || lockPid(profile) !== pid : !(await answers(socketFile(profile)))) return
    if (Date.now() > end) throw new Error(t('kefird (pid {pid}) did not stop in {seconds} s', { pid: String(pid), seconds: ms / 1000 }))
    await sleep(150)
  }
}

/** kefird saves the recording for up to 30 s when it stops (daemon.ts); this waits a little longer */
const STOP_WAIT_MS = 75_000

/**
 * Starts kefird unless it is running: through its service when installed, else as a background process of its own,
 * whose output (only a crash before its log is open) goes to logs/kefird.out.log, as under launchd.
 */
export async function startDaemon(o: { profile: string; script: string; env?: NodeJS.ProcessEnv; service?: () => boolean }): Promise<{ already: boolean; pid: number; service: boolean }> {
  const sock = socketFile(o.profile)
  if (await answers(sock)) {
    try {
      const s = await status(o.profile)
      if (s) return { already: true, pid: s.pid, service: false }
    } catch (e) {
      if (!isStopping(e)) throw e
      await gone(o.profile, lockPid(o.profile), STOP_WAIT_MS)
    }
  }
  const service = (o.service ?? startService)()
  let exited: number | null | undefined
  if (!service) {
    const logs = join(o.profile, 'logs')
    mkdirSync(logs, { recursive: true })
    const out = openSync(join(logs, 'kefird.out.log'), 'a')
    const child = spawn(process.execPath, [o.script], { detached: true, stdio: ['ignore', out, out], env: { ...(o.env ?? process.env), KEFIR_LOG_STDOUT: '0' } })
    closeSync(out)
    child.on('exit', (code) => { exited = code })
    child.unref()
  }
  const end = Date.now() + 60_000
  for (;;) {
    try {
      const s = await status(o.profile)
      if (s) return { already: exited === 0, pid: s.pid, service }
    } catch (e) { if (!isStopping(e)) throw e }
    if (exited !== undefined && exited !== 0) throw new Error(t('kefird exited with {code}; its log says why: {file}', { code: String(exited), file: logFile(o.profile) }))
    if (Date.now() > end) throw new Error(t('kefird did not start in {seconds} s; its log says why: {file}', { seconds: 60, file: logFile(o.profile) }))
    await sleep(200)
  }
}

/** Stops kefird and waits until it has gone. false when it was not running */
export async function stopDaemon(profile: string): Promise<boolean> {
  const pid = lockPid(profile)
  try { await call(socketFile(profile), 'shutdown', undefined, { timeoutMs: 10_000 }) } catch (e) {
    if (e instanceof NoDaemonError) return false
    // already stopping: wait for it all the same
    if (!isStopping(e)) throw e
  }
  await gone(profile, pid, STOP_WAIT_MS)
  return true
}
