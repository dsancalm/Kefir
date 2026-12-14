<div align="center"><strong>English</strong><span> · </span><a href="daemon.es.md">Español</a></div>

# kefird, Kefir's daemon

`kefird` (`packages/daemon`) runs Yogurt's meeting core without Electron and serves it on a local socket. The [`kefir` CLI](cli.md) talks only to it.

```sh
pnpm -C app native                                    # the native helpers, once
pnpm -C app exec vite build -c kefir.vite.config.ts   # builds app/out/kefir/kefird.js
node app/out/kefir/kefird.js                          # in the foreground; `kill <pid>` stops it cleanly
node app/out/kefir/kefird.js install                  # as a service: launchd (macOS) or systemd --user (Linux)
node app/out/kefir/kefird.js uninstall
```

`YOGURT_FAKE=1` runs it with Yogurt's stand-ins for the mic, the call and the models. `node app/out/kefir/e2e-meeting.js` runs the end-to-end check Kefir CI runs.

## What it does

- **Profile:** `~/Library/Application Support/Kefir` (macOS) or `~/.local/share/kefir` (Linux), mode `0700`. One `kefird` per profile (`kefird.pid`); a second one exits with 0.
- **Recording:** the mic and the call with Yogurt's helpers. When it stops, the recording is transcribed (never live) and the notes are written. As in Yogurt, voices are told apart (Speaker 1, 2…) in a room recorded on one mic; on a call the other side stays one speaker until names come from the call window (v1.1).
- **Models:** picked for the computer as Yogurt does, and downloaded the first time a recording needs them. `status` shows the progress. A failed download is tried again by itself (after 1, 5, then every 10 minutes) and at the next `start`. Downloads use Node's own `fetch`, without Yogurt's system-proxy support.
- **Call detection** (`detect`): `off`, `notify` (default: a notification when a call starts) or `auto` (records the call). A recording of a call (started by `auto`, or by `start` while a call app holds the mic) stops by itself when the call ends; one started with no call on the mic never does.
- **Logs:** `logs/kefird.log`, at most two files of 4 MB.
- **Stopping:** `SIGTERM`, `SIGINT` or `shutdown` stop any recording and save it; unfinished transcripts and notes carry on at the next start. Ctrl+C in a terminal also reaches the recorder, so the last seconds can be lost: stop a foreground `kefird` with `kill`. Recordings are kept, as Yogurt does by default.
- **Updates:** once a day it asks GitHub Releases for Kefir's newest version (`KEFIR_NO_UPDATE_CHECK=1` turns it off). Installing is `kefir update`.

## API

JSON-RPC 2.0 on `kefir.sock` in the profile (mode `0600`), one JSON message per line each way (no batches). Errors: code `1` when the request is refused (for example "Already recording"), JSON-RPC's own negative codes otherwise. While kefird stops (saving a recording) only `ping` is answered; everything else gets code `1` "kefird is stopping" with data `{"stopping": true}`, and a kefird started meanwhile leaves: wait for the process to exit before starting it again (`kefir daemon stop` does).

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
| `doctor` | | the helpers this build runs, and on a Mac the microphone and call-audio permissions as kefird has them |
| `shutdown` | | stops cleanly |
