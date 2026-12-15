import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { install, LABEL, launchdPlist, macLauncher, plistPath, serviceFileEnv, startService, systemdUnit, uninstall, unitPath } from '../src/service'

const dirs: string[] = []
const home = () => { const d = mkdtempSync(join(tmpdir(), 'kefir-svc-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const launch = { node: '/opt/kefir/node/bin/node', script: '/opt/kefir/app/out/kefir/kefird.js', env: { KEFIR_RESOURCES: '/opt/kefir/resources' } }

describe('the launchd agent (macOS)', () => {
  const plist = launchdPlist(launch, '/Users/dioni/.kefir/logs')
  it('runs this Node with kefird and its environment, at login', () => {
    expect(plist).toContain(`<key>Label</key><string>${LABEL}</string>`)
    expect(plist).toMatch(/<array>\s*<string>\/opt\/kefir\/node\/bin\/node<\/string>\s*<string>\/opt\/kefir\/app\/out\/kefir\/kefird.js<\/string>\s*<\/array>/)
    expect(plist).toContain('<key>KEFIR_RESOURCES</key><string>/opt/kefir/resources</string>')
    expect(plist).toContain('<key>RunAtLoad</key><true/>')
  })
  it('starts it again after a crash but not after a clean stop (an already running daemon leaves with 0)', () => {
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<dict><key>SuccessfulExit<\/key><false\/><\/dict>/)
  })
  it('writes the log only to its own rotating file, and gives a clean stop the time to save the recording', () => {
    expect(plist).toContain('<key>KEFIR_LOG_STDOUT</key><string>0</string>')
    expect(plist).toContain('<key>ExitTimeOut</key><integer>60</integer>')
  })
  // run by Kefir.app's program, macOS asks for the microphone for Kefir: node from nodejs.org, run straight, was refused
  // the microphone without being asked (its hardened runtime lacks the audio-input entitlement)
  it("runs node and kefird under Kefir.app's program when there is one", () => {
    const withApp = launchdPlist({ ...launch, launcher: '/opt/kefir/Kefir.app/Contents/MacOS/Kefir' }, '/l')
    expect(withApp).toMatch(/<array>\s*<string>\/opt\/kefir\/Kefir.app\/Contents\/MacOS\/Kefir<\/string>\s*<string>\/opt\/kefir\/node\/bin\/node<\/string>\s*<string>\/opt\/kefir\/app\/out\/kefir\/kefird.js<\/string>\s*<\/array>/)
  })
  it("finds Kefir.app in kefird's package on a Mac only, and only when it is there", () => {
    const script = '/u/.kefir/versions/0.1.1/app/out/kefir/kefird.js', app = '/u/.kefir/versions/0.1.1/Kefir.app/Contents/MacOS/Kefir'
    expect(macLauncher(script, { platform: 'darwin', exists: (f) => f === app })).toBe(app)
    // a build from the repository has none: node runs kefird as before
    expect(macLauncher(script, { platform: 'darwin', exists: () => false })).toBeUndefined()
    expect(macLauncher(script, { platform: 'linux', exists: () => true })).toBeUndefined()
  })
  it('escapes XML in paths', () => {
    expect(launchdPlist({ ...launch, script: '/a&b/<k>.js' }, '/l')).toContain('<string>/a&amp;b/&lt;k&gt;.js</string>')
  })
  it('install writes the agent and bootstraps it in the GUI session; uninstall boots it out and removes it', () => {
    const h = home(), ran: string[] = []
    const run = (cmd: string, args: string[]) => { ran.push([cmd, ...args].join(' ')) }
    const file = install(launch, { logDir: join(h, 'logs'), platform: 'darwin', run, uid: 501, home: h })
    expect(file).toBe(plistPath(h))
    expect(readFileSync(file, 'utf8')).toContain(LABEL)
    // launchd won't create the folder of its output file
    expect(existsSync(join(h, 'logs'))).toBe(true)
    expect(ran).toEqual([`launchctl bootstrap gui/501 ${file}`])
    ran.length = 0
    // again: the loaded one is booted out first, or bootstrap refuses
    install(launch, { logDir: join(h, 'logs'), platform: 'darwin', run, uid: 501, home: h })
    expect(ran).toEqual([`launchctl bootout gui/501/${LABEL}`, `launchctl bootstrap gui/501 ${file}`])
    expect(uninstall({ platform: 'darwin', run, uid: 501, home: h })).toBe(file)
    expect(existsSync(file)).toBe(false)
    expect(uninstall({ platform: 'darwin', run: () => { throw new Error('not loaded') }, uid: 501, home: h })).toBeNull()
  })
})

describe('the systemd user unit (Linux)', () => {
  it('runs kefird, restarts it after a failure and stops it with SIGTERM (kefird saves the recording)', () => {
    const unit = systemdUnit(launch)
    expect(unit).toContain('ExecStart=/opt/kefir/node/bin/node /opt/kefir/app/out/kefir/kefird.js')
    expect(unit).toContain('Environment=KEFIR_RESOURCES=/opt/kefir/resources')
    expect(unit).toContain('Restart=on-failure')
    expect(unit).toContain('KillSignal=SIGTERM')
    // SIGTERM to kefird only: the recorder gets kefird's own stop, so the end of the recording is saved
    expect(unit).toContain('KillMode=mixed')
    expect(unit).toContain('WantedBy=default.target')
  })
  it('quotes paths with spaces and doubles % everywhere and $ in ExecStart (which systemd expands there, even in quotes)', () => {
    const unit = systemdUnit({ node: '/home/a b/node', script: '/k/100%/$HOME/kefird.js', env: { XDG_DATA_HOME: '/home/a b/data', KEFIR_RESOURCES: '/opt/a$b' } })
    expect(unit).toContain('ExecStart="/home/a b/node" "/k/100%%/$$HOME/kefird.js"')
    // Environment= takes $ as it is: doubled, the daemon would get a wrong path
    expect(unit).toContain('Environment="KEFIR_RESOURCES=/opt/a$b"')
    expect(unit).toContain('Environment="XDG_DATA_HOME=/home/a b/data"')
  })
  it('install writes the unit where systemd --user reads it, enables and (re)starts it; uninstall undoes it', () => {
    const h = home(), ran: string[] = []
    const run = (cmd: string, args: string[]) => { ran.push([cmd, ...args].join(' ')) }
    const file = install(launch, { logDir: '/l', platform: 'linux', run, home: h, env: {} })
    expect(file).toBe(join(h, '.config', 'systemd', 'user', 'kefir.service'))
    expect(ran).toEqual(['systemctl --user daemon-reload', 'systemctl --user enable kefir.service', 'systemctl --user restart kefir.service'])
    expect(unitPath({ XDG_CONFIG_HOME: '/cfg' }, h)).toBe('/cfg/systemd/user/kefir.service')
    ran.length = 0
    expect(uninstall({ platform: 'linux', run, home: h, env: {} })).toBe(file)
    expect(existsSync(file)).toBe(false)
    expect(ran).toEqual(['systemctl --user disable --now kefir.service', 'systemctl --user daemon-reload'])
  })
  it('says plainly that other systems have no service', () => {
    expect(() => install(launch, { logDir: '/l', platform: 'win32', run: () => {} })).toThrow(/macOS and Linux only/)
  })
})

describe('kefir daemon start with the service installed', () => {
  it('lets the service manager start it, so it keeps watching it; nothing to do when not installed', () => {
    const h = home(), ran: string[] = []
    const run = (cmd: string, args: string[]) => { ran.push([cmd, ...args].join(' ')) }
    expect(startService({ platform: 'linux', run, home: h, env: {} })).toBe(false)
    install(launch, { logDir: '/l', platform: 'linux', run, home: h, env: {} })
    ran.length = 0
    expect(startService({ platform: 'linux', run, home: h, env: {} })).toBe(true)
    expect(ran).toEqual(['systemctl --user start kefir.service'])
  })
  it('on a Mac kickstarts the agent, and loads it when it is not loaded', () => {
    const h = home(), ran: string[] = []
    install(launch, { logDir: join(h, 'logs'), platform: 'darwin', run: () => {}, uid: 501, home: h })
    const run = (cmd: string, args: string[]) => { ran.push([cmd, ...args].join(' ')); if (args[0] === 'kickstart') throw new Error('not loaded') }
    expect(startService({ platform: 'darwin', run, uid: 501, home: h })).toBe(true)
    expect(ran).toEqual([`launchctl kickstart gui/501/${LABEL}`, `launchctl bootstrap gui/501 ${plistPath(h)}`])
  })
})

describe('the environment a service was installed with', () => {
  // kefir update installs the service again with it, so kefird keeps its profile whatever shell the update runs in
  const env = { KEFIR_USER_DATA: '/Users/d i/My "Kefir" 100%/a&b<c>', XDG_DATA_HOME: '/data/$HOME/x\\y', KEFIR_RESOURCES: '/opt/kefir' }
  it('is read back from the launchd agent and the systemd unit as they were written', () => {
    const d = home()
    const plist = join(d, `${LABEL}.plist`), unit = join(d, 'kefir.service')
    writeFileSync(plist, launchdPlist({ ...launch, env }, '/l'))
    writeFileSync(unit, systemdUnit({ ...launch, env }))
    expect(serviceFileEnv(plist)).toEqual(env)
    expect(serviceFileEnv(unit)).toEqual(env)
  })
  it('leaves out what kefird sets for itself, and is empty without a file', () => {
    const d = home(), plist = join(d, `${LABEL}.plist`)
    writeFileSync(plist, launchdPlist({ ...launch, env: {} }, '/l'))
    // KEFIR_LOG_STDOUT is in every agent: install adds it again
    expect(serviceFileEnv(plist)).toEqual({})
    expect(serviceFileEnv(join(d, 'none.service'))).toEqual({})
  })
})

