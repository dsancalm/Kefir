/**
 * `kefir update`: puts Kefir's newest release (or, with --to, the one asked for) in place of the one install.sh installed
 * (packages/release/install.sh):
 *   <home>/versions/<version>/   one folder per version (bin/kefir, node/, app/, kefir-release.json)
 *   <home>/current               a link to the one in use; ~/.local/bin/kefir goes through it
 * The new version is downloaded, checked against the release's SHA256SUMS, unpacked next to the others and tried before
 * `current` moves to it in one step. The version it replaces is kept; older ones are removed.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { t } from './i18n'

/** the two systems Kefir v1 is built for */
export type Target = 'darwin-arm64' | 'linux-x64'
export const targetOf = (platform: string, arch: string): Target | null =>
  platform === 'darwin' && arch === 'arm64' ? 'darwin-arm64' : platform === 'linux' && arch === 'x64' ? 'linux-x64' : null
/** a release's files: one package per system (with fixed names, so releases/latest/download/... finds them) and their checksums */
export const assetName = (target: Target) => `kefir-${target}.tar.gz`
export const SUMS = 'SHA256SUMS'
/** kefir-release.json, at the top of every package (packages/release/package.mjs writes it) */
export type Built = { version: string; target: Target; commit?: string }

const readBuilt = (root: string): Built | null => {
  try {
    const b = JSON.parse(readFileSync(join(root, 'kefir-release.json'), 'utf8')) as Built
    return typeof b.version === 'string' && typeof b.target === 'string' ? b : null
  } catch { return null }
}

/** this Kefir as install.sh installed it (root: the folder with bin/ and app/), or null (a build in the repo, say) */
export function installation(root: string): { home: string; built: Built } | null {
  const built = readBuilt(root)
  if (!built || basename(dirname(root)) !== 'versions') return null
  const home = dirname(dirname(root))
  try { if (!lstatSync(join(home, 'current')).isSymbolicLink()) return null } catch { return null }
  return { home, built }
}

/** a release's package for one system: where to download it and its checksums */
export type Latest = { version: string; page: string | null; asset: string; sums: string }

/** a Kefir version as a release names it, and as it names a folder (versions/<version>): a.b.c, or a SemVer pre-release
 * such as 0.2.0-beta.1 (letters, digits and hyphens between dots; never / or ..) */
export const isVersion = (v: string) => /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(v)

/**
 * A release as GitHub's API gives it (<base>/latest: the newest, drafts and pre-releases left out; <base>/tags/v<version>:
 * that one), or null when there is none. asset and sums are null when it has no package for this system (said only when
 * it is to be installed: see packageOf).
 */
export async function readRelease(o: { url: string; target: Target; fetch?: typeof fetch }): Promise<{ version: string; page: string | null; asset: string | null; sums: string | null } | null> {
  const res = await (o.fetch ?? fetch)(o.url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'kefir' }, signal: AbortSignal.timeout(30_000) })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(t('GitHub answered {status}', { status: String(res.status) }))
  const body = await res.json() as { tag_name?: unknown; html_url?: unknown; assets?: Array<{ name?: unknown; browser_download_url?: unknown }> }
  const version = typeof body.tag_name === 'string' ? body.tag_name.replace(/^v/, '') : ''
  if (!isVersion(version)) throw new Error(t('GitHub did not say which version the release is'))
  const url = (name: string) => { const u = body.assets?.find((a) => a.name === name)?.browser_download_url; return typeof u === 'string' ? u : null }
  return { version, page: typeof body.html_url === 'string' ? body.html_url : null, asset: url(assetName(o.target)), sums: url(SUMS) }
}

/** the release's package for this system, or an error saying it has none */
export function packageOf(r: { version: string; page: string | null; asset: string | null; sums: string | null }, target: Target): Latest {
  if (!r.asset || !r.sums) throw new Error(t('Kefir {version} has no package for this computer ({target})', { version: r.version, target }))
  return { version: r.version, page: r.page, asset: r.asset, sums: r.sums }
}

/** SHA256SUMS as sha256sum writes it: "<hex>  <name>" a line */
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>()
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim())
    if (m) sums.set(m[2], m[1])
  }
  return sums
}

/** downloads to a file; its sha256 */
async function download(url: string, file: string, f: typeof fetch): Promise<string> {
  const res = await f(url, { headers: { 'user-agent': 'kefir' }, signal: AbortSignal.timeout(30 * 60_000) })
  if (!res.ok || !res.body) throw new Error(t('The download failed (HTTP {status})', { status: String(res.status) }))
  const hash = createHash('sha256')
  const count = new Transform({ transform(chunk, _e, done) { hash.update(chunk); done(null, chunk) } })
  await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), count, createWriteStream(file))
  return hash.digest('hex')
}

/** the release's package for this computer, downloaded into dir and checked against SHA256SUMS; its path */
export async function fetchPackage(o: { release: Latest; target: Target; dir: string; fetch?: typeof fetch }): Promise<string> {
  const f = o.fetch ?? fetch
  const res = await f(o.release.sums, { headers: { 'user-agent': 'kefir' }, signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(t('The download failed (HTTP {status})', { status: String(res.status) }))
  const want = parseSums(await res.text()).get(assetName(o.target))
  if (!want) throw new Error(t('Kefir {version} has no package for this computer ({target})', { version: o.release.version, target: o.target }))
  mkdirSync(o.dir, { recursive: true })
  const file = join(o.dir, assetName(o.target))
  const got = await download(o.release.asset, file, f)
  if (got !== want) { rmSync(file, { force: true }); throw new Error(t('The downloaded package is damaged (its checksum is wrong); nothing was changed')) }
  return file
}

/**
 * Unpacks a package into versions/<version> (one left there by an update that did not finish is replaced) and checks it
 * is the version and system expected; its folder.
 */
export function unpack(archive: string, versions: string, want: { version: string; target: Target }): string {
  mkdirSync(versions, { recursive: true })
  const tmp = mkdtempSync(join(versions, '.unpack-'))
  try {
    execFileSync('tar', ['-xzf', archive, '-C', tmp], { stdio: ['ignore', 'ignore', 'pipe'] })
    const top = readdirSync(tmp)
    const built = top.length === 1 ? readBuilt(join(tmp, top[0])) : null
    if (!built || built.version !== want.version || built.target !== want.target) throw new Error(t('The downloaded package is not Kefir {version} for {target}; nothing was changed', want))
    const dest = join(versions, want.version)
    rmSync(dest, { recursive: true, force: true })
    renameSync(join(tmp, top[0]), dest)
    return dest
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

/** points <home>/current at versions/<version> in one step (a new link renamed over the old one) */
export function switchTo(home: string, version: string): void {
  const tmp = join(home, `.current-${process.pid}`)
  rmSync(tmp, { force: true })
  symlinkSync(join('versions', version), tmp)
  renameSync(tmp, join(home, 'current'))
}

/** removes every version but these (and what an update that did not finish left behind) */
export function prune(home: string, keep: string[]): string[] {
  const versions = join(home, 'versions'), gone: string[] = []
  for (const v of readdirSync(versions)) {
    if (keep.includes(v)) continue
    rmSync(join(versions, v), { recursive: true, force: true })
    gone.push(v)
  }
  return gone
}
