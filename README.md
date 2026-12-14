<div align="center"><strong>English</strong><span> · </span><a href="README.es.md">Español</a></div>
<br />

# Kefir

Private, local meeting notes from the terminal. Kefir records your microphone and the call's audio without a bot joining the meeting, transcribes it when the meeting ends and writes a summary, all on your own computer.

Kefir is a light, terminal-only version of [Yogurt](https://github.com/FrigadeHQ/yogurt) by Frigade: it keeps Yogurt's recording, speech recognition and summaries, and drops the desktop app. It is not affiliated with Frigade, nor with the Kefir.js library.

> **Status:** early. 0.1 is the first version, being tested on macOS. See the [plan](#roadmap) below.

## Install

```sh
curl -fsSL https://github.com/dsancalm/kefir/releases/latest/download/install.sh | sh
```

It installs Kefir for your user in `~/.kefir`, with Node.js inside (nothing else to install, no `sudo`), checked against the release's checksums, and links the `kefir` command in `~/.local/bin` (it tells you how to add that folder to your `PATH` if it is not there). Then:

```sh
kefir daemon install   # kefird starts at login; or kefir daemon start, for this session only
kefir doctor           # what Kefir needs, checked
kefir start            # the first recording downloads the models
```

- **Updates:** kefird checks once a day and `kefir status` says when there is a new version; `kefir update` installs it (the version before stays in `~/.kefir/versions`; `kefir update --to <version>` installs a given one, such as a beta, or goes back after a backup: [docs/kefir/release.md](docs/kefir/release.md)).
- **macOS:** Kefir is not signed by Apple. Installed with the command above it runs as it is; a package downloaded with a browser needs `xattr -dr com.apple.quarantine <folder>` first. macOS asks for the microphone and the system audio the first time Kefir records, for Kefir: kefird runs under `Kefir.app`, in the installed package; `kefir doctor` says what is missing.
- **Where it keeps things:** everything is in `~/.kefir`: the versions, your meetings, the models, the logs and the backups `kefir update --to` makes before going back.
- **Uninstall:** `kefir daemon stop; kefir daemon uninstall; rm -rf ~/.kefir ~/.local/bin/kefir`. That removes your meetings and the models too: move out of `~/.kefir` (or save with `kefir backup export <file.zip>`) whatever you want to keep first. Kefir 0.1.0 kept its profile in `~/Library/Application Support/Kefir` (Linux: `~/.local/share/kefir`); 0.1.1 and later don't read it, so move what you want from it into `~/.kefir` with kefird stopped, or delete it. On a Mac, remove Kefir from System Settings → Privacy & Security (Microphone, Screen & System Audio Recording) if you like.

## What it does (v0.1)

- `kefir start` / `kefir stop` / `kefir status`: record the microphone and the system audio.
- Transcription after each meeting, with the same models and languages as Yogurt (Parakeet, Whisper and, on macOS, Apple Speech), and speakers told apart by voice.
- A summary written by a local model through llama.cpp.
- `kefir list`, `show`, `export` (Markdown, JSON, text) and `rm`.
- Models chosen for your computer and downloaded automatically the first time they are needed.
- Call detection (Teams, Zoom, Meet and others): off, notify, or record automatically.
- Backups compatible with Yogurt's, and updates from this repository's releases (`kefir update`).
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
