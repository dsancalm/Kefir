import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isSpoken, type Spoken } from '../../../app/src/shared/spoken'
import { loadSettings, updateSettings } from '../../../app/src/main/settings'

/** Call detection: never, a notification when a call starts (the default), or recording it by itself */
export type Detect = 'off' | 'notify' | 'auto'
export const DETECT: readonly Detect[] = ['off', 'notify', 'auto']

/**
 * Kefir's own state, next to Yogurt's settings.json in the profile: what Yogurt's settings have no place for.
 * updates: the daily version check's last time and what it found (updates.ts).
 */
export type KefirState = { detect?: Detect; updates?: { last?: number; latest?: string; url?: string } }
export const stateFile = (profile: string) => join(profile, 'kefir.json')
export const settingsFile = (profile: string) => join(profile, 'settings.json')
/** kefird's socket and log, in the profile (the CLI finds them here too) */
export const socketFile = (profile: string) => join(profile, 'kefir.sock')
export const logFile = (profile: string) => join(profile, 'logs', 'kefird.log')

export function loadState(file: string): KefirState {
  try { const s = JSON.parse(readFileSync(file, 'utf8')); return s && typeof s === 'object' ? s : {} } catch { return {} }
}
export function updateState(file: string, patch: Partial<KefirState>): KefirState {
  const next = { ...loadState(file), ...patch }
  mkdirSync(dirname(file), { recursive: true })
  // written whole and renamed into place, so a crash never leaves half a file
  writeFileSync(file + '.tmp', JSON.stringify(next, null, 2))
  renameSync(file + '.tmp', file)
  return next
}
export const detectMode = (s: KefirState): Detect => (DETECT.includes(s.detect as Detect) ? s.detect as Detect : 'notify')

/**
 * What `kefir config get|set` reaches. detect is Kefir's; mic (a device id, or auto), spoken (the language meetings are in:
 * a whisper code such as es, or multi) and speakers (telling voices apart: on or off) are Yogurt's settings.json.
 */
export const CONFIG_KEYS = ['detect', 'mic', 'spoken', 'speakers'] as const
export type ConfigKey = (typeof CONFIG_KEYS)[number]
export const isConfigKey = (k: unknown): k is ConfigKey => (CONFIG_KEYS as readonly unknown[]).includes(k)

export function getConfig(profile: string): Record<ConfigKey, string> {
  const s = loadSettings(settingsFile(profile))
  return {
    detect: detectMode(loadState(stateFile(profile))),
    mic: s.mic ?? 'auto',
    spoken: s.spoken ?? 'en',
    speakers: speakersOn(s) ? 'on' : 'off',
  }
}

/** sets one key; the error says what the value may be */
export function setConfig(profile: string, key: ConfigKey, value: string): { ok: true } | { ok: false; error: string } {
  switch (key) {
    case 'detect':
      if (!DETECT.includes(value as Detect)) return { ok: false, error: `detect is one of ${DETECT.join(', ')}` }
      updateState(stateFile(profile), { detect: value as Detect }); return { ok: true }
    case 'mic':
      if (!value || value.length > 512 || /[\r\n]/.test(value)) return { ok: false, error: 'mic is a device id from `kefir devices`, or auto' }
      updateSettings(settingsFile(profile), { mic: value === 'auto' ? undefined : value }); return { ok: true }
    case 'spoken':
      if (!isSpoken(value)) return { ok: false, error: 'spoken is a language code such as es or en, or multi' }
      updateSettings(settingsFile(profile), { spoken: value }); return { ok: true }
    case 'speakers':
      if (value !== 'on' && value !== 'off') return { ok: false, error: 'speakers is on or off' }
      updateSettings(settingsFile(profile), { tellSpeakersApart: value === 'on' }); return { ok: true }
  }
}

/** Kefir tells voices apart unless it was turned off (in Yogurt it is a Beta setting, off by default) */
export const speakersOn = (s: { tellSpeakersApart?: boolean }): boolean => s.tellSpeakersApart !== false

/**
 * The computer's languages, most wanted first: the Mac's list (System Settings → Language & Region), else the locale
 * variables (Linux, and a Mac where `defaults` fails). KEFIR_LANGUAGES stands in for them (tests).
 */
export function systemLanguages(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string[] {
  if (env.KEFIR_LANGUAGES) return env.KEFIR_LANGUAGES.split(',')
  if (platform === 'darwin') {
    try {
      const out = execFileSync('defaults', ['read', '-g', 'AppleLanguages'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] })
      const list = [...out.matchAll(/"?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)"?\s*,?\s*$/gm)].map((m) => m[1])
      if (list.length) return list
    } catch { /* not readable: the locale variables */ }
  }
  const tag = env.LC_ALL || env.LC_MESSAGES || env.LANG || ''
  const lang = tag.split('.')[0]
  return lang && lang !== 'C' && lang !== 'POSIX' ? [lang] : []
}

/**
 * The language meetings are in when nobody said: the computer's own, when whisper knows it (Kefir's first users speak
 * Spanish; Yogurt's default, English only, would read a Spanish meeting badly). English otherwise.
 */
export function defaultSpoken(languages: string[]): Spoken {
  const code = languages[0]?.replace(/_/g, '-').split('-')[0].toLowerCase()
  return code && isSpoken(code) && code !== 'multi' ? code : 'en'
}
