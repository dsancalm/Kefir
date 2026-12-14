/**
 * Yogurt's meeting core, wired for kefird: the parts of app/src/main/index.ts a meeting needs, without windows, calendar,
 * dictation, call names, chat or the iPhone. A meeting records the mic and the call, is transcribed from the recording
 * once it stops (never live), has its voices told apart, gets its notes, and stays in Yogurt's SQLite database.
 * The models are picked for this computer and downloaded the first time they are needed (setup.ts, as in Yogurt).
 */
import { existsSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import bundledCatalog from '../../../catalog/catalog.json'
import licenses from '../../../catalog/licenses.json'
import { isFake, modelsFolder } from '../../../app/src/main/paths'
import { inResources } from '../../../app/src/main/resources'
import { openStore } from '../../../app/src/main/store'
import { loadSettings, spokenSetting, updateSettings } from '../../../app/src/main/settings'
import { activeMeeting, initMeetings, onMeetingStart, onMeetingStop, onMeetingStopSaved, startMeeting, stopMeeting, stopSavePending } from '../../../app/src/main/meeting'
import { audioHelperPath, hookCapture, recordingFinished, recordingSettled, rejoinInterrupted, joinParts, settleRecording } from '../../../app/src/main/capture'
import { hookTranscription, meetingLanguage, settleTranscription, speechLocaleFor, stopTranscriptionServer, transcribeRecorded, transcriptFinished, transcriptOpen, transcribing, transcriptionBacklogMs, releaseIdleSpeech } from '../../../app/src/main/asr'
import { createSavedTranscriptions } from '../../../app/src/main/savedTranscription'
import { uploadedAudio } from '../../../app/src/main/audioUpload'
import { helperDecode } from '../../../app/src/main/asr/backfill'
import { audioExts, trackFile } from '../../../app/src/main/audio'
import { createQueue, isSmallMac, notesMemory } from '../../../app/src/main/notes/queue'
import { createNotesModel } from '../../../app/src/main/notes/model'
import { hookNotes } from '../../../app/src/main/notes'
import { FakeEngine } from '../../../app/src/main/notes/fake'
import { backendOrder, engineShim, SHIM, UtilityEngine } from '../../../app/src/main/engine'
import { asrFor, SetupController } from '../../../app/src/main/setup'
import { loadCatalog } from '../../../app/src/main/catalog'
import { readSysInfo, toHardware, type GpuProbe } from '../../../app/src/main/hardware'
import { downloadDeps } from '../../../app/src/main/downloader'
import { fakeDownloadDeps, fakeHardware } from '../../../app/src/main/fake'
import { fakeMeasure, fakeParakeetMeasure, fakeParakeetTry, measureParakeet, measureSpeed, speedClipPath, speedStore, stopTiming } from '../../../app/src/main/asr/speedCheck'
import { killStale, parakeetServerPath, vadModelPath, whisperServerPath } from '../../../app/src/main/asr/server'
import { asrKillSwitch, needsWhisper } from '../../../app/src/main/asr/parakeet'
import { createRereads } from '../../../app/src/main/asr/reread'
import { hookVoices } from '../../../app/src/main/voices'
import { voiceModel } from '../../../app/src/main/voices/model'
import { passedMeetings } from '../../../app/src/main/voices/passed'
import { voicesProcess } from '../../../app/src/main/voices/process'
import { deleteMeeting } from '../../../app/src/main/deleteMeeting'
import { macFullName } from '../../../app/src/main/user'
import { setOwnerName } from '../../../app/src/main/vocab'
import { platformOf } from '../../../app/src/shared/platform'
import { matchLocale } from '../../../app/src/shared/i18n'
import type { Track } from '../../../app/src/main/capture'
import { retrySetup } from './setupRetry'
import { asKefir } from './brand'
import { defaultSpoken, settingsFile as settingsOf, speakersOn, systemLanguages } from './config'

export type Core = ReturnType<typeof createCore>

/** workerDir: the folder of the build, with engine.js and voices.js (the notes engine's and the voices' processes) */
export function createCore(o: { profile: string; workerDir: string }) {
  const { profile } = o
  const settingsFile = settingsOf(profile)
  const settings = () => loadSettings(settingsFile)
  const meetingDir = (id: string) => join(profile, 'meetings', id)
  // Kefir v1 transcribes when the meeting ends, from the recording; the language is the computer's unless set
  updateSettings(settingsFile, { transcriptionTiming: 'after-call', ...(settings().spoken === undefined ? { spoken: defaultSpoken(systemLanguages()) } : {}) })
  const uiLocale = () => matchLocale(systemLanguages())
  const platform = platformOf(process.platform, process.env)
  const audioKinds = audioExts(process.platform, isFake())
  const timingPid = join(profile, 'speech-timing.pid')
  if (!isFake()) killStale(timingPid)

  // the notes engine in a Node process of its own (forkWorker). The crash Yogurt's Linux shim prevents (#32, engine.ts) is
  // Electron's allocator refusing one allocation over 2 GiB; plain Node allocates with the system's malloc, so without the
  // shim the engine still runs on the processor. It is put in LD_PRELOAD all the same when it was built, as in Yogurt.
  const shim = engineShim(process.platform, [inResources('bin', SHIM), join(o.workerDir, '../../resources/bin', SHIM)].filter((x): x is string => !!x), existsSync)
  if (process.platform === 'linux') console.info('NOTES', shim ? `big allocations go through ${shim}` : `${SHIM} is not here (not needed outside Electron)`)
  const saved = settings()
  const engine = isFake() ? new FakeEngine() : new UtilityEngine(join(o.workerDir, 'engine.js'), {
    gpuFallback: process.platform !== 'darwin', ...(shim ? { preload: shim } : {}),
    backends: backendOrder(process.platform, process.env, saved.notesGpuBackend),
    onBackend: (b) => { updateSettings(settingsFile, { notesGpuBackend: b === 'vulkan' ? b : undefined }) },
    ...(saved.notesGpuLayers ? { gpuLayers: saved.notesGpuLayers } : {}), onGpuLayers: (l) => updateSettings(settingsFile, { notesGpuLayers: l }),
  })
  const probeGpu = async (): Promise<GpuProbe | null> => engine instanceof UtilityEngine
    ? engine.probe().catch((e) => { console.warn("couldn't check the graphics", e); return null }) : null

  // the models: picked for this computer from the catalog in this build, downloaded and checked (as Yogurt's createSetup)
  const parakeetOff = (): string | null => asrKillSwitch(process.env, settings()) ?? (isFake() || existsSync(parakeetServerPath()) ? null : 'parakeet-server is not in this build')
  const wantsWhisper = () => { const s = settings(); return s.asrWhisperWanted === true || needsWhisper(spokenSetting(s), uiLocale()) }
  const speedFile = join(profile, 'speech-speed.json')
  const setup = new SetupController({
    modelsDir: modelsFolder(),
    upgradePreference: { load: () => settings().notesUpgradeSkipped === true, save: (skipped) => { updateSettings(settingsFile, { notesUpgradeSkipped: skipped }) } },
    getHardware: isFake() ? () => fakeHardware(platform) : async () => toHardware(await readSysInfo(profile), process.platform === 'darwin' ? undefined : await probeGpu()),
    getCatalog: async () => loadCatalog({ bundled: bundledCatalog, licenses }),
    download: isFake() ? fakeDownloadDeps({ stepMs: Number(process.env.YOGURT_FAKE_STEP_MS ?? 5) }) : downloadDeps(),
    ...(isFake() ? { sha256Override: 'FAKE' } : {}),
    ...(platform === 'darwin' ? {} : { speed: { ...speedStore(speedFile), measure: isFake() ? fakeMeasure() : (model: string, m?: { cpu?: boolean }) => measureSpeed(model, { binary: whisperServerPath(), vadModel: vadModelPath(), clip: speedClipPath() ?? '', cpu: m?.cpu, pidFile: timingPid }) } }),
    parakeet: {
      off: parakeetOff,
      measure: isFake() ? (platform === 'darwin' ? fakeParakeetTry() : fakeParakeetMeasure()) : (model: string) => measureParakeet(model, { binary: parakeetServerPath(), clip: speedClipPath() ?? '', cpu: process.platform !== 'darwin', pidFile: timingPid }),
      wantsWhisper,
      quiet: () => !transcribing(),
    },
  })
  let setupStarted = false
  /**
   * The first time models are needed (the first recording, or a start with models already here): check, pick, download.
   * A setup that failed (the network went, the disk was full) is tried again now, as Yogurt's Try again button does,
   * and by itself later (setupRetry.ts).
   */
  const ensureModels = () => {
    if (!setupStarted) { setupStarted = true; console.info(`MODELS dir=${modelsFolder()}`); void setup.start() }
    else if (setup.state.phase === 'error') void setup.retry()
  }
  const retrying = retrySetup(setup, { stopped: () => finishing })
  /** shutting down: nothing new starts (a transcript, a notes job), as Yogurt's `finishing` */
  let finishing = false
  const store = openStore(join(profile, 'yogurt.db'))
  store.markInterrupted()
  initMeetings(store, settings)
  const me = () => settings().myName?.trim() || (isFake() ? 'Sam Rivera' : macFullName())
  setOwnerName(me)

  // the notes model: one job at a time, recording first; loaded when needed
  const smallMac = isFake() ? process.env.YOGURT_FAKE_SMALL_MAC === '1' : isSmallMac(os.totalmem())
  const memory = notesMemory(smallMac)
  const model = createNotesModel({ engine, modelPath: () => setup.notesPath(), onLoaded: (path) => setup.notesModelLoaded(path), contextSize: memory.contextSize, ...(memory.releaseSpeech ? { beforeLoad: releaseIdleSpeech } : {}) })
  const queue = createQueue({ recording: () => !!activeMeeting() || finishing, smallMac, idleMs: memory.idleMs, backlogMs: transcriptionBacklogMs, onIdle: async () => { await model.unload().catch((e) => console.error('letting the notes model go failed', e)) }, modelReady: () => !!setup.notesPath() })
  setup.onNotesModel(() => queue.modelArrived())
  onMeetingStart(() => queue.recordingChanged())
  onMeetingStop(() => queue.recordingChanged())

  hookCapture({ dirOf: meetingDir, onStart: onMeetingStart, onStop: onMeetingStop, speech: (id) => speechLocaleFor(id), beforeSpeech: () => queue.beforeSpeech(),
    mic: () => settings().mic ?? null, stopMeeting: (id) => { stopMeeting(id, 'recorder') } })

  let rereads: ReturnType<typeof createRereads> | undefined
  const asrNow = (language?: string | null) => { const i = setup.installed(); return i && asrFor(i, language === undefined ? spokenSetting(settings()) : language === 'en' ? 'en' : 'multi') }
  hookTranscription({ store, modelPath: (language) => asrNow(language)?.path, smallerModels: () => setup.installed()?.smallerAsr ?? [],
    beforeLoad: () => queue.beforeSpeech(),
    parakeet: () => { const i = setup.installed(); return i?.parakeet && i.lid && !parakeetOff() ? { model: i.parakeet, lid: i.lid } : undefined },
    parakeetOff, wantWhisper: () => setup.wantWhisper(), weakWhisper: (id) => rereads?.note(id),
    uncovered: () => { if (!settings().asrWhisperWanted) updateSettings(settingsFile, { asrWhisperWanted: true }); setup.wantWhisper() },
    cpuOnly: (language) => !!asrNow(language)?.cpu, afterMeeting: () => !!asrNow()?.afterMeeting,
    send: () => {}, warn: (code) => console.warn('ASR', `warning: ${code}`), pidFile: join(profile, 'whisper-server.pid'),
    queued: () => { void savedTranscriptions.pump() }, meetingDir, spoken: () => spokenSetting(settings()),
    speech: { host: { platform: process.platform, arch: process.arch, osRelease: isFake() ? '24.0.0' : os.release() }, binary: audioHelperPath(), ui: uiLocale, last: () => store.lastLanguage() },
  })

  // who is who by voice, once a meeting is over (a room on one mic): Yogurt's voice model, downloaded once setup is done
  const speakersApart = () => speakersOn(settings()) && (!isFake() || process.env.YOGURT_FAKE_VOICES === '1')
  const voicesModel = voiceModel({ item: bundledCatalog.voices, dir: modelsFolder(), download: isFake() ? fakeDownloadDeps() : downloadDeps(), on: speakersApart, ready: () => !isFake() && setup.state.phase === 'ready' })
  const voices = hookVoices({
    store, queue, on: speakersApart, model: voicesModel.path, myNames: () => [me()], off: isFake() && process.env.YOGURT_FAKE_VOICES !== '1', fake: isFake(),
    trackFile: (id, track) => trackFile(meetingDir(id), track, audioKinds),
    passed: passedMeetings(join(profile, 'voices-passed.json')),
    meetings: () => store.meetings({ limit: 1000 }).filter((m) => m.state === 'stopped' || m.state === 'done').map((m) => m.id),
    helper: audioHelperPath, tellApart: voicesProcess(join(o.workerDir, 'voices.js')),
    changed: (id) => notes.applyPeople(id),
  })
  setup.onState(() => { if (setup.state.phase === 'ready') void voicesModel.ensure().then(() => voices.catchUp()) })
  onMeetingStopSaved((m) => {
    if (m.transcriptionDeferred) return
    void recordingFinished(m.id).then(() => transcriptFinished(m.id)).then(() => voices.run(m.id)).then(() => voices.catchUp()).catch((e) => console.error('voices: could not start after the meeting', e))
  })

  const notes = hookNotes({
    store, queue, model, language: meetingLanguage, onStop: onMeetingStopSaved, me, voiced: (id) => voices.forSummary(id),
    transcribed: async (id) => { await recordingFinished(id); await transcriptFinished(id) },
    send: () => {}, changed: (id) => console.info('NOTES', `written meeting=${id}`),
  })

  // after the call: each meeting is read from its saved recording once the speech models are in
  const savedTranscriptions = createSavedTranscriptions({
    store, ready: () => !!setup.installed()?.asr, recording: () => !!activeMeeting() || finishing, live: transcriptOpen,
    tracks: async (id) => {
      await recordingSettled(id)
      const tracks: Partial<Record<Track, AsyncIterable<Float32Array>>> = {}
      for (const track of ['me', 'them'] as const) {
        const file = trackFile(meetingDir(id), track, audioKinds)
        if (file?.endsWith('.wav')) tracks[track] = uploadedAudio(file)
        else if (file) tracks[track] = helperDecode(audioHelperPath(), file)
      }
      return tracks
    },
    transcribe: (id, tracks, options) => transcribeRecorded(id, tracks, undefined, options),
    changed: () => {}, transcribed: (id) => { void voices.run(id) },
    summarize: (id) => { void voices.forSummary(id).then(() => notes.writeAgain(id)) },
  })
  rereads = createRereads({
    load: () => settings().asrReread ?? [], save: (ids) => { updateSettings(settingsFile, { asrReread: ids }) },
    ready: () => { const i = setup.installed(); return !!i?.lid && i.asr !== i.lid },
    meeting: (id) => {
      const m = store.meeting(id)
      if (!m || m.trashedAt != null) return null
      return { busy: m.state === 'recording' || transcriptOpen(id) || savedTranscriptions.owns(id) || !!m.transcriptionPending, audio: (['me', 'them'] as const).some((t) => !!trackFile(meetingDir(id), t, audioKinds)) }
    },
    start: (id) => savedTranscriptions.start(id, true),
  })
  setup.onWhisper(() => void rereads?.run())
  onMeetingStart((m) => { store.clearTranscriptionState(m.id); savedTranscriptions.pause() })
  // recordings a crash cut into parts are joined again before any of them is transcribed; then unfinished work carries on
  const rejoined = rejoinInterrupted(join(profile, 'meetings'), async (dir) => {
    const id = dir.split(/[\\/]/).pop()!, m = store.meeting(id)
    if (!m || m.trashedAt != null || activeMeeting()) return
    await joinParts(dir)
  }).catch((e) => console.warn('audio startup repair retained its files', e))
  const resumeTranscripts = () => void rejoined.then(() => { if (!finishing) savedTranscriptions.resume() })
  onMeetingStopSaved((m) => {
    resumeTranscripts()
    void recordingFinished(m.id).then(() => transcriptFinished(m.id)).then(() => rereads?.run()).catch((e) => console.error('reading a meeting again failed', e))
  })
  let caughtUp = false
  setup.onState((s) => {
    resumeTranscripts()
    if (s.phase === 'ready' && !caughtUp) { caughtUp = true; void rejoined.then(() => { notes.recover(); void rereads?.run() }) }
  })
  // a profile with models already here: they are checked now, so a meeting left unfinished by a stop carries on
  if (existsSync(modelsFolder())) ensureModels()

  return {
    store, setup, voicesModel, settingsFile,
    /** the models' state; 'idle' until the first recording needs them (nothing is checked or downloaded before) */
    models: () => setupStarted ? asKefir(setup.state) : { phase: 'idle' as const },
    /** a meeting being recorded, or null */
    active: activeMeeting,
    /** starts recording (the models start downloading the first time) */
    start(p: { title?: string; app?: string | null }) {
      ensureModels()
      return startMeeting({ title: p.title?.trim() || 'Meeting', event: null, app: p.app ?? null })
    },
    stop(id: string, by: 'note' | 'call-ended' | 'quit' = 'note') { return stopMeeting(id, by) },
    remove: (id: unknown) => stopSavePending(String(id)) ? Promise.resolve('save-pending' as const) : deleteMeeting(id, {
      store, dirOf: meetingDir, cancel: (id) => queue.cancel(id),
      settle: async (id) => { await Promise.all([recordingFinished(id), transcriptFinished(id), voices.settled(id)]) },
      removed: (id) => console.info(`MEETING deleted meeting=${id}`),
    }),
    /** a clean stop: the recording is ended and saved, the helpers and engines are let go; unfinished work resumes next start */
    async shutdown() {
      finishing = true
      retrying.stop()
      savedTranscriptions.shutdown()
      const m = activeMeeting()
      if (m) stopMeeting(m.id, 'quit')
      await settleRecording()
      await settleTranscription()
      stopTranscriptionServer(); stopTiming()
      engine.dispose()
      store.db.close()
    },
  }
}
