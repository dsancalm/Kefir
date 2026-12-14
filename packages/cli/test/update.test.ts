import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assetName, fetchPackage, installation, readRelease, packageOf, parseSums, prune, switchTo, targetOf, unpack, type Latest } from '../src/update'
import { run } from '../src/run'

const dirs: string[] = []
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'kefir-update-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

/** a package as package.mjs makes it (only what update.ts looks at), as a .tar.gz; its path and sha256 */
function makePackage(at: string, version: string, target = 'linux-x64'): { file: string; sha: string } {
  const src = join(at, `src-${version}`), top = join(src, `kefir-${version}-${target}`)
  mkdirSync(join(top, 'bin'), { recursive: true })
  writeFileSync(join(top, 'kefir-release.json'), JSON.stringify({ version, target }))
  writeFileSync(join(top, 'bin', 'kefir'), '#!/bin/sh\n')
  const file = join(at, `kefir-${version}.tar.gz`)
  execFileSync('tar', ['-czf', file, '-C', src, `kefir-${version}-${target}`])
  return { file, sha: createHash('sha256').update(readFileSync(file)).digest('hex') }
}
/** an install as install.sh leaves it: <home>/versions/<version> and current pointing at it */
function makeInstall(version: string) {
  const home = dir(), root = join(home, 'versions', version)
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'kefir-release.json'), JSON.stringify({ version, target: 'linux-x64' }))
  symlinkSync(join('versions', version), join(home, 'current'))
  return { home, root }
}
/** GitHub's answers, from a table of URL → body (a 404 for anything else) */
const fakeFetch = (table: Record<string, string | Buffer | { status: number }>): typeof fetch => (async (input: string | URL | Request) => {
  const v = table[String(input)]
  if (v === undefined) return new Response('not found', { status: 404 })
  if (typeof v === 'object' && !Buffer.isBuffer(v)) return new Response('no', { status: v.status })
  return new Response(typeof v === 'string' ? v : new Uint8Array(v))
}) as typeof fetch
const release = (o: Partial<Latest> = {}): Latest => ({ version: '0.2.0', page: null, asset: 'https://x/kefir-linux-x64.tar.gz', sums: 'https://x/SHA256SUMS', ...o })

describe('kefir update, the parts', () => {
  it('knows the two systems Kefir is built for, and no other', () => {
    expect(targetOf('darwin', 'arm64')).toBe('darwin-arm64')
    expect(targetOf('linux', 'x64')).toBe('linux-x64')
    expect(targetOf('darwin', 'x64')).toBeNull()
    expect(targetOf('linux', 'arm64')).toBeNull()
    expect(assetName('darwin-arm64')).toBe('kefir-darwin-arm64.tar.gz')
  })
  it('only replaces a Kefir that install.sh installed, never a build in the repo', () => {
    const { home, root } = makeInstall('0.1.0')
    expect(installation(root)).toEqual({ home, built: { version: '0.1.0', target: 'linux-x64' } })
    // the repo's root: no kefir-release.json, not in versions/
    expect(installation(join(import.meta.dirname, '..', '..', '..'))).toBeNull()
    // a package unpacked by hand somewhere, without install.sh's current link
    const loose = join(dir(), 'versions', '0.1.0')
    mkdirSync(loose, { recursive: true })
    writeFileSync(join(loose, 'kefir-release.json'), JSON.stringify({ version: '0.1.0', target: 'linux-x64' }))
    expect(installation(loose)).toBeNull()
  })
  it("reads GitHub's newest release with this computer's package and the checksums", async () => {
    const url = 'https://api.github.com/repos/dsancalm/kefir/releases/latest'
    const body = { tag_name: 'v0.2.0', html_url: 'https://github.com/dsancalm/kefir/releases/tag/v0.2.0', assets: [
      { name: 'kefir-linux-x64.tar.gz', browser_download_url: 'https://dl/kefir-linux-x64.tar.gz' }, { name: 'SHA256SUMS', browser_download_url: 'https://dl/SHA256SUMS' },
    ] }
    expect(await readRelease({ url, target: 'linux-x64', fetch: fakeFetch({ [url]: JSON.stringify(body) }) }))
      .toEqual({ version: '0.2.0', page: body.html_url, asset: 'https://dl/kefir-linux-x64.tar.gz', sums: 'https://dl/SHA256SUMS' })
    // no package for this system in it: said (when it is newer), never a download of something else
    const mac = await readRelease({ url, target: 'darwin-arm64', fetch: fakeFetch({ [url]: JSON.stringify(body) }) })
    expect(mac?.asset).toBeNull()
    expect(() => packageOf(mac!, 'darwin-arm64')).toThrow('no package for this computer (darwin-arm64)')
    // the version names a folder (versions/<version>): a.b.c or a SemVer pre-release, never a path
    for (const tag of ['v1.2', '../../x', 'v0.2.0-beta/../../x', 'v0.2.0-beta..1', 'v0.2.0-', 'v0.2.0+build', 'v0.2.0-beta 1']) {
      await expect(readRelease({ url, target: 'linux-x64', fetch: fakeFetch({ [url]: JSON.stringify({ ...body, tag_name: tag }) }) })).rejects.toThrow('which version')
    }
    // a beta, such as the v1.1 pre-release, is taken (kefir update --to 0.2.0-beta.1)
    const beta = await readRelease({ url, target: 'linux-x64', fetch: fakeFetch({ [url]: JSON.stringify({ ...body, tag_name: 'v0.2.0-beta.1' }) }) })
    expect(beta?.version).toBe('0.2.0-beta.1')
    // no release yet
    expect(await readRelease({ url, target: 'linux-x64', fetch: fakeFetch({}) })).toBeNull()
    await expect(readRelease({ url, target: 'linux-x64', fetch: fakeFetch({ [url]: { status: 503 } }) })).rejects.toThrow('503')
  })
  it('reads SHA256SUMS as sha256sum writes it', () => {
    const a = 'a'.repeat(64), b = 'b'.repeat(64)
    expect(parseSums(`${a}  kefir-linux-x64.tar.gz\n${b} *kefir-darwin-arm64.tar.gz\nnot a line\n`))
      .toEqual(new Map([['kefir-linux-x64.tar.gz', a], ['kefir-darwin-arm64.tar.gz', b]]))
  })
  it('downloads the package and keeps it only when its checksum is the one the release gives', async () => {
    const d = dir(), pkg = makePackage(d, '0.2.0')
    const bytes = readFileSync(pkg.file)
    const good = await fetchPackage({ release: release(), target: 'linux-x64', dir: join(d, 'dl'), fetch: fakeFetch({ 'https://x/kefir-linux-x64.tar.gz': bytes, 'https://x/SHA256SUMS': `${pkg.sha}  kefir-linux-x64.tar.gz\n` }) })
    expect(readFileSync(good)).toEqual(bytes)
    // a damaged download (another checksum) is thrown away
    await expect(fetchPackage({ release: release(), target: 'linux-x64', dir: join(d, 'dl2'), fetch: fakeFetch({ 'https://x/kefir-linux-x64.tar.gz': bytes, 'https://x/SHA256SUMS': `${'0'.repeat(64)}  kefir-linux-x64.tar.gz\n` }) }))
      .rejects.toThrow('damaged')
    expect(readdirSync(join(d, 'dl2'))).toEqual([])
    // SHA256SUMS without this system's package: nothing is downloaded
    await expect(fetchPackage({ release: release(), target: 'linux-x64', dir: join(d, 'dl3'), fetch: fakeFetch({ 'https://x/SHA256SUMS': `${pkg.sha}  kefir-darwin-arm64.tar.gz\n` }) }))
      .rejects.toThrow('no package for this computer')
  })
  it('unpacks into versions/<version> only the version and system asked for', () => {
    const d = dir(), versions = join(d, 'versions')
    const dest = unpack(makePackage(d, '0.2.0').file, versions, { version: '0.2.0', target: 'linux-x64' })
    expect(dest).toBe(join(versions, '0.2.0'))
    expect(JSON.parse(readFileSync(join(dest, 'kefir-release.json'), 'utf8')).version).toBe('0.2.0')
    // a release whose package is another version (or for another system) is refused, and leaves nothing behind
    expect(() => unpack(makePackage(d, '0.3.0').file, versions, { version: '0.2.1', target: 'linux-x64' })).toThrow('is not Kefir 0.2.1')
    expect(() => unpack(makePackage(d, '0.2.1', 'darwin-arm64').file, versions, { version: '0.2.1', target: 'linux-x64' })).toThrow('for linux-x64')
    expect(readdirSync(versions)).toEqual(['0.2.0'])
  })
  it('moves current to the new version in one step, and keeps only it and the one before', () => {
    const { home } = makeInstall('0.1.0')
    for (const v of ['0.0.9', '0.2.0']) mkdirSync(join(home, 'versions', v))
    switchTo(home, '0.2.0')
    expect(lstatSync(join(home, 'current')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(home, 'current'))).toBe(join('versions', '0.2.0'))
    expect(readdirSync(home).filter((f) => f.startsWith('.current'))).toEqual([])
    expect(prune(home, ['0.2.0', '0.1.0'])).toEqual(['0.0.9'])
    expect(readdirSync(join(home, 'versions')).sort()).toEqual(['0.1.0', '0.2.0'])
    expect(existsSync(join(home, 'current', 'kefir-release.json'))).toBe(false)
  })
})

describe('kefir update', () => {
  it('says how to update a Kefir that install.sh did not install (this test runs from the repo)', async () => {
    const err: string[] = []
    const code = await run(['update'], { io: { out: () => {}, err: (s) => err.push(s), tty: false }, profile: dir(), languages: ['en-US'] })
    expect(code).toBe(1)
    expect(err.join('\n')).toContain('not installed with install.sh')
  })
  it('--to takes a version only: it names the folder the package goes in, so a path is refused before anything else', async () => {
    for (const args of [['update', '--to', '../../x'], ['update', '--to', '0.2'], ['update', '--check', '--to', '0.2.0']]) {
      const err: string[] = []
      const code = await run(args, { io: { out: () => {}, err: (s) => err.push(s), tty: false }, profile: dir(), languages: ['en-US'] })
      expect(code).not.toBe(0)
      expect(err.join('\n')).toContain('kefir update [--check | --to <version>]')
    }
  })
})
