import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

// Kefir runs Yogurt's core in plain Node: no Electron app, no utility processes (src/kefir/electron.ts in its build)
vi.mock('electron', () => ({ default: {}, app: undefined, utilityProcess: undefined }))
const { userDataDir } = await import('../src/main/paths')
const { inResources, resourcesDir } = await import('../src/main/resources')
const { forkWorker } = await import('../src/main/engine')
const { voicesProcess } = await import('../src/main/voices/process')

const platform = process.platform
const onPlatform = (p: string) => Object.defineProperty(process, 'platform', { value: p })
afterEach(() => {
  onPlatform(platform)
  for (const k of ['KEFIR_USER_DATA', 'XDG_DATA_HOME', 'KEFIR_RESOURCES']) delete process.env[k]
})

describe('the profile outside Electron', () => {
  // Kefir must never read or write Yogurt's own profile on the same computer
  // and Dioni wants all of Kefir in ~/.kefir, next to the versions install.sh puts there: one folder to look in or remove
  it("is ~/.kefir on a Mac, not Yogurt's profile nor ~/Library/Application Support", () => {
    onPlatform('darwin')
    expect(userDataDir()).toBe(join(homedir(), '.kefir'))
  })
  it('is ~/.kefir on Linux too, whatever XDG_DATA_HOME says', () => {
    onPlatform('linux')
    process.env.XDG_DATA_HOME = '/data'
    expect(userDataDir()).toBe(join(homedir(), '.kefir'))
  })
  it('is still the one KEFIR_USER_DATA names (tests, the fake-mode smoke)', () => {
    process.env.KEFIR_USER_DATA = '/tmp/profile'
    expect(userDataDir()).toBe('/tmp/profile')
  })
})

describe('the resources folder outside Electron', () => {
  // without one, the helpers are looked for next to the build (resources/ in the repo), as in a dev run
  it('is none unless KEFIR_RESOURCES names it', () => {
    expect(resourcesDir()).toBeUndefined()
    expect(inResources('bin', 'kefir-audio')).toBeUndefined()
  })
  it("is KEFIR_RESOURCES, where Kefir's launcher put the helpers", () => {
    process.env.KEFIR_RESOURCES = '/opt/kefir/resources'
    expect(inResources('bin', 'kefir-audio')).toBe(join('/opt/kefir/resources', 'bin', 'kefir-audio'))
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
  // under launchd the daemon's stdout is a file that never rotates: what a worker (or its native library) prints must
  // go through this process's console, which writes the rotating log
  it("passes what the worker prints to this process's log", async () => {
    const noisy = join(dir, 'noisy.mjs')
    writeFileSync(noisy, "console.log('loaded model'); console.error('a native warning')\n")
    const info = vi.spyOn(console, 'info').mockImplementation(() => {}), warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const proc = forkWorker(noisy, { serviceName: 'engine' })
      await new Promise((resolve) => proc.on('exit', resolve))
      await new Promise((r) => setTimeout(r, 50))
      expect(info).toHaveBeenCalledWith('engine: loaded model')
      expect(warn).toHaveBeenCalledWith('engine: a native warning')
    } finally { info.mockRestore(); warn.mockRestore() }
  })
})

describe('the voices process outside Electron', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kefir-voices-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  // a stand-in for voices/worker.ts: one result for the request it is given
  const worker = join(dir, 'voices.mjs')
  writeFileSync(worker, "process.on('message', (r) => process.send({ type: 'result', turns: [{ startMs: 0, endMs: r.spans[0].endMs, voice: 0 }], voices: 1 }))\n")

  // telling speakers apart is in Kefir v1: it must run in a forked Node process, as the notes engine does
  it('tells a recording apart in a forked Node process and resolves with its answer', async () => {
    const told = await voicesProcess(worker)({ file: '/x.wav', helper: '', embedding: '', spans: [{ startMs: 0, endMs: 900 }] }, new AbortController().signal)
    expect(told).toMatchObject({ turns: [{ startMs: 0, endMs: 900, voice: 0 }], voices: 1 })
  })
  it('kills the process and rejects when stopped', async () => {
    const idle = join(dir, 'idle.mjs')
    writeFileSync(idle, "process.on('message', () => {})\n")
    const stop = new AbortController()
    const told = voicesProcess(idle)({ file: '/x.wav', helper: '', embedding: '', spans: [] }, stop.signal)
    stop.abort()
    await expect(told).rejects.toThrow('stopped')
  })
})
