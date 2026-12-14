#!/usr/bin/env node
// Kefir phase 5, end to end: the package package.mjs made for this computer is installed with install.sh (from a folder
// standing in for the GitHub release) and updated with `kefir update` (from a local server standing in for GitHub's API),
// as a person would. kefird runs from the package in fake mode. Run by Kefir CI on Linux and macOS, and by a release:
//   node packages/release/package.mjs [--partial] && node packages/release/e2e.mjs
// On Linux kefird is also updated as a systemd user service, through a stand-in systemctl that runs the unit's ExecStart.
// Nothing outside a temporary folder is touched (no real service is installed). Exits 0 when every check passes.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const target = process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x64'
const asset = `kefir-${target}.tar.gz`
const archive = join(repo, 'app', 'out', 'release', asset)
const version = JSON.parse(readFileSync(join(repo, 'packages', 'cli', 'package.json'), 'utf8')).version
const OLD = '0.0.9'

const failures = []
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what) }
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

const work = mkdtempSync(join(tmpdir(), 'kefir-release-e2e-'))
const release = join(work, 'release')
mkdirSync(release)
copyFileSync(archive, join(release, asset))
copyFileSync(join(here, 'install.sh'), join(release, 'install.sh'))
const sums = `${sha(archive)}  ${asset}\n`
writeFileSync(join(release, 'SHA256SUMS'), sums)

const home = join(work, 'kefir'), bin = join(work, 'bin'), profile = join(work, 'profile')
const env = { ...process.env, LANG: 'C', LC_ALL: '', LC_MESSAGES: '', KEFIR_HOME: home, KEFIR_BIN_DIR: bin, KEFIR_DOWNLOAD_BASE: `file://${release}`,
  KEFIR_FAKE: '1', KEFIR_USER_DATA: profile, KEFIR_LANGUAGES: 'en-US', KEFIR_NO_UPDATE_CHECK: '1' }
const sh = (cmd, args, extra = {}) => new Promise((resolve) => {
  execFile(cmd, args, { env: { ...env, ...extra }, timeout: 300_000, maxBuffer: 1 << 24 }, (err, out, errOut) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, signal: err?.signal ?? null, out, err: errOut }))
})
const kefir = (args, extra) => sh(join(bin, 'kefir'), args, extra)
const json = async (args, extra) => { const r = await kefir([...args, '--json'], extra); if (r.code !== 0) throw new Error(`kefir ${args.join(' ')} exited ${r.code}: ${r.err}`); return JSON.parse(r.out) }
const current = () => readlinkSync(join(home, 'current'))
/** fake mode plays e2e/fixtures as the mic and the call; a package has no tests in it, so they are added for this check */
const withFixtures = (v) => cpSync(join(repo, 'app', 'e2e', 'fixtures'), join(home, 'versions', v, 'app', 'e2e', 'fixtures'), { recursive: true })

// a stand-in for GitHub's releases API (KEFIR_RELEASES_URL is its base): releases/latest is `served` (this package, with
// the checksums in served.sums), releases/tags/<tag> the ones in `tagged`; each release's files under /download/<tag>/
let served = { tag: `v${version}`, sums }
const tagged = new Map()
const server = createServer((req, res) => {
  const base = `http://127.0.0.1:${server.address().port}`
  const release = (tag) => JSON.stringify({ tag_name: tag, html_url: `${base}/releases/tag/${tag}`, assets: [
    { name: asset, browser_download_url: `${base}/download/${tag}/${asset}` }, { name: 'SHA256SUMS', browser_download_url: `${base}/download/${tag}/SHA256SUMS` }] })
  const tag = /^\/releases\/tags\/([^/]+)$/.exec(req.url)?.[1]
  const [, from, file] = /^\/download\/([^/]+)\/([^/]+)$/.exec(req.url) ?? []
  const files = from === served.tag ? { archive, sums: served.sums } : tagged.get(from)
  res.setHeader('content-type', 'application/json')
  if (req.url === '/releases/latest') res.end(release(served.tag))
  else if (tag && tagged.has(tag)) res.end(release(tag))
  else if (files && file === asset) {
    res.setHeader('content-length', String(statSync(files.archive).size))
    createReadStream(files.archive).pipe(res)
  } else if (files && file === 'SHA256SUMS') res.end(files.sums)
  else { res.statusCode = 404; res.end() }
})

/** a copy of this package's files that says it is version v (the version is in kefir.js, kefird.js and kefir-release.json) */
function relabel(dir, v) {
  for (const f of ['kefir.js', 'kefird.js']) {
    const file = join(dir, 'app', 'out', 'kefir', f), js = readFileSync(file, 'utf8')
    if (!js.includes(`version: "${version}"`)) throw new Error(`${f} has no version: "${version}" to change`)
    writeFileSync(file, js.replace(`version: "${version}"`, `version: "${v}"`))
  }
  writeFileSync(join(dir, 'kefir-release.json'), JSON.stringify({ version: v, target }))
}

async function main() {
  console.log(`work: ${work}`)
  // install.sh: the package, checked, in versions/<version>, current pointing at it, kefir linked in the bin folder
  let r = await sh('sh', [join(release, 'install.sh')])
  check(r.code === 0 && r.out.includes(`Kefir ${version} is installed`), `install.sh installs Kefir ${version} (${r.err.trim() || 'no errors'})`)
  check(current() === join('versions', version) && lstatSync(join(bin, 'kefir')).isSymbolicLink(), 'current points at the version, and kefir is linked through it')
  check(r.out.includes('is not in your PATH'), 'install.sh says how to put the bin folder in PATH')
  check((await json(['--version'])).version === version, `kefir --version says ${version}, run through the link with the Node inside`)
  r = await sh('sh', [join(release, 'install.sh')])
  check(r.code === 0 && r.out.includes('installed already'), 'install.sh again: already installed, kefir update is the way')
  r = await sh('sh', [join(release, 'install.sh')], { LANG: 'es_ES.UTF-8' })
  check(r.out.includes('Kefir ya está instalado'), 'install.sh speaks Spanish when the system does')
  // a damaged download is never installed
  const bad = join(work, 'bad-release')
  cpSync(release, bad, { recursive: true })
  writeFileSync(join(bad, 'SHA256SUMS'), `${'0'.repeat(64)}  ${asset}\n`)
  r = await sh('sh', [join(release, 'install.sh')], { KEFIR_HOME: join(work, 'kefir-bad'), KEFIR_BIN_DIR: join(work, 'bin-bad'), KEFIR_DOWNLOAD_BASE: `file://${bad}` })
  check(r.code === 1 && r.err.includes('damaged') && !existsSync(join(work, 'kefir-bad', 'current')) && !existsSync(join(work, 'bin-bad', 'kefir')), 'install.sh refuses a download whose checksum is wrong, and installs nothing')

  // kefird runs from the package
  withFixtures(version)
  r = await kefir(['daemon', 'start'])
  check(r.code === 0, `kefir daemon start runs kefird from the package (${r.err.trim() || 'ok'})`)
  let s = await json(['status'])
  check(s.version === version && s.fake === true, `kefird ${s.version} answers`)
  if (process.platform === 'darwin') await underKefirApp(s.pid)
  check((await kefir(['daemon', 'stop'])).code === 0, 'kefir daemon stop')

  // an older Kefir, installed the same way: a copy of this one that says it is 0.0.9
  const old = join(home, 'versions', OLD)
  cpSync(join(home, 'versions', version), old, { recursive: true, verbatimSymlinks: true })
  relabel(old, OLD)
  rmSync(join(home, 'current'))
  symlinkSync(join('versions', OLD), join(home, 'current'))
  check((await json(['--version'])).version === OLD, `the older Kefir says ${OLD}`)
  r = await kefir(['daemon', 'start'])
  s = await json(['status'])
  check(s.version === OLD, `kefird ${OLD} is running`)

  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const api = { KEFIR_RELEASES_URL: `http://127.0.0.1:${server.address().port}/releases` }
  // not during a recording: stopping kefird would end it
  await json(['start', '--title', 'Update check'])
  const before = readdirSync(join(home, 'versions')).sort().join(' ')
  r = await kefir(['update'], api)
  check(r.code === 1 && r.err.includes('being recorded') && current() === join('versions', OLD), `kefir update refuses during a recording, and changes nothing (${r.err.trim()})`)
  check(!r.err.includes('Downloading') && readdirSync(join(home, 'versions')).sort().join(' ') === before, 'it says so before downloading anything')
  await json(['stop'])
  // a damaged download changes nothing
  served = { tag: `v${version}`, sums: `${'0'.repeat(64)}  ${asset}\n` }
  r = await kefir(['update'], api)
  check(r.code === 1 && r.err.includes('damaged') && current() === join('versions', OLD), 'kefir update refuses a download whose checksum is wrong, and changes nothing')
  check((await json(['status'])).version === OLD, 'kefird was left running')
  // the update
  served = { tag: `v${version}`, sums }
  r = await kefir(['update'], api)
  check(r.code === 0 && r.out.includes(`Kefir ${version} is installed (it was ${OLD})`), `kefir update installs ${version} (${(r.out + r.err).trim().split('\n').join(' / ')})`)
  check(current() === join('versions', version), 'current points at the new version')
  check((await json(['--version'])).version === version, `kefir --version says ${version}`)
  withFixtures(version)
  s = await json(['status'])
  check(s.version === version, `kefird was started again on ${version} (it is ${s.version})`)
  check(readdirSync(join(home, 'versions')).sort().join(' ') === [OLD, version].sort().join(' '), 'the version before is kept, for going back')
  r = await kefir(['update'], api)
  check(r.code === 0 && r.out.includes(`Kefir ${version} is the newest version`), 'kefir update again: nothing newer')
  // the meeting recorded before the update is still there, under the new version
  const list = await json(['list'])
  check(list.some((m) => m.title === 'Update check'), 'the meeting recorded before the update is in kefir list')
  check((await kefir(['daemon', 'stop'])).code === 0, 'kefir daemon stop')
  if (process.platform === 'linux') await asService(api)
  await toVersion(api)
}

/**
 * On a Mac kefird runs under Kefir.app's program, so macOS asks for the microphone for Kefir (the Node.js from nodejs.org,
 * run straight by launchd, was refused it without being asked: its hardened runtime has no audio-input entitlement).
 * The permission prompt itself can't be seen here; what macOS will ask it for can: kefird's responsible process.
 */
async function underKefirApp(pid) {
  const app = join(home, 'current', 'Kefir.app'), exe = join(app, 'Contents', 'MacOS', 'Kefir')
  const signed = await sh('codesign', ['-dv', app])
  check(existsSync(exe) && signed.err.includes('Identifier=io.github.dsancalm.kefir\n') && !/flags=.*runtime/.test(signed.err), `Kefir.app is in the package, signed ad hoc as io.github.dsancalm.kefir without the hardened runtime (${signed.err.trim().split('\n').join(' / ')})`)
  check(readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8').includes('NSMicrophoneUsageDescription'), "Kefir.app's Info.plist says why it uses the microphone")
  const node = join(home, 'current', 'node', 'bin', 'node')
  let r = await sh(exe, [node, '-e', 'process.exit(3)'])
  check(r.code === 3, `Kefir.app's program ends as its command ended (exit ${r.code}, ${r.err.trim() || 'no errors'})`)
  r = await sh(exe, [node, '-e', 'process.kill(process.pid, "SIGTERM")'])
  check(r.signal === 'SIGTERM' || r.code === 143, `and when its command is ended by a signal (${r.signal ?? r.code})`)
  r = await sh('ps', ['-o', 'command=', '-p', (await sh('ps', ['-o', 'ppid=', '-p', String(pid)])).out.trim()])
  check(r.out.trim().startsWith(realpathSync(exe)), `kefir daemon start runs kefird under Kefir.app (its parent: ${r.out.trim()})`)
  // macOS asks for (and keeps) a permission for the responsible process; launchctl procinfo needs root
  r = await sh('sudo', ['-n', 'launchctl', 'procinfo', String(pid)])
  const responsible = /responsible path = (.+)/.exec(r.out)?.[1]?.trim()
  if (r.code !== 0 && !process.env.CI) { console.log(`skip what macOS asks the permissions for: sudo -n launchctl procinfo needs root (${r.err.trim()})`); return }
  check(responsible === realpathSync(exe) || responsible?.endsWith('/Kefir.app/Contents/MacOS/Kefir'), `macOS asks the permissions for Kefir.app, not the terminal or node (responsible path: ${responsible ?? (r.out.split('\n').filter((l) => /responsib/.test(l)).join(' / ') || r.err.trim())})`)
}

/** kefir update --to: to a beta (a pre-release, which releases/latest never gives), and back to the release, with a backup */
async function toVersion(api) {
  const [major, minor] = version.split('-')[0].split('.').map(Number)
  const beta = `${major}.${minor + 1}.0-beta.1`
  const pkg = join(work, 'beta'), dir = join(pkg, `kefir-${beta}-${target}`), betaArchive = join(pkg, asset)
  cpSync(join(home, 'versions', version), dir, { recursive: true, verbatimSymlinks: true })
  relabel(dir, beta)
  const tar = await sh('tar', ['-czf', betaArchive, '-C', pkg, basename(dir)], { COPYFILE_DISABLE: '1' })
  if (tar.code !== 0) throw new Error(`tar: ${tar.err}`)
  tagged.set(`v${beta}`, { archive: betaArchive, sums: `${sha(betaArchive)}  ${asset}\n` })
  tagged.set(`v${version}`, { archive, sums })

  check(current() === join('versions', version), `Kefir ${version} in use`)
  check((await kefir(['daemon', 'start'])).code === 0, 'kefir daemon start')
  let r = await kefir(['update', '--to', beta], api)
  check(r.code === 0 && current() === join('versions', beta) && r.out.includes(`Kefir ${beta} is installed (it was ${version})`), `kefir update --to ${beta} installs the beta (${(r.out + r.err).trim().split('\n').join(' / ')})`)
  check((await json(['status'])).version === beta, `kefird was started again on ${beta}`)
  r = await kefir(['update'], api)
  check(r.code === 0 && r.out.includes(`Kefir ${beta} is the newest version`), `kefir update does not offer ${version} over the beta that comes after it`)
  r = await kefir(['update', '--to', '9.9.9'], api)
  check(r.code === 1 && r.err.includes('9.9.9 is not published') && current() === join('versions', beta), 'kefir update --to a version not on GitHub says so, and changes nothing')
  // back to the release: the meetings saved first
  r = await kefir(['update', '--to', version], api)
  const backups = existsSync(join(home, 'backups')) ? readdirSync(join(home, 'backups')) : []
  check(r.code === 0 && current() === join('versions', version) && r.out.includes('Backup of your meetings'), `kefir update --to ${version} goes back (${(r.out + r.err).trim().split('\n').join(' / ')})`)
  check(backups.length === 1 && backups[0].startsWith(`kefir-${beta}-`) && statSync(join(home, 'backups', backups[0])).size > 0, `a backup was saved first, in ~/.kefir/backups (${backups.join(', ') || 'none'})`)
  check((await json(['status'])).version === version, `kefird was started again on ${version}`)
  check((await json(['list'])).some((m) => m.title === 'Update check'), 'the meetings are still there')
  check((await kefir(['daemon', 'stop'])).code === 0, 'kefir daemon stop')
}

/** a stand-in for `systemctl --user`: start and restart run the unit's ExecStart (node kefird.js) with its Environment=
 * lines and nothing else of the caller's environment; restart fails while a file named $SVC_LOG.fail exists */
const SYSTEMCTL = `#!/bin/sh
echo "systemctl $*" >> "$SVC_LOG"
unit="$XDG_CONFIG_HOME/systemd/user/kefir.service"
if [ -f "$SVC_LOG.fail" ] && echo "$*" | grep -q restart; then echo "Failed to restart kefir.service: stand-in failure" >&2; exit 1; fi
case "$*" in
  *restart*|*" start "*)
    [ -f "$unit" ] || exit 5
    if [ -f "$SVC_PID" ]; then kill -TERM "$(cat "$SVC_PID")" 2>/dev/null; sleep 1; fi
    exec_line=$(grep '^ExecStart=' "$unit" | sed 's/^ExecStart=//')
    envs=$(grep '^Environment=' "$unit" | sed 's/^Environment=//; s/^"//; s/"$//')
    set -- $exec_line
    ( env -i HOME="$HOME" PATH=/usr/bin:/bin KEFIR_FAKE=1 KEFIR_NO_UPDATE_CHECK=1 KEFIR_LANGUAGES=en-US $envs "$1" "$2" >>"$SVC_LOG.out" 2>&1 & echo $! > "$SVC_PID" ) ;;
  *"disable --now"*) [ -f "$SVC_PID" ] && kill -TERM "$(cat "$SVC_PID")" 2>/dev/null ;;
esac
exit 0
`

/** kefird as a service: kefir update installs the service again for the new version, with the service's own profile
 * even from a shell set up otherwise; and when that fails, kefird still runs (by hand) and the user is told what to do */
async function asService(api) {
  const fakebin = join(work, 'fakebin'), svcHome = join(work, 'home'), cfg = join(work, 'cfg'), svcProfile = join(work, 'service-profile')
  mkdirSync(fakebin)
  mkdirSync(svcHome)
  writeFileSync(join(fakebin, 'systemctl'), SYSTEMCTL, { mode: 0o755 })
  const shell = { PATH: `${fakebin}:${process.env.PATH}`, HOME: svcHome, XDG_CONFIG_HOME: cfg, XDG_DATA_HOME: undefined, SVC_LOG: join(work, 'svc.log'), SVC_PID: join(work, 'svc.pid') }
  const installer = { ...shell, KEFIR_USER_DATA: svcProfile }
  const other = { ...shell, ...api, KEFIR_USER_DATA: undefined }
  const unit = () => { try { return readFileSync(join(cfg, 'systemd', 'user', 'kefir.service'), 'utf8') } catch { return null } }
  const runningOn = async () => {
    for (let i = 0; i < 50; i++) {
      const r = await kefir(['status', '--json'], installer)
      if (r.code === 0) return JSON.parse(r.out).version
      await new Promise((ok) => setTimeout(ok, 200))
    }
    return null
  }
  const older = async () => {
    rmSync(join(home, 'current'))
    symlinkSync(join('versions', OLD), join(home, 'current'))
    const r = await kefir(['daemon', 'install'], installer)
    check(r.code === 0 && unit()?.includes(`/versions/${OLD}/`) && await runningOn() === OLD, `kefird ${OLD} installed as a service on its own profile (${r.err.trim() || 'ok'})`)
  }

  await older()
  let r = await kefir(['update'], other)
  check(r.code === 0 && current() === join('versions', version), `kefir update installs ${version} with kefird as a service (${(r.out + r.err).trim().split('\n').join(' / ')})`)
  check(Boolean(unit()?.includes(`/versions/${version}/`)) && !unit()?.includes(`/versions/${OLD}/`), 'the service now runs the new version\'s files')
  check(await runningOn() === version, `the service's kefird is ${version}, on the service's profile`)
  check(!existsSync(join(svcHome, '.kefir')), 'the shell\'s own profile was left alone')

  // the service cannot be installed again: kefird runs by hand meanwhile, and the user is told to run kefir daemon install
  await older()
  writeFileSync(join(work, 'svc.log.fail'), '')
  r = await kefir(['update'], other)
  check(r.code === 1 && r.out.includes('could not be installed again as a service') && r.out.includes('kefir daemon install') && current() === join('versions', version), `when the service fails, kefir update says what to run and exits 1 (${r.out.trim().split('\n').pop()})`)
  check(unit() === null && await runningOn() === version, `kefird ${version} still runs (by hand) on the service's profile`)
  rmSync(join(work, 'svc.log.fail'))
  check((await kefir(['daemon', 'stop'], installer)).code === 0, 'kefir daemon stop')
}

let code = 0
try { await main() } catch (e) { console.error(e); code = 1 } finally {
  server.close()
  await sh(join(bin, 'kefir'), ['daemon', 'stop']).catch(() => {})
  try { process.kill(Number(readFileSync(join(work, 'svc.pid'), 'utf8'))) } catch { /* no service kefird left */ }
  try { rmSync(work, { recursive: true, force: true }) } catch { /* a kefird still going leaves it */ }
}
if (failures.length) { console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`); code = 1 }
else if (!code) console.log('\nevery check passed')
process.exit(code)
