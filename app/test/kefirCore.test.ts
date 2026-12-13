import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

// Kefir runs Yogurt's core in plain Node: no Electron app, no utility processes (src/kefir/electron.ts in its build)
vi.mock('electron', () => ({ default: {}, app: undefined, utilityProcess: undefined }))
const { userDataDir } = await import('../src/main/paths')
const { inResources, resourcesDir } = await import('../src/main/resources')
const { forkWorker } = await import('../src/main/engine')

const platform = process.platform
const onPlatform = (p: string) => Object.defineProperty(process, 'platform', { value: p })
afterEach(() => {
  onPlatform(platform)
  for (const k of ['YOGURT_USER_DATA', 'XDG_DATA_HOME', 'KEFIR_RESOURCES']) delete process.env[k]
})

describe('the profile outside Electron', () => {
  // Kefir must never read or write Yogurt's own profile on the same computer
  it("is Kefir's own on a Mac, not Yogurt's", () => {
    onPlatform('darwin')
    expect(userDataDir()).toBe(join(homedir(), 'Library', 'Application Support', 'Kefir'))
  })
  it('follows XDG_DATA_HOME on Linux, else ~/.local/share/kefir', () => {
    onPlatform('linux')
    expect(userDataDir()).toBe(join(homedir(), '.local', 'share', 'kefir'))
    process.env.XDG_DATA_HOME = '/data'
    expect(userDataDir()).toBe(join('/data', 'kefir'))
  })
  it('is still the one YOGURT_USER_DATA names (tests, the fake-mode smoke)', () => {
    process.env.YOGURT_USER_DATA = '/tmp/profile'
    expect(userDataDir()).toBe('/tmp/profile')
  })
})

describe('the resources folder outside Electron', () => {
  // without one, the helpers are looked for next to the build (resources/ in the repo), as in a dev run
  it('is none unless KEFIR_RESOURCES names it', () => {
    expect(resourcesDir()).toBeUndefined()
    expect(inResources('bin', 'yogurt-audio')).toBeUndefined()
  })
  it("is KEFIR_RESOURCES, where Kefir's launcher put the helpers", () => {
    process.env.KEFIR_RESOURCES = '/opt/kefir/resources'
    expect(inResources('bin', 'yogurt-audio')).toBe(join('/opt/kefir/resources', 'bin', 'yogurt-audio'))
  })
})

describe('forkWorker outside Electron', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kefir-fork-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  // a stand-in for the engine worker: answers each message, and says which environment it was given
  const worker = join(dir, 'echo.mjs')
  writeFileSync(worker, "process.on('message', (m) => { if (m === 'quit') process.exit(3); process.send({ got: m, env: process.env.KEFIR_TEST }) })\n")

  it('passes the engine its messages and their answers as Electron did (typed arrays too)', async () => {
    const proc = forkWorker(worker, { serviceName: 'test', env: { ...process.env, KEFIR_TEST: 'given' } })
    const answer = new Promise<unknown>((resolve) => proc.on('message', resolve as never))
    // an embedding's vectors: JSON would turn them into plain objects
    proc.postMessage({ id: 1, vector: new Float32Array([0.5, 1]) })
    expect(await answer).toEqual({ got: { id: 1, vector: new Float32Array([0.5, 1]) }, env: 'given' })
    proc.kill()
  })
  it('says when the worker is gone, with its exit code, so waiting requests fail', async () => {
    const proc = forkWorker(worker, { serviceName: 'test' })
    const exited = new Promise<number>((resolve) => proc.on('exit', resolve))
    proc.postMessage('quit')
    expect(await exited).toBe(3)
  })
})
