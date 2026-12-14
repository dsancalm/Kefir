import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * `kefir daemon install|uninstall`: kefird as a service of the user's session, started at login and again if it crashes
 * (launchd on a Mac, systemd --user on Linux). It can always be run by hand instead (`kefir daemon start`).
 */
export const LABEL = 'io.github.dsancalm.kefir.daemon'
export const UNIT = 'kefir.service'

/**
 * what to run: this Node with kefird's script, and the environment it needs (KEFIR_RESOURCES and the like). On a Mac,
 * launcher is Kefir.app's program when the package has it (macLauncher): it runs node and kefird as its child, so macOS
 * asks for the microphone and the call's sound for Kefir instead of node (packages/release/macos/launcher.c)
 */
export type Launch = { node: string; script: string; env: Record<string, string>; launcher?: string }

/** Kefir.app's program in the package kefird's script comes from (<package>/app/out/kefir/kefird.js), on a Mac */
export function macLauncher(script: string, o: { platform?: string; exists?: (f: string) => boolean } = {}): string | undefined {
  if ((o.platform ?? process.platform) !== 'darwin') return undefined
  const file = join(dirname(script), '..', '..', '..', 'Kefir.app', 'Contents', 'MacOS', 'Kefir')
  return (o.exists ?? existsSync)(file) ? file : undefined
}
/** what the service passes on from this environment, so it runs with the same profile and helpers as by hand */
export const SERVICE_ENV = ['KEFIR_RESOURCES', 'KEFIR_MODELS_DIR', 'KEFIR_USER_DATA', 'XDG_DATA_HOME']
export const serviceEnv = (env: NodeJS.ProcessEnv = process.env): Record<string, string> => Object.fromEntries(SERVICE_ENV.flatMap((k) => (env[k] ? [[k, env[k]!]] : [])))

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * The LaunchAgent: at login, and again after a crash (not after a clean exit). What reaches its output (a crash before
 * kefird's own log is open) goes to kefird.out.log in the profile's logs.
 */
export function launchdPlist(l: Launch, logDir: string): string {
  // kefird writes its own log, which rotates (logs/kefird.log); a copy on stdout would grow kefird.out.log for ever
  const env = Object.entries({ ...l.env, KEFIR_LOG_STDOUT: '0' })
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${[...(l.launcher ? [l.launcher] : []), l.node, l.script].map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env.map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`).join('\n')}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
  <!-- a clean stop saves the recording first: kefird gives it up to 30 s -->
  <key>ExitTimeOut</key><integer>60</integer>
  <key>StandardOutPath</key><string>${xml(join(logDir, 'kefird.out.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(join(logDir, 'kefird.out.log'))}</string>
</dict>
</plist>
`
}

/** systemd quotes: % doubled (its specifiers), a word with spaces or quotes in "", with \\ and \" escaped */
const sd = (raw: string) => { const s = raw.replace(/%/g, '%%'); return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` }
/** a word of ExecStart=, where systemd also expands $ (even in quotes; not in Environment=) */
const exec = (raw: string) => sd(raw.replace(/\$/g, '$$$$'))

/** the user unit: started with the session, again after a crash; SIGTERM stops it cleanly (kefird saves the recording) */
export function systemdUnit(l: Launch): string {
  return `[Unit]
Description=Kefir meeting recorder (kefird)
After=pipewire.service pipewire-pulse.service

[Service]
Type=simple
ExecStart=${exec(l.node)} ${exec(l.script)}
${Object.entries(l.env).map(([k, v]) => `Environment=${sd(`${k}=${v}`)}`).join('\n')}
Restart=on-failure
RestartSec=5
KillSignal=SIGTERM
# SIGTERM to kefird alone: it stops the recorder itself, so the end of the recording is saved (the rest get SIGKILL only
# if they are still there after the timeout)
KillMode=mixed
TimeoutStopSec=60

[Install]
WantedBy=default.target
`
}

export const plistPath = (home = homedir()) => join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`)
export const unitPath = (env: NodeJS.ProcessEnv = process.env, home = homedir()) => join(env.XDG_CONFIG_HOME || join(home, '.config'), 'systemd', 'user', UNIT)

export type Run = (cmd: string, args: string[]) => void
const realRun: Run = (cmd, args) => { execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }) }

/** writes the service file and starts it; installing again replaces it (a new Node or a moved Kefir) */
export function install(l: Launch, o: { logDir: string; platform?: string; run?: Run; uid?: number; home?: string; env?: NodeJS.ProcessEnv }): string {
  const platform = o.platform ?? process.platform, run = o.run ?? realRun
  if (platform === 'darwin') {
    const file = plistPath(o.home)
    const domain = `gui/${o.uid ?? userInfo().uid}`
    // an older one is unloaded first, or bootstrap refuses
    if (existsSync(file)) try { run('launchctl', ['bootout', `${domain}/${LABEL}`]) } catch { /* not loaded */ }
    mkdirSync(dirname(file), { recursive: true })
    // launchd does not make the folder of its output file
    mkdirSync(o.logDir, { recursive: true })
    writeFileSync(file, launchdPlist(l, o.logDir))
    run('launchctl', ['bootstrap', domain, file])
    return file
  }
  if (platform === 'linux') {
    const file = unitPath(o.env, o.home)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, systemdUnit(l))
    run('systemctl', ['--user', 'daemon-reload'])
    run('systemctl', ['--user', 'enable', UNIT])
    // started now; one already running is restarted, so a changed unit takes effect
    run('systemctl', ['--user', 'restart', UNIT])
    return file
  }
  throw new Error(`Kefir runs as a service on macOS and Linux only (this is ${platform})`)
}

/** stops the service and removes its file; nothing to remove is fine */
export function uninstall(o: { platform?: string; run?: Run; uid?: number; home?: string; env?: NodeJS.ProcessEnv } = {}): string | null {
  const platform = o.platform ?? process.platform, run = o.run ?? realRun
  if (platform === 'darwin') {
    const file = plistPath(o.home)
    try { run('launchctl', ['bootout', `gui/${o.uid ?? userInfo().uid}/${LABEL}`]) } catch { /* not loaded */ }
    if (!existsSync(file)) return null
    rmSync(file, { force: true })
    return file
  }
  if (platform === 'linux') {
    const file = unitPath(o.env, o.home)
    try { run('systemctl', ['--user', 'disable', '--now', UNIT]) } catch { /* not enabled */ }
    if (!existsSync(file)) return null
    rmSync(file, { force: true })
    try { run('systemctl', ['--user', 'daemon-reload']) } catch { /* no user session: the file is gone anyway */ }
    return file
  }
  throw new Error(`Kefir runs as a service on macOS and Linux only (this is ${platform})`)
}

const unxml = (s: string) => s.replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&')
/** a word sd() wrote, read back */
const unsd = (w: string) => (w.startsWith('"') && w.endsWith('"') ? w.slice(1, -1).replace(/\\(["\\])/g, '$1') : w).replace(/%%/g, '%')

/**
 * The environment (SERVICE_ENV only) the installed service runs kefird with, read back from its file: `kefir update`
 * installs the service again with it, so kefird keeps its profile and helpers whatever the shell the update runs in.
 */
export function serviceFileEnv(file: string): Record<string, string> {
  let text: string
  try { text = readFileSync(file, 'utf8') } catch { return {} }
  const pairs: Array<[string, string]> = file.endsWith('.plist')
    ? [...(/<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(text)?.[1] ?? '').matchAll(/<key>([^<]*)<\/key><string>([^<]*)<\/string>/g)].map((m) => [unxml(m[1]), unxml(m[2])])
    : text.split('\n').filter((l) => l.startsWith('Environment=')).map((l) => { const kv = unsd(l.slice('Environment='.length)); const i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1)] })
  return Object.fromEntries(pairs.filter(([k]) => SERVICE_ENV.includes(k)))
}

/** the service file, when kefird is installed as a service here */
export function installedService(o: { platform?: string; home?: string; env?: NodeJS.ProcessEnv } = {}): string | null {
  const platform = o.platform ?? process.platform
  const file = platform === 'darwin' ? plistPath(o.home) : platform === 'linux' ? unitPath(o.env, o.home) : null
  return file && existsSync(file) ? file : null
}

/**
 * `kefir daemon start` when kefird is installed as a service: the service manager starts it, so it stays the one that
 * watches it (a clean `kefir daemon stop` leaves it stopped: neither launchd nor systemd restarts a clean exit).
 * False when it is not installed.
 */
export function startService(o: { platform?: string; run?: Run; uid?: number; home?: string; env?: NodeJS.ProcessEnv } = {}): boolean {
  const platform = o.platform ?? process.platform, run = o.run ?? realRun
  const file = installedService(o)
  if (!file) return false
  if (platform === 'linux') { run('systemctl', ['--user', 'start', UNIT]); return true }
  const domain = `gui/${o.uid ?? userInfo().uid}`
  // loaded at login (RunAtLoad); kickstart fails when it is not loaded, and bootstrap loads and starts it then
  try { run('launchctl', ['kickstart', `${domain}/${LABEL}`]) } catch { run('launchctl', ['bootstrap', domain, file]) }
  return true
}
