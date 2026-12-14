<div align="center"><strong>English</strong><span> · </span><a href="release.es.md">Español</a></div>

# Kefir's releases

A release is one package per system, with Node.js inside, plus `SHA256SUMS` and `install.sh`, on GitHub Releases:

| File | What it is |
| --- | --- |
| `kefir-darwin-arm64.tar.gz` | macOS 14.4 or later, Apple silicon |
| `kefir-linux-x64.tar.gz` | Linux x86_64 (glibc 2.39 or later: Ubuntu 24.04, Fedora 40) |
| `SHA256SUMS` | the packages' sha256, checked by `install.sh` and `kefir update` |
| `install.sh` | the one-line install in the README |

The names never change, so `releases/latest/download/<file>` always gives the newest one.

## Making one

1. Give `packages/cli/package.json` and `packages/daemon/package.json` the new version (both the same) and merge it into `main`.
2. Tag that commit and push the tag: `git tag v0.1.0 && git push origin v0.1.0`.
3. **Kefir release** (`.github/workflows/kefir-release.yml`) builds both packages with every helper, installs and updates each one end to end (`packages/release/e2e.mjs`), and makes a **draft** release with the four files.
4. Check the draft on GitHub and publish it. Until then nobody sees it: `install.sh` and `kefir update` read `releases/latest`, which leaves drafts out.

A version with a hyphen, such as `0.2.0-beta.1`, is a pre-release: the draft is marked as one (check that "Set as a pre-release" is still ticked when publishing it; whether publishing keeps it is not yet checked), and GitHub never makes a pre-release the latest, so nobody gets it by `install.sh` or `kefir update`. It is installed by name: `kefir update --to 0.2.0-beta.1` over an installed Kefir, or `KEFIR_VERSION=0.2.0-beta.1` for `install.sh`; its notes say so. A pre-release comes before its release (`0.2.0-beta.1` < `0.2.0`), so `kefir update` offers `0.2.0` to a beta's users once it is out.

Run by hand (Actions → Kefir release → Run workflow) it only builds, and attaches the packages to the run. Without git at hand (from a phone, say), step 2 can be done there too: run it on `main` with **release** ticked, and it tags that commit `v<version>` (the version in `packages/cli/package.json`) and makes the draft as in step 3. Yogurt's own `release.yml` also starts on `v*` tags, so it must stay disabled ([upstream.md](upstream.md)).

## What is in a package

```
kefir-<version>-<target>/
  bin/kefir              the command: runs app/out/kefir/kefir.js with node/bin/node (packages/release/kefir.sh)
  node/                  Node.js (the version and sha256 pinned in package.mjs) and its licence
  app/out/kefir/         kefir, kefird and their workers (app/kefir.vite.config.ts), and LICENSES.txt for the npm
                         packages bundled into them
  app/node_modules/      app/package.json's dependencies, with this system's prebuilt binaries only
  app/resources/         the helpers, the VAD model, the speed check's clip, the licences (Linux: the word list)
  Kefir.app/             (macOS) the program kefird runs under, so the permissions are Kefir's
  kefir-release.json     version, target and commit
  LICENSE, THIRD_PARTY_NOTICES.md, README.md, README.es.md
```

- On macOS `kefir-audio` (the recorder) and `kefir-mac` are built with Kefir's `Info.plist` (`packages/release/macos`), so that the permission prompts can speak of Kefir, and signed ad hoc as `io.github.dsancalm.kefir.audio-helper` and `io.github.dsancalm.kefir.mac-helper`. macOS asks for a permission for the *responsible* process of what records, not for the helper: run straight by launchd that was the Node.js from nodejs.org, whose hardened runtime lacks the audio-input entitlement, so the microphone was refused without asking (found in phase 6; Apple's [Configuring the hardened runtime](https://developer.apple.com/documentation/xcode/configuring-the-hardened-runtime) says the hardened runtime needs that entitlement for the microphone). So kefird runs under `Kefir.app` (`packages/release/macos/launcher.c`, with `app.plist` as its Info.plist): a small program, signed ad hoc as `io.github.dsancalm.kefir` without the hardened runtime, that starts itself again as responsible for itself and runs node with kefird as its child, both as a service and with `kefir daemon start`. The permissions are asked for and kept for Kefir, and Login Items should show Kefir (to be confirmed on a Mac). `e2e.mjs` checks with `launchctl procinfo` that kefird's responsible process is `Kefir.app`. There is no Apple Developer ID: macOS may ask for the permissions again after an update that changes `Kefir.app`, since the signature is its build's.
- On Linux the notes model's CUDA builds of node-llama-cpp are left out (about 520 MB); an NVIDIA card is used through Vulkan.
- `node packages/release/package.mjs` makes the package for the computer it runs on, after `pnpm install`, `pnpm -C app native` and the Kefir build; `node packages/release/e2e.mjs` checks it. Kefir CI runs both on every pull request (on Linux with `--partial`, without whisper-server and parakeet-server, which it does not build).

## Installed

`install.sh` puts a package in `~/.kefir/versions/<version>`, points the link `~/.kefir/current` at it and links `~/.local/bin/kefir` to `~/.kefir/current/bin/kefir`. `KEFIR_HOME`, `KEFIR_BIN_DIR` and `KEFIR_VERSION` (for a first install) change where and what. It checks the system first: macOS 14.4 on Apple silicon (also from a shell under Rosetta), or Linux x86_64 with glibc 2.39. `kefir update` adds the new version beside it, switches `current` in one step and keeps the version before. kefird's service (`kefir daemon install`) names the version's own files, so `kefir update` writes it again. `kefir update --to <version>` installs a given version the same way, newer or older: a beta, or back to a release. Before going back, kefird saves a backup of the meetings in `~/.kefir/backups` (`kefir backup import` reads it), since an older version may not read what a newer one wrote. Going back without downloading, and without that backup: `kefir daemon stop`, then `ln -sfn versions/<version> ~/.kefir/current`, then `kefir daemon install` if kefird runs as a service (or `kefir daemon start`).
