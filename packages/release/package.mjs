#!/usr/bin/env node
// Kefir's package for this computer (macOS on Apple silicon or Linux x86_64), with Node.js inside:
//   kefir-<version>-<target>/
//     bin/kefir                 the command (a shell script that runs app/out/kefir/kefir.js with node/bin/node)
//     node/bin/node             Node.js NODE_VERSION, from nodejs.org, checked against its sha256
//     app/out/kefir/            kefir, kefird and their workers, as app/kefir.vite.config.ts builds them, with
//                               LICENSES.txt (the licences of the npm packages bundled into them)
//     app/node_modules/         app/package.json's dependencies (what the build leaves outside), for this system only
//     app/resources/            the helpers Kefir runs (on a Mac kefir-audio and kefir-mac rebuilt with Kefir's
//                               Info.plist and signed ad hoc as io.github.dsancalm.kefir.*), the VAD model, licences
//     Kefir.app/                (Mac only) the launcher kefird runs under, so macOS asks for the permissions for Kefir
//     kefir-release.json        version, target and commit (kefir update and install.sh read it)
//     LICENSE, THIRD_PARTY_NOTICES.md, README.md, README.es.md
// The folders keep the repo's layout, so the paths Yogurt's modules take from __dirname (../../resources) still work.
// Written to app/out/release/kefir-<target>.tar.gz (the name a release gives it) with its .sha256 next to it.
//
// Before it: pnpm install, pnpm -C app native, pnpm -C app exec vite build -c kefir.vite.config.ts.
//   node packages/release/package.mjs [--partial]
// --partial (CI only): whisper-server, parakeet-server and the VAD model may be missing (Kefir CI doesn't build them on
// Linux). A release never passes it.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const NODE_VERSION = '24.24.0'
/** nodejs.org/dist/v24.24.0/SHASUMS256.txt */
const NODE_SHA256 = {
  'darwin-arm64': 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14',
  'linux-x64': 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',
}

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const app = join(repo, 'app')
const partial = process.argv.includes('--partial')
const fail = (msg) => { console.error(`package: ${msg}`); process.exit(1) }
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts })

const target = process.platform === 'darwin' && process.arch === 'arm64' ? 'darwin-arm64' : process.platform === 'linux' && process.arch === 'x64' ? 'linux-x64' : null
if (!target) fail(`Kefir is packaged for macOS on Apple silicon and Linux x86_64, not ${process.platform}-${process.arch}`)
const mac = target === 'darwin-arm64'

const version = JSON.parse(readFileSync(join(repo, 'packages', 'cli', 'package.json'), 'utf8')).version
const daemonVersion = JSON.parse(readFileSync(join(repo, 'packages', 'daemon', 'package.json'), 'utf8')).version
if (version !== daemonVersion) fail(`kefir is ${version} and kefird ${daemonVersion}: give both packages the same version`)
let commit = null
try { commit = run('git', ['-C', repo, 'rev-parse', 'HEAD']).trim() } catch { /* not a git checkout */ }

const built = join(app, 'out', 'kefir')
for (const f of ['kefir.js', 'kefird.js', 'engine.js', 'voices.js']) if (!existsSync(join(built, f))) fail(`${join(built, f)} is missing: build first (pnpm -C app exec vite build -c kefir.vite.config.ts)`)

const outDir = join(app, 'out', 'release')
const name = `kefir-${version}-${target}`
const root = join(outDir, name)
rmSync(root, { recursive: true, force: true })
mkdirSync(root, { recursive: true })

// 1. kefir, kefird and their workers (not the CI checks: smoke.js and e2e-*.js)
const outKefir = join(root, 'app', 'out', 'kefir')
mkdirSync(outKefir, { recursive: true })
for (const f of readdirSync(built)) {
  if (!f.endsWith('.js') || f === 'smoke.js' || f.startsWith('e2e-')) continue
  cpSync(join(built, f), join(outKefir, f))
}
// the licences of the packages bundled into those files (THIRD_PARTY_NOTICES.md points to it)
if (!existsSync(join(built, 'LICENSES.txt'))) fail('app/out/kefir/LICENSES.txt is missing: build again with kefir.vite.config.ts')
cpSync(join(built, 'LICENSES.txt'), join(outKefir, 'LICENSES.txt'))
// the built files are ES modules: the package.json above them says so
writeFileSync(join(root, 'app', 'package.json'), `${JSON.stringify({ name: 'kefir', version, private: true, type: 'module' }, null, 2)}\n`)

// 2. node_modules: app/package.json's dependencies and everything they need, as pnpm installed them (node-linker=hoisted,
// the patches applied), with only this system's prebuilt binaries
const appPkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
// CUDA's builds (about 520 MB) stay out on Linux: an NVIDIA card runs the notes model through Vulkan
const OURS = mac ? ['@node-llama-cpp/mac-arm64-metal', 'sherpa-onnx-darwin-arm64'] : ['@node-llama-cpp/linux-x64', '@node-llama-cpp/linux-x64-vulkan', 'sherpa-onnx-linux-x64']
const otherSystem = (pkg) => (pkg.startsWith('@node-llama-cpp/') || (pkg.startsWith('sherpa-onnx-') && pkg !== 'sherpa-onnx-node')) && !OURS.includes(pkg)
/** the package a path in node_modules belongs to (its last node_modules/<name> or node_modules/@scope/<name>) */
const packageOf = (path) => { const [a, b] = path.split('node_modules/').pop().split('/'); return a.startsWith('@') && b ? `${a}/${b}` : a }
const pkgJson = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
/** where Node finds a package from a folder: node_modules here, then in each folder above, up to the repo */
const find = (depName, from) => {
  for (let d = from; ; d = dirname(d)) {
    const c = join(d, 'node_modules', depName)
    if (existsSync(join(c, 'package.json'))) return c
    if (d === repo || d === dirname(d)) return null
  }
}
const nodeModules = join(repo, 'node_modules')
const copied = new Set()
const queue = [[app, Object.keys(appPkg.dependencies)]]
while (queue.length) {
  const [from, deps] = queue.shift()
  for (const dep of deps) {
    if (otherSystem(dep)) continue
    const optional = from !== app && !(pkgJson(from).dependencies ?? {})[dep]
    const dir = find(dep, from)
    if (!dir) { if (optional) continue; fail(`${dep} (needed by ${relative(repo, from) || 'app'}) is not installed: run pnpm install`) }
    if (copied.has(dir)) continue
    copied.add(dir)
    // one in the repo's node_modules goes to app/node_modules; one nested inside another package is copied with it
    if (dir.startsWith(nodeModules + '/') && !relative(nodeModules, dir).includes('/node_modules/')) {
      cpSync(dir, join(root, 'app', 'node_modules', relative(nodeModules, dir)), { recursive: true, filter: (src) => !otherSystem(packageOf(relative(nodeModules, src))) && basename(src) !== '.bin' })
    } else if (!dir.startsWith(nodeModules + '/')) fail(`${dep} is installed at ${dir}, outside the repo's node_modules`)
    const p = pkgJson(dir)
    queue.push([dir, [...Object.keys(p.dependencies ?? {}), ...Object.keys(p.optionalDependencies ?? {}), ...Object.keys(p.peerDependencies ?? {}).filter((d) => !(p.peerDependenciesMeta?.[d]?.optional))]])
  }
}
// every package the build imports is there
const imported = new Set()
for (const f of readdirSync(outKefir)) {
  const js = readFileSync(join(outKefir, f), 'utf8')
  for (const m of js.matchAll(/(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*['"]([^'".][^'"]*)['"]|\bimport\(\s*['"]([^'".][^'"]*)['"]\s*\)|^import\s+['"]([^'".][^'"]*)['"]/gm)) {
    const spec = m[1] ?? m[2] ?? m[3]
    if (!spec.startsWith('node:')) imported.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0])
  }
}
// loaded with require() at run time (app/src/main/voices)
imported.add('sherpa-onnx-node')
imported.add(`sherpa-onnx-${mac ? 'darwin-arm64' : 'linux-x64'}`)
for (const dep of imported) if (!existsSync(join(root, 'app', 'node_modules', dep, 'package.json'))) fail(`the build imports ${dep}, which is not in the package's node_modules`)

// 3. the helpers and what they read
const res = join(app, 'resources')
const binOut = join(root, 'app', 'resources', 'bin')
mkdirSync(binOut, { recursive: true })
const optionalHelpers = partial ? ['whisper-server', 'parakeet-server'] : []
const helpers = mac ? ['kefir-audio', 'kefir-mac', 'whisper-server', 'parakeet-server']
  : ['kefir-audio', 'kefir-system', 'libkefir-bigalloc.so', 'whisper-server', 'parakeet-server', ...readdirSync(join(res, 'bin')).filter((f) => /^lib(ggml|whisper|parakeet).*\.so/.test(f))]
for (const h of helpers) {
  if (!existsSync(join(res, 'bin', h))) { if (optionalHelpers.includes(h)) { console.warn(`package: ${h} left out (--partial)`); continue } fail(`app/resources/bin/${h} is missing: build the helpers first (pnpm -C app native)`) }
  cpSync(join(res, 'bin', h), join(binOut, h))
}
if (mac) {
  // the recorder and the Mac helper again, with Kefir's words in their Info.plist (the permission prompts) and signed ad
  // hoc under Kefir's identifiers; the same command as app/scripts/native.sh, which builds Yogurt's
  for (const [helper, plist, sources] of [
    ['kefir-audio', 'audio-helper', ['app/native/yogurt-audio/main.swift']],
    ['kefir-mac', 'mac-helper', ['app/native/yogurt-mac/main.swift', 'app/native/yogurt-mac/Clipboard.swift']],
  ]) {
    const out = join(binOut, helper), info = join(here, 'macos', `${plist}.plist`)
    run('xcrun', ['swiftc', '-O', '-target', 'arm64-apple-macos14.4', ...sources.map((s) => join(repo, s)), '-o', out, '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', info])
    const id = `io.github.dsancalm.kefir.${plist}`
    run('codesign', ['--force', '--sign', '-', '--identifier', id, out])
    // codesign -d writes to stderr
    const signed = spawnSync('codesign', ['-dv', out], { encoding: 'utf8' }).stderr
    if (!signed.includes(`Identifier=${id}`) || !readFileSync(out).includes(`<string>${id}</string>`)) fail(`${helper} is not signed as ${id} with Kefir's Info.plist:\n${signed}`)
    console.log(`built ${helper} with Kefir's Info.plist, signed ad hoc as ${id}`)
  }
  for (const h of ['whisper-server', 'parakeet-server']) if (existsSync(join(binOut, h))) run('codesign', ['--force', '--sign', '-', '--identifier', `io.github.dsancalm.kefir.${h}`, join(binOut, h)])
  // Kefir.app: what runs kefird (packages/daemon/src/service.ts), so the Mac asks for the microphone and the call's sound
  // for Kefir instead of node (macos/launcher.c says why). Signed ad hoc without the
  // hardened runtime; its Info.plist names no version, so an update that leaves launcher.c alone should build the same app (with the same Xcode; not checked)
  const bundle = join(root, 'Kefir.app'), exe = join(bundle, 'Contents', 'MacOS', 'Kefir'), appInfo = join(here, 'macos', 'app.plist')
  mkdirSync(dirname(exe), { recursive: true })
  cpSync(appInfo, join(bundle, 'Contents', 'Info.plist'))
  run('xcrun', ['clang', '-O2', '-Wall', '-Werror', '-target', 'arm64-apple-macos14.4', join(here, 'macos', 'launcher.c'), '-o', exe, '-Wl,-sectcreate,__TEXT,__info_plist,' + appInfo])
  run('codesign', ['--force', '--sign', '-', '--identifier', 'io.github.dsancalm.kefir', bundle])
  const signedApp = spawnSync('codesign', ['-dv', bundle], { encoding: 'utf8' }).stderr
  if (!signedApp.includes('Identifier=io.github.dsancalm.kefir\n') || /flags=.*runtime/.test(signedApp)) fail(`Kefir.app is not signed ad hoc as io.github.dsancalm.kefir without the hardened runtime:\n${signedApp}`)
  console.log('built Kefir.app (the launcher kefird runs under), signed ad hoc as io.github.dsancalm.kefir')
}
for (const dir of ['vad', 'speed', 'licenses', ...(mac ? [] : ['dict'])]) {
  if (!existsSync(join(res, dir))) { if (dir === 'vad' && partial) { console.warn('package: the VAD model left out (--partial)'); continue } fail(`app/resources/${dir} is missing: pnpm -C app native fetches it`) }
  cpSync(join(res, dir), join(root, 'app', 'resources', dir), { recursive: true })
}
// no package has node-llama-cpp's CUDA builds (left out above on Linux, none on a Mac), so not their licence either
rmSync(join(root, 'app', 'resources', 'licenses', 'NVIDIA-CUDA-runtime.txt'), { force: true })

// 4. Node.js, checked against the sha256 nodejs.org publishes
const nodeName = `node-v${NODE_VERSION}-${target}`
const cache = join(outDir, '.cache')
const tarball = join(cache, `${nodeName}.tar.gz`)
if (!existsSync(tarball) || sha256(tarball) !== NODE_SHA256[target]) {
  mkdirSync(cache, { recursive: true })
  let r
  for (let i = 0; i < 3 && !r?.ok; i++) r = await fetch(`https://nodejs.org/dist/v${NODE_VERSION}/${nodeName}.tar.gz`).catch(() => undefined)
  if (!r?.ok) fail(`Node.js ${NODE_VERSION} could not be downloaded`)
  writeFileSync(tarball, Buffer.from(await r.arrayBuffer()))
  if (sha256(tarball) !== NODE_SHA256[target]) { rmSync(tarball); fail(`Node.js ${NODE_VERSION}'s checksum is wrong`) }
}
run('tar', ['-xzf', tarball, '-C', cache, `${nodeName}/bin/node`, `${nodeName}/LICENSE`])
mkdirSync(join(root, 'node', 'bin'), { recursive: true })
cpSync(join(cache, nodeName, 'bin', 'node'), join(root, 'node', 'bin', 'node'))
cpSync(join(cache, nodeName, 'LICENSE'), join(root, 'node', 'LICENSE'))

// 5. the command, the licences, and what the package is
mkdirSync(join(root, 'bin'))
cpSync(join(here, 'kefir.sh'), join(root, 'bin', 'kefir'))
chmodSync(join(root, 'bin', 'kefir'), 0o755)
for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', 'README.es.md']) cpSync(join(repo, f), join(root, f))
writeFileSync(join(root, 'kefir-release.json'), `${JSON.stringify({ version, target, commit }, null, 2)}\n`)

// plain files only: the command-line links in node_modules/.bin are left out, and no link may point outside the package
const links = readdirSync(root, { recursive: true }).filter((f) => lstatSync(join(root, f)).isSymbolicLink())
if (links.length) fail(`the package has links in it: ${links.slice(0, 5).join(', ')}`)

// 6. it runs: the command answers with this version, and the native parts load with the Node inside
const node = join(root, 'node', 'bin', 'node')
// the speech servers start from the package (on Linux their libraries sit next to them)
// (--help's exit code is not the point: that they start, find their libraries and print their usage)
for (const h of ['parakeet-server', 'whisper-server']) {
  if (!existsSync(join(binOut, h))) continue
  const r = spawnSync(join(binOut, h), ['--help'], { encoding: 'utf8', timeout: 60_000 })
  if (r.error || r.signal || !/usage/i.test(`${r.stdout}${r.stderr}`)) fail(`${h} does not start from the package: ${r.error?.message ?? r.signal ?? `${r.stdout}${r.stderr}`.slice(0, 500)}`)
}
const said = JSON.parse(run(join(root, 'bin', 'kefir'), ['--version', '--json'])).version
if (said !== version) fail(`bin/kefir says ${said}, not ${version}`)
const check = join(root, 'app', 'out', 'kefir', '.package-check.mjs')
writeFileSync(check, [
  "import { createRequire } from 'node:module'",
  "const { getLlama } = await import('node-llama-cpp')",
  // the prebuilt binary this system has: Metal on a Mac (node-llama-cpp has no CPU-only one for Apple silicon)
  `const llama = await getLlama({ gpu: ${mac ? "'metal'" : 'false'}, build: 'never' })`,
  "console.log('node-llama-cpp', llama.buildType ?? 'loaded')",
  "createRequire(import.meta.url)('sherpa-onnx-node')",
  "console.log('sherpa-onnx-node loaded')",
  'process.exit(0)',
].join('\n'))
try { run(node, [check], { stdio: ['ignore', 'inherit', 'inherit'] }) } finally { rmSync(check) }

// 7. the archive (COPYFILE_DISABLE: no ._ files from a Mac's extended attributes)
const archive = join(outDir, `kefir-${target}.tar.gz`)
rmSync(archive, { force: true })
run('tar', ['-czf', archive, '-C', outDir, name], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
const sum = sha256(archive)
writeFileSync(`${archive}.sha256`, `${sum}  kefir-${target}.tar.gz\n`)
console.log(`${relative(repo, archive)} (${(readFileSync(archive).length / 1e6).toFixed(0)} MB) sha256 ${sum}`)
