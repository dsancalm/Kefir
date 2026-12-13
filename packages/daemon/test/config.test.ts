import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultSpoken, getConfig, setConfig, settingsFile, stateFile, systemLanguages } from '../src/config'

const dirs: string[] = []
const profile = () => { const d = mkdtempSync(join(tmpdir(), 'kefir-config-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

describe('kefir config', () => {
  it('has the defaults of the plan: detection notify, Auto mic, voices told apart', () => {
    expect(getConfig(profile())).toEqual({ detect: 'notify', mic: 'auto', spoken: 'en', speakers: 'on' })
  })
  it("keeps detect in Kefir's own file and the rest in Yogurt's settings.json, so Yogurt's code reads them", () => {
    const p = profile()
    expect(setConfig(p, 'detect', 'auto')).toEqual({ ok: true })
    expect(setConfig(p, 'spoken', 'es')).toEqual({ ok: true })
    expect(setConfig(p, 'speakers', 'off')).toEqual({ ok: true })
    expect(setConfig(p, 'mic', 'BuiltInMicrophoneDevice')).toEqual({ ok: true })
    expect(JSON.parse(readFileSync(stateFile(p), 'utf8'))).toEqual({ detect: 'auto' })
    expect(JSON.parse(readFileSync(settingsFile(p), 'utf8'))).toMatchObject({ spoken: 'es', tellSpeakersApart: false, mic: 'BuiltInMicrophoneDevice' })
    expect(setConfig(p, 'mic', 'auto')).toEqual({ ok: true })
    expect(getConfig(p)).toEqual({ detect: 'auto', mic: 'auto', spoken: 'es', speakers: 'off' })
  })
  it('refuses a value it does not know, saying what it may be', () => {
    const p = profile()
    expect(setConfig(p, 'detect', 'always')).toMatchObject({ ok: false, error: expect.stringContaining('off, notify, auto') })
    expect(setConfig(p, 'spoken', 'klingon')).toMatchObject({ ok: false })
    expect(setConfig(p, 'speakers', 'yes')).toMatchObject({ ok: false })
    // the mic id goes to the recorder as one line
    expect(setConfig(p, 'mic', 'a\nb')).toMatchObject({ ok: false })
    expect(getConfig(p).detect).toBe('notify')
  })
})

describe('the language meetings are in, when nobody said', () => {
  // Dioni's Mac is in Spanish: English only would read his meetings badly
  it("is the computer's language when whisper knows it", () => {
    expect(defaultSpoken(['es-ES', 'en-US'])).toBe('es')
    expect(defaultSpoken(['pt_BR'])).toBe('pt')
  })
  it('is English otherwise', () => {
    expect(defaultSpoken([])).toBe('en')
    expect(defaultSpoken(['tlh'])).toBe('en')
  })
  it("comes from the locale variables off a Mac (C and POSIX say nothing)", () => {
    expect(systemLanguages({ LANG: 'es_ES.UTF-8' }, 'linux')).toEqual(['es_ES'])
    expect(systemLanguages({ LC_ALL: 'fr_FR.UTF-8', LANG: 'es_ES.UTF-8' }, 'linux')).toEqual(['fr_FR'])
    expect(systemLanguages({ LANG: 'C.UTF-8' }, 'linux')).toEqual([])
    expect(systemLanguages({ KEFIR_LANGUAGES: 'de-DE,en' }, 'darwin')).toEqual(['de-DE', 'en'])
  })
})
