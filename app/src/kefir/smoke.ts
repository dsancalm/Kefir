/**
 * Kefir, phase 2: Yogurt's meeting core in plain Node, without Electron. In fake mode (YOGURT_FAKE=1) it records a
 * meeting (the e2e fixtures, played as the mic and the call), transcribes the recording once it stops, writes the notes,
 * and checks all of it is in the SQLite database. Then it starts the real notes engine worker (child_process.fork)
 * and asks it what graphics it can use. The wiring is index.ts's, cut down to a meeting.
 *   pnpm -C app exec vite build -c kefir.vite.config.ts && YOGURT_FAKE=1 node app/out/kefir/smoke.js
 * Exits 0 when every check passes. YOGURT_USER_DATA keeps the profile there; by default it is a temporary folder.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isFake, userDataDir } from '../main/paths'
import { inResources } from '../main/resources'
import { openStore } from '../main/store'
import { loadSettings, updateSettings } from '../main/settings'
import { activeMeeting, initMeetings, onMeetingStart, onMeetingStop, onMeetingStopSaved, startMeeting, stopMeeting } from '../main/meeting'
import { audioHelperPath, hookCapture, recordingFinished, recordingSettled } from '../main/capture'
import { hookTranscription, meetingLanguage, transcribeRecorded, transcriptFinished, transcriptOpen } from '../main/asr'
import { createSavedTranscriptions } from '../main/savedTranscription'
import { uploadedAudio } from '../main/audioUpload'
import { audioExts, trackFile } from '../main/audio'
import { createQueue, notesMemory } from '../main/notes/queue'
import { createNotesModel } from '../main/notes/model'
import { hookNotes } from '../main/notes'
import { FakeEngine } from '../main/notes/fake'
import { UtilityEngine } from '../main/engine'
import type { Track } from '../main/capture'

const failures: string[] = []
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what) }
const within = <T>(ms: number, what: string, p: Promise<T>): Promise<T> => Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what}: no answer in ${ms / 1000} s`)), ms).unref())])
const until = async (ms: number, what: string, done: () => boolean) => {
  const end = Date.now() + ms
  while (!done()) { if (Date.now() > end) throw new Error(`${what}: not after ${ms / 1000} s`); await new Promise(r => setTimeout(r, 100)) }
}

async function main() {
  if (!isFake()) throw new Error('Only fake mode for now: run with YOGURT_FAKE=1')
  // without Electron, and without YOGURT_USER_DATA: Kefir's own profile, not Yogurt's
  const own = process.env.YOGURT_USER_DATA === undefined
  if (own) {
    check(/[/\\](Kefir|kefir)$/.test(userDataDir()), `outside Electron the profile is Kefir's (${userDataDir()})`)
    process.env.YOGURT_USER_DATA = mkdtempSync(join(tmpdir(), 'kefir-smoke-'))
  }
  const profile = userDataDir()
  console.log(`profile: ${profile}`)
  check(inResources('bin') === undefined || !!process.env.KEFIR_RESOURCES, 'outside Electron no resources folder unless KEFIR_RESOURCES says')
  // next to the build, as in a dev run of the app: app/resources/bin once the helpers are built (pnpm -C app native)
  const built = join(__dirname, '..', '..', 'resources', 'bin')
  check(existsSync(built) ? audioHelperPath().startsWith(built) && existsSync(audioHelperPath()) : audioHelperPath().includes(join('resources', 'bin')),
    `the audio helper is found in resources/bin (${audioHelperPath()})`)

  // the meeting core, as index.ts wires it (no windows, calendar, call names, voices or library)
  const settingsFile = join(profile, 'settings.json')
  // Kefir v1 transcribes when the meeting ends, from the recording
  updateSettings(settingsFile, { transcriptionTiming: 'after-call' })
  const store = openStore(join(profile, 'yogurt.db'))
  const meetingDir = (id: string) => join(profile, 'meetings', id)
  initMeetings(store, () => loadSettings(settingsFile))
  const warnings: string[] = []
  hookCapture({ dirOf: meetingDir, onStart: onMeetingStart, onStop: onMeetingStop, mic: () => null, stopMeeting: (id) => { stopMeeting(id, 'recorder') } })
  const engine = new FakeEngine()
  const memory = notesMemory(false)
  const model = createNotesModel({ engine, modelPath: () => 'fake-notes.gguf', contextSize: memory.contextSize })
  const queue = createQueue({ recording: () => !!activeMeeting(), smallMac: false, idleMs: memory.idleMs, modelReady: () => true })
  onMeetingStart(() => queue.recordingChanged())
  onMeetingStop(() => queue.recordingChanged())
  hookTranscription({ store, modelPath: () => 'fake-asr.bin', beforeLoad: () => queue.beforeSpeech(), send: () => {}, warn: (code) => { warnings.push(code) },
    meetingDir, spoken: () => 'en', pidFile: join(profile, 'whisper-server.pid') })
  const notes = hookNotes({
    store, queue, model, language: meetingLanguage, onStop: onMeetingStopSaved,
    transcribed: async (id) => { await recordingFinished(id); await transcriptFinished(id) },
    send: () => {}, changed: () => {},
  })
  const kinds = audioExts(process.platform, isFake())
  const saved = createSavedTranscriptions({
    store, ready: () => true, recording: () => !!activeMeeting(), live: transcriptOpen,
    tracks: async (id) => {
      await recordingSettled(id)
      const tracks: Partial<Record<Track, AsyncIterable<Float32Array>>> = {}
      for (const track of ['me', 'them'] as const) { const file = trackFile(meetingDir(id), track, kinds); if (file) tracks[track] = uploadedAudio(file) }
      return tracks
    },
    transcribe: (id, tracks, options) => transcribeRecorded(id, tracks, undefined, options),
    changed: () => {}, summarize: (id) => { void notes.writeAgain(id) },
  })
  onMeetingStopSaved(() => { void saved.pump() })

  // record: the fixtures play in real time (16.5 s), then stop
  const meeting = startMeeting({ title: 'Launch plan', event: null, app: null })
  check(store.meeting(meeting.id)?.state === 'recording', 'the meeting is recording')
  await new Promise(r => setTimeout(r, 17_000))
  stopMeeting(meeting.id, 'note')
  check(store.meeting(meeting.id)?.state === 'stopped', 'the meeting stopped')

  // after the call: the transcript from the recording, then the notes
  await until(60_000, 'the notes', () => !!store.notes(meeting.id).enhanced?.trim())
  check(!!trackFile(meetingDir(meeting.id), 'me', kinds) && !!trackFile(meetingDir(meeting.id), 'them', kinds), 'both tracks were saved')
  const lines = store.segments(meeting.id)
  for (const l of lines) console.log(`  [${l.track}] ${l.text}`)
  check(lines.some(l => l.track === 'me' && /launch plan/i.test(l.text)), 'the transcript has what the mic heard')
  check(lines.some(l => l.track === 'them' && /goes live on Tuesday/i.test(l.text)), 'the transcript has what the call said')
  check(!store.meeting(meeting.id)?.transcriptionPending, 'nothing is left to transcribe')
  const written = store.notes(meeting.id).enhanced ?? ''
  console.log(written.split('\n').map(l => `  ${l}`).join('\n'))
  check(written.length > 0, 'the notes were written')
  store.db.close()
  // the database on disk has it all, read back by a fresh connection
  const again = openStore(join(profile, 'yogurt.db'))
  check(again.meeting(meeting.id)?.state === 'done', `SQLite has the meeting, done (${again.meeting(meeting.id)?.state})`)
  check(again.segments(meeting.id).length === lines.length && again.notes(meeting.id).enhanced === written, 'SQLite has its transcript and notes')
  again.db.close()
  check(warnings.length === 0, `no warnings (${warnings.join(', ') || 'none'})`)

  // the real notes engine, forked as a plain Node process: it answers (it can only tell what graphics it finds)
  const worker = new UtilityEngine(join(__dirname, 'engine.js'))
  try {
    const g = await within(120_000, 'the notes engine', worker.probe())
    check(typeof g.vramTotalGB === 'number', `the notes engine answers from its own process (graphics: ${g.gpuType || 'none'})`)
  } catch (e) { check(false, `the notes engine answers from its own process (${(e as Error).message})`) }
  finally { worker.dispose() }

  if (own) rmSync(profile, { recursive: true, force: true })
}

main().then(() => {
  console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed')
  process.exit(failures.length ? 1 : 0)
}, (e) => { console.error(e); process.exit(1) })
