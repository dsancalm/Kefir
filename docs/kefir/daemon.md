<div align="center"><strong>English</strong><span> · </span><a href="daemon.es.md">Español</a></div>

# kefird, Kefir's daemon

`kefird` (`packages/daemon`) runs Yogurt's meeting core without Electron and serves it on a local socket. The `kefir` CLI talks only to it.

```sh
pnpm -C app native                                    # the native helpers, once
pnpm -C app exec vite build -c kefir.vite.config.ts   # builds app/out/kefir/kefird.js
node app/out/kefir/kefird.js                          # in the foreground; Ctrl+C stops it cleanly
node app/out/kefir/kefird.js install                  # as a service: launchd (macOS) or systemd --user (Linux)
node app/out/kefir/kefird.js uninstall
```

`YOGURT_FAKE=1` runs it with Yogurt's stand-ins for the mic, the call and the models. `node app/out/kefir/e2e-meeting.js` runs the end-to-end check Kefir CI runs.

## What it does

- **Profile:** `~/Library/Application Support/Kefir` (macOS) or `~/.local/share/kefir` (Linux), mode `0700`. One `kefird` per profile (`kefird.pid`); a second one exits with 0.
- **Recording:** the mic and the call with Yogurt's helpers. When it stops, the recording is transcribed (never live), voices are told apart and the notes are written.
- **Models:** picked for the computer as Yogurt does, and downloaded the first time a recording needs them. `status` shows the progress.
- **Call detection** (`detect`): `off`, `notify` (default: a notification when a call starts) or `auto` (records the call). A recording tied to a call stops when the call ends.
- **Logs:** `logs/kefird.log`, at most two files of 4 MB.
- **Stopping:** `SIGTERM`, `SIGINT` or `shutdown` stop any recording and save it; unfinished transcripts and notes carry on at the next start.
- **Updates:** once a day it asks GitHub Releases for Kefir's newest version (`KEFIR_NO_UPDATE_CHECK=1` turns it off). Installing is `kefir update`.

## API

JSON-RPC 2.0 on `kefir.sock` in the profile (mode `0600`), one JSON message per line each way. Errors: code `1` when the request is refused (for example "Already recording"), JSON-RPC's own negative codes otherwise.

| Method | Params | Result |
| --- | --- | --- |
| `ping` | | `"pong"` |
| `version` | | version, Node, platform |
| `status` | | recording, model and voice-model progress, meetings being processed, detection, update |
| `start` | `title?`, `mic?` | the meeting started |
| `stop` | `id?` | the meeting stopped |
| `list` | `limit?`, `search?` | meetings, newest first |
| `show` | `id` | the meeting, its notes and transcript |
| `delete` | `id` | removes the meeting and its recording |
| `devices` | | the microphones and the one chosen |
| `config.get` | `key?` | `detect`, `mic`, `spoken`, `speakers` |
| `config.set` | `key`, `value` | the whole config |
| `backup.export` | `path` (absolute) | a zip in Yogurt's backup format |
| `backup.import` | `path` (absolute) | meetings added and skipped |
| `update.check` | | the newest version and whether it is newer |
| `shutdown` | | stops cleanly |
