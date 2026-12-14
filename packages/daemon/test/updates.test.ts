import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadState } from '../src/config'
import { createUpdateCheck, newer } from '../src/updates'

const dirs: string[] = []
const file = () => { const d = mkdtempSync(join(tmpdir(), 'kefir-upd-')); dirs.push(d); return join(d, 'kefir.json') }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const reply = (status: number, body: unknown = {}) => vi.fn(async () => new Response(JSON.stringify(body), { status }))

describe('versions', () => {
  it('compares numbers, not text (0.10.0 is newer than 0.9.1)', () => {
    expect(newer('0.10.0', '0.9.1')).toBe(true)
    expect(newer('v0.1.1', '0.1.0')).toBe(true)
    expect(newer('0.1.0', '0.1.0')).toBe(false)
    expect(newer('0.1.0-beta', '0.1.0')).toBe(false)
  })
  it("puts a pre-release before its release, as SemVer does, so a beta's users are offered the release that follows it", () => {
    expect(newer('0.2.0', '0.2.0-beta.1')).toBe(true)
    expect(newer('0.2.0-beta.1', '0.1.0')).toBe(true)
    expect(newer('0.2.0-beta.2', '0.2.0-beta.1')).toBe(true)
    // numbered parts as numbers, and below named ones
    expect(newer('0.2.0-beta.10', '0.2.0-beta.9')).toBe(true)
    expect(newer('0.2.0-rc.1', '0.2.0-beta.5')).toBe(true)
    expect(newer('0.2.0-beta', '0.2.0-1')).toBe(true)
    expect(newer('0.2.0-beta.1', '0.2.0-beta')).toBe(true)
    expect(newer('0.2.0-beta.1', '0.2.0-beta.1')).toBe(false)
    // and a release with the pre-release in use is never offered as older or the same
    expect(newer('0.2.0-beta.1', '0.2.0')).toBe(false)
  })
})

describe('the daily version check', () => {
  it("keeps GitHub's newest release, so status can say an update is there", async () => {
    const f = file()
    const fetch = reply(200, { tag_name: 'v0.2.0', html_url: 'https://github.com/dsancalm/kefir/releases/tag/v0.2.0' })
    const check = createUpdateCheck({ file: f, current: '0.1.0', on: () => true, fetch, url: 'https://example.test/latest', now: () => 1000 })
    expect(await check.check()).toEqual({ current: '0.1.0', latest: '0.2.0', available: true, url: 'https://github.com/dsancalm/kefir/releases/tag/v0.2.0', checkedAt: 1000 })
    expect(fetch).toHaveBeenCalledWith('https://example.test/latest', expect.anything())
  })
  it('counts a repository with no release yet (404) as checked, with nothing newer', async () => {
    const f = file()
    const check = createUpdateCheck({ file: f, current: '0.1.0', on: () => true, fetch: reply(404), now: () => 5 })
    expect(await check.check()).toMatchObject({ latest: null, available: false, checkedAt: 5 })
  })
  it('a failed check changes nothing, so it is tried again at the next tick', async () => {
    const f = file()
    const check = createUpdateCheck({ file: f, current: '0.1.0', on: () => true, fetch: reply(500) })
    expect(await check.check()).toMatchObject({ checkedAt: null })
    expect(loadState(f).updates).toBeUndefined()
  })
  it('asks at most once a day, and never when it is off (fake mode, KEFIR_NO_UPDATE_CHECK)', async () => {
    const f = file()
    const day = 86_400_000
    let now = 10 * day + 2 * 3_600_000
    const fetch = reply(200, { tag_name: 'v0.1.0' })
    let on = false
    const check = createUpdateCheck({ file: f, current: '0.1.0', on: () => on, fetch, now: () => now, jitterMs: 0 })
    check.start(); check.stop()
    expect(fetch).not.toHaveBeenCalled()
    on = true
    check.start(); check.stop()
    await vi.waitFor(() => expect(loadState(f).updates?.last).toBe(now))
    now += 3_600_000
    check.start(); check.stop()
    expect(fetch).toHaveBeenCalledTimes(1)
    now += day
    check.start(); check.stop()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  })
})
