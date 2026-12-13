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

- `README.md`, `README.es.md` and `LICENSE` keep Kefir's version automatically.
- Yogurt's translated READMEs (`README.de.md` and the rest) were removed in Kefir. If the merge brings one back or reports a conflict on one, remove it again with `git rm`.
- Do not push tags from Yogurt (`git push --tags`): Kefir's releases use their own `v*` tags.
- Open a pull request; Kefir's CI must pass before merging.

## Yogurt's GitHub workflows

Yogurt's workflows (`ci.yml`, `release.yml`, `preview.yml` and the rest) stay in `.github/workflows` so merges stay simple, but they are meant for Yogurt's own repository. Disable them in this repository under **Actions**, keeping only **Kefir CI** enabled. `release.yml` matters most: it runs on any `v*` tag.

## Yogurt files Kefir changes

Kefir runs Yogurt's core (`app/src/main`) in plain Node, without Electron, with a few small edits. If a merge conflicts in one of these files, take Yogurt's version and apply the Kefir edit again:

- `app/src/main/paths.ts`: outside Electron, `userDataDir()` is Kefir's own profile (`~/Library/Application Support/Kefir`, `~/.local/share/kefir`).
- `app/src/main/engine.ts` and `app/src/engine/worker.ts`: the notes engine runs in a `child_process.fork` outside Electron (`forkWorker`).
- The modules that looked in `process.resourcesPath` (`capture.ts`, `calendar.ts`, `vocab.ts`, `notificationBridge.ts`, `asr/server.ts`, `asr/speedCheck.ts`, `mcp/index.ts`) use `inResources()` from `app/src/main/resources.ts` instead.

After a merge, look for new uses that need the same edit: `grep -rn "resourcesPath\|utilityProcess" app/src/main`. The ones left in `index.ts` and in the window, tray, dictation and voices code are expected for now. The CI step "Yogurt's core in plain Node" fails if the meeting core stops working without Electron.
