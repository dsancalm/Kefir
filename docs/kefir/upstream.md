<div align="center"><strong>English</strong><span> · </span><a href="upstream.es.md">Español</a></div>

# Bringing in changes from Yogurt

Kefir keeps Yogurt's history, so Yogurt's changes come in with a normal merge.

One-time setup in your clone:

```sh
git remote add upstream https://github.com/FrigadeHQ/yogurt.git
git config merge.ours.driver true   # lets .gitattributes keep Kefir's README and LICENSE
```

Every two weeks or so:

```sh
git fetch upstream
git switch -c merge/upstream-$(date +%Y%m%d) main
git merge upstream/main
```

- `README.md`, `README.es.md` and `LICENSE` keep Kefir's version automatically. Because of that, check whether Yogurt changed its licence (`git diff $(git merge-base main upstream/main) upstream/main -- LICENSE`, run before merging into `main`). If it did, update the part of Kefir's `LICENSE` about Yogurt's code by hand.
- Yogurt's translated READMEs (`README.de.md` and the rest) were removed in Kefir. If the merge brings one back or reports a conflict on one, remove it again with `git rm`.
- Do not push tags from Yogurt (`git push --tags`): Kefir's releases use their own `v*` tags.
- Open a pull request; Kefir's CI must pass before merging.

## Yogurt's GitHub workflows

Yogurt's workflows (`ci.yml`, `release.yml`, `preview.yml` and the rest) stay in `.github/workflows` so merges stay simple, but they are meant for Yogurt's own repository. Disable them in this repository under **Actions**, keeping only **Kefir CI** and **Kefir release** enabled. `release.yml` matters most: it runs on any `v*` tag, as Kefir's own `kefir-release.yml` does ([release.md](release.md)).

## Yogurt files Kefir changes

Kefir runs Yogurt's core (`app/src/main`) in plain Node, without Electron, with a few small edits. If a merge conflicts in one of these files, take Yogurt's version and apply the Kefir edit again:

- `app/src/main/paths.ts`: outside Electron, `userDataDir()` is Kefir's own profile (`~/Library/Application Support/Kefir`, `~/.local/share/kefir`).
- `app/src/main/engine.ts` and `app/src/engine/worker.ts`: the notes engine runs in a `child_process.fork` outside Electron (`forkWorker`), whose output goes to kefird's log.
- `app/src/main/voices/process.ts` and `app/src/main/voices/worker.ts`: telling voices apart runs in a process from `forkWorker` too, and the worker answers over Node's own channel when there is no `parentPort`.
- The modules that looked in `process.resourcesPath` (`capture.ts`, `calendar.ts`, `vocab.ts`, `notificationBridge.ts`, `asr/server.ts`, `asr/speedCheck.ts`, `mcp/index.ts`) use `inResources()` from `app/src/main/resources.ts` instead.

After a merge, look for new uses that need the same edit: `grep -rn "resourcesPath\|utilityProcess" app/src/main`. The ones left in `index.ts` and in the window, tray and dictation code are expected: kefird (`packages/daemon`) does not use them. The CI steps "Yogurt's core in plain Node" and "kefird records a meeting end to end" fail if the meeting core or the daemon stop working without Electron. kefird wires the core itself (`packages/daemon/src/core.ts`, a cut-down `index.ts`): when a merge changes how `index.ts` wires the meeting core (capture, transcription, voices, notes, setup), carry the change over. The CLI (`packages/cli`) reuses Yogurt's Markdown export (`shared/exportNotes.ts`) and its Spanish texts (`shared/locales/es.json`); the step "kefir CLI end to end" fails if a merge changes either in a way the CLI does not expect.

Kefir's package (`packages/release/package.mjs`) builds `kefir-audio` and `kefir-mac` again with Kefir's own `Info.plist` (`packages/release/macos`), using the same `swiftc` command as `app/scripts/native.sh`. When a merge changes that command, the Swift files a helper is built from, or the permission texts in Yogurt's `Info.plist` files, carry the change over. The package takes app/package.json's `dependencies` as they are: a new one is shipped by itself, and the package fails if the build imports a package that is not among them.

### Kefir's names

Nothing Kefir installs or runs is called Yogurt; the source folders and files keep Yogurt's names, so its changes still merge. A merge that conflicts on one of these lines keeps Kefir's name:

- The helpers are `kefir-audio`, `kefir-mac`, `kefir-system` and `libkefir-bigalloc.so` (built from `app/native/yogurt-*` and `app/native/bigalloc`: `app/scripts/native.mjs`, `native.sh`, the crates' `Cargo.toml` and `Cargo.lock`, `app/src/shared/platform.ts`, `engine.ts`). The names they give the system (PulseAudio's client, the Core Audio tap and aggregate device, the Ogg vendor) are Kefir, and `detect.ts` knows its own recorder by them.
- Environment variables are `KEFIR_*` (Yogurt's `YOGURT_*`); the profile's database is `kefir.db`. A backup keeps Yogurt's format, with `yogurt.db` inside the zip, so each can read the other's.
- What Yogurt's modules say (messages, errors, logs, locale tables) says Kefir: `app/kefir.vite.config.ts` turns "Yogurt" into "Kefir" in `app/src` as it builds, without changing those files.

After a merge: `git grep -n "YOGURT_\|yogurt-audio\|yogurt-mac\|yogurt-system\|yogurt\.db" -- app/src app/scripts packages` shows new uses to rename, and `git grep -n "\"[^\"]*Yogurt" -- app/native` new messages in the helpers (the build changes only `app/src`) (the folder names `app/native/yogurt-*`, the backup's `yogurt.db` in `backup.ts` and the Electron app's `yogurt-audio://` scheme stay).
