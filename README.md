<div align="center"><strong>English</strong><span> · </span><a href="README.es.md">Español</a></div>
<br />

# Kefir

Private, local meeting notes from the terminal. Kefir records your microphone and the call's audio without a bot joining the meeting, transcribes it when the meeting ends and writes a summary, all on your own computer.

Kefir is a light, terminal-only version of [Yogurt](https://github.com/FrigadeHQ/yogurt) by Frigade: it keeps Yogurt's recording, speech recognition and summaries, and drops the desktop app. It is not affiliated with Frigade, nor with the Kefir.js library.

> **Status:** in development. There is no release yet. See the [plan](#roadmap) below.

## What it will do (v0.1)

- `kefir start` / `kefir stop` / `kefir status`: record the microphone and the system audio.
- Transcription after each meeting, with the same models and languages as Yogurt (Parakeet, Whisper and, on macOS, Apple Speech), and speakers told apart by voice.
- A summary written by a local model through llama.cpp.
- `kefir list`, `show`, `export` (Markdown, JSON, text) and `rm`.
- Models chosen for your computer and downloaded automatically the first time they are needed.
- Call detection (Teams, Zoom, Meet and others): off, notify, or record automatically.
- Backups compatible with Yogurt's, and update checks against this repository's releases.
- A background daemon (`kefird`) that you start by hand or install as a login service (launchd or systemd), and remove the same way.
- English or Spanish messages, following your system language.

The commands are described in [docs/kefir/cli.md](docs/kefir/cli.md).

## Platforms

- macOS 14.4 or later on Apple silicon.
- Linux x86_64 with PipeWire (Ubuntu 24.04+, Fedora 40+).

## Roadmap

1. Repository, licence and CI.
2. Run Yogurt's recording, speech and summary code without Electron.
3. The `kefird` daemon.
4. The `kefir` CLI.
5. Kefir branding, packaging and releases.
6. Real-world test on macOS with Microsoft Teams.

## Models and credits

Kefir uses the same models as Yogurt and downloads them from their publishers. Transcription uses Parakeet TDT 0.6B v3 (NVIDIA, CC BY 4.0) for the 25 languages it covers and Whisper (MIT) for the rest, both through whisper.cpp; on supported Macs, Apple SpeechAnalyzer too. Speakers are told apart by voice with TitaNet Large (NVIDIA, CC BY 4.0) through sherpa-onnx and ONNX Runtime. Summaries use a local open-weight model from the Gemma 4, gpt-oss or Qwen3 families (Apache-2.0), run through llama.cpp. Full credits are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Licence

What Kefir adds to Yogurt (the CLI, the daemon and the other parts listed in [LICENSE](LICENSE)) is under the MIT License with the [Commons Clause](https://commonsclause.com/): you may use, change and share it, but not sell it or a service whose value comes substantially from it. Yogurt's own code stays under the plain MIT License, here as in [the upstream repository](https://github.com/FrigadeHQ/yogurt). Because Kefir as a whole includes Commons Clause code, it is source-available rather than open source as the OSI defines it. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); models keep their own licences.
