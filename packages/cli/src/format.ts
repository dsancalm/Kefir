/**
 * What the CLI prints for people (without --json): kefird's answers as short lines in the CLI's language.
 * Pure functions of those answers, so tests can read them.
 */
import { docToMd } from '../../../app/src/shared/markdown'
import { toMarkdownFile, toPlainText, transcriptDoc } from '../../../app/src/shared/exportNotes'
import { readClean } from '../../../app/src/shared/cleanRead'
import { clock } from '../../../app/src/shared/transcript'
import type { Meeting, Notes, Segment } from '../../../app/src/main/store'
import type { MicsView, SetupState } from '../../../app/src/shared/types'
import type { VoiceModelState } from '../../../app/src/shared/beta'
import type { TranscriptionState } from '../../../app/src/shared/transcription'
import { language, t } from './i18n'

export type Shown = { meeting: Meeting; notes: Notes; segments: Segment[] }
export type Models = SetupState | { phase: 'idle' }
export type Status = {
  version: string; pid: number; profile: string; fake: boolean
  recording: { id: string; title: string; startedAt: number; app: string | null } | null
  models: Models; voices: VoiceModelState
  processing: Array<{ id: string; title: string; transcription: TranscriptionState | null; pending: boolean }>
  detect: { mode: string; offer: { app: string | null; at: number; started: string | null } | null }
  update: { current: string; latest: string | null; available: boolean; url: string | null }
}

export const percent = (f: number) => new Intl.NumberFormat(language(), { style: 'percent', maximumFractionDigits: 0 }).format(Math.max(0, Math.min(1, f)))
export const when = (ms: number) => new Date(ms).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' })
/** 0 min, 12 min, 1 h 05 min */
export function duration(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000))
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`
}
/** the first 8 characters: what `list` shows and what the commands take, as long as no other meeting starts the same */
export const shortId = (id: string) => id.slice(0, 8)
const quoted = (s: string) => `“${s}”`

export function modelsText(m: Models): string {
  switch (m.phase) {
    case 'idle': return t('not downloaded yet; they download at the first recording')
    case 'checking': return t('checking')
    case 'downloading': return t('downloading ({percent})', { percent: percent(m.fraction) })
    case 'error': return t('failed: {error}', { error: m.message ?? '?' }) + ` (${t('they are tried again by themselves')})`
    case 'ready': {
      if (m.notesDownloading) return t('speech ready; notes model downloading ({percent})', { percent: percent(m.notesFraction ?? 0) })
      if (m.notesError) return t('speech ready; the notes model failed: {error}', { error: m.notesError })
      return t('ready')
    }
  }
}

function voicesText(v: VoiceModelState): string {
  switch (v.phase) {
    case 'off': return t('off')
    case 'waiting': return t('waiting for the other models')
    case 'downloading': return t('downloading ({percent})', { percent: percent(v.fraction) })
    case 'ready': return t('available')
    case 'failed': return t('the download failed; it is tried again by itself')
  }
}

/** where a stopped meeting is: its transcript (Yogurt's words where Yogurt has them), then its notes */
export function processingText(p: { transcription: TranscriptionState | null; pending: boolean }): string {
  switch (p.transcription) {
    case 'queued': case 'preparing': case 'transcribing': return t('Transcribing…')
    case 'waiting-model': return t('Waiting for the speech model')
    case 'waiting-recording': return t('Waiting for recording to stop')
    case 'error': return t('the transcript failed')
    case 'stopped': case 'manual': return t('waiting to be transcribed')
    default: return p.pending ? t('waiting to be transcribed') : t('writing the notes')
  }
}

/** `installed`: Kefir was installed with install.sh, so `kefir update` can install the newer version it mentions */
export function statusText(s: Status, now = Date.now(), installed = false): string {
  const out = [`kefird ${s.version} · pid ${s.pid}${s.fake ? ` · ${t('fake mode')}` : ''}`]
  const r = s.recording
  out.push(r
    ? t('Recording {title} since {time} ({elapsed})', { title: quoted(r.title), time: new Date(r.startedAt).toLocaleTimeString(language(), { timeStyle: 'short' }), elapsed: clock(now - r.startedAt) }) + (r.app ? ` · ${r.app}` : '') + `  [${shortId(r.id)}]`
    : t('Not recording'))
  out.push(`${t('Models')}: ${modelsText(s.models)}`)
  if (s.voices.phase !== 'off') out.push(`${t('Voice model')}: ${voicesText(s.voices)}`)
  for (const p of s.processing) out.push(`${t('Processing')} ${quoted(p.title)} [${shortId(p.id)}]: ${processingText(p)}`)
  const offer = s.detect.offer && !s.detect.offer.started && s.detect.offer.app ? ` · ${t('{app} call detected', { app: s.detect.offer.app })}` : ''
  out.push(`${t('Call detection')}: ${s.detect.mode}${offer}`)
  if (s.update.available && s.update.latest) out.push(`${t('Kefir {latest} is out (this is {current})', { latest: s.update.latest, current: s.update.current })}${installed ? ': kefir update' : ''}`)
  return out.join('\n')
}

const stateWord = (s: Meeting['state']) => (s === 'recording' ? t('recording') : s === 'stopped' ? t('processing') : s === 'done' ? t('done') : t('prepared'))
export function listText(meetings: Meeting[]): string {
  if (!meetings.length) return t('No meetings')
  return meetings.map((m) => [
    shortId(m.id), when(m.startedAt), duration(m.durationMs ?? ((m.endedAt ?? Date.now()) - m.startedAt)).padStart(10), stateWord(m.state).padEnd(10), m.title,
  ].join('  ')).join('\n')
}

/** the notes shown: the written ones, else the person's own (as Yogurt's export) */
const notesOf = (n: Notes) => (n.enhanced ?? n.mine).replace(/<\/?mine>/g, '').trim()

/** what `kefir show` prints: the whole meeting as Yogurt's Markdown export, or only its notes or its transcript */
export function showText(s: Shown, only?: 'notes' | 'transcript'): string {
  const lines = readClean(s.segments)
  if (only === 'notes') return notesOf(s.notes)
  if (only === 'transcript') return lines.length ? docToMd(transcriptDoc(lines, { gap: true })) : ''
  return exportText('md', s)
}

/** a meeting not finished yet, said on stderr next to what is shown */
export function pendingNote(m: Meeting): string | null {
  return m.state === 'recording' ? t('It is still recording.') : m.state === 'stopped' ? t('It is still being processed: the transcript and notes are on their way (kefir status).') : null
}

/** `kefir export`: Yogurt's Markdown file (without its credit line), the same as plain text, or everything as JSON */
export function exportText(format: 'md' | 'txt' | 'json', s: Shown): string {
  const lines = readClean(s.segments)
  if (format === 'json') return JSON.stringify({ meeting: s.meeting, notes: s.notes, segments: lines }, null, 2) + '\n'
  const md = toMarkdownFile(s.meeting, s.notes.enhanced ?? s.notes.mine, lines, false, s.notes.enhanced != null ? s.notes.mine : '')
  return format === 'md' ? md : toPlainText(md) + '\n'
}

export function devicesText(v: MicsView): string {
  if (!v.devices.length) return t('No microphones found')
  const rows = v.devices.map((d) => `${d.id === v.choice ? '*' : ' '} ${d.name}${d.isDefault ? ` (${t('system default')})` : ''}\n    ${d.id}`)
  const using = v.choice ? v.using : t('Auto ({name})', { name: v.defaultName ?? '?' })
  return [...rows, '', `${t('Microphone')}: ${using ?? '?'}`, t('Choose one with: kefir config set mic <id>, or auto')].join('\n')
}

export const configText = (c: Record<string, string>) => Object.entries(c).map(([k, v]) => `${k.padEnd(9)}${v}`).join('\n')

export type Check = { ok: boolean | 'warn'; what: string; detail?: string; fix?: string }
export const doctorText = (checks: Check[]) => checks.map((c) => `${c.ok === true ? '✓' : c.ok === 'warn' ? '!' : '✗'} ${c.what}${c.detail ? `: ${c.detail}` : ''}${c.fix ? `\n    ${c.fix}` : ''}`).join('\n')
