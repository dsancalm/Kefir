<div align="center"><strong>English</strong><span> · </span><a href="cli.es.md">Español</a></div>

# kefir, Kefir's command line

`kefir` (`packages/cli`) is how you use Kefir. It talks only to [kefird](daemon.md), the daemon that records, transcribes and summarizes. It is installed with `install.sh` (see the [README](../../README.md#install)); from the repository it runs like this:

```sh
pnpm -C app native                                    # the native helpers, once
pnpm -C app exec vite build -c kefir.vite.config.ts   # builds app/out/kefir/kefir.js and kefird.js
alias kefir="node $PWD/app/out/kefir/kefir.js"
kefir daemon start
kefir start --title "Daily"
kefir stop
kefir show <id>
```

## Commands

| Command | What it does |
| --- | --- |
| `kefir start [--title "Daily"] [--mic <id>]` | Starts recording. The first recording downloads the models (`kefir status` shows the progress). `--mic` is remembered for the next ones. |
| `kefir stop` | Stops. The transcript and notes are written next. |
| `kefir status [--watch]` | What kefird is doing: the recording, model downloads, meetings being processed, call detection, a newer version. `--watch` refreshes each second until Ctrl+C (with `--json`, one JSON line each second). |
| `kefir list [--limit 20] [--search "budget"]` | Meetings, newest first, with the short id the other commands take. |
| `kefir show <id> [--notes\|--transcript]` | The meeting as Markdown: title, date, notes and transcript; or only one part. A meeting still being processed says so on stderr. |
| `kefir export <id> --format md\|json\|txt [-o file]` | Yogurt's Markdown export, the same as plain text, or everything as JSON. To the screen, or to a file written whole. `md` when `--format` is left out. |
| `kefir rm <id>` | Deletes the meeting and its recording. There is no undo. |
| `kefir devices` | The microphones; `*` marks the one chosen. |
| `kefir config get [key]` / `kefir config set <key> <value>` | `detect` (`off`, `notify`, `auto`), `mic` (an id from `kefir devices`, or `auto`), `spoken` (the meetings' language, such as `es`, or `multi`), `speakers` (`on`, `off`). |
| `kefir backup export <file.zip>` / `import <file.zip>` | A backup in Yogurt's format (a recording must be stopped first). kefird reads and writes the file: on a Mac, as a service it may need access to Desktop, Documents or Downloads; your home folder always works. |
| `kefir daemon start\|stop\|status\|logs [-n 100]` | kefird in the background. `start` uses the service when it is installed (and starts kefird by hand when the service can't be started). `stop` returns once kefird has saved the recording and exited; a kefird that does not answer gets `SIGTERM`. |
| `kefir daemon install\|uninstall` | kefird as a login service: launchd on macOS, `systemd --user` on Linux. An install that fails leaves nothing behind. |
| `kefir update [--check \| --to <version>]` | Installs the newest release from GitHub over a Kefir that `install.sh` installed: downloads this computer's package, checks it against the release's `SHA256SUMS`, unpacks it into `~/.kefir/versions/<version>` and tries it, then switches `~/.kefir/current` to it and starts kefird again on it (rewriting its service when installed as one). Nothing changes if the download, the check or the trial fails, and it refuses (exit 1) while a meeting is being recorded. A kefird installed as a service keeps the profile and settings it was installed with, except that from 0.1.1 on the profile is `~/.kefir` (an update from 0.1.0 does not move the old one: see the README). The version before is kept. `--to <version>` installs that version instead, newer or older (a beta, or back to a release, after kefird saves a backup of the meetings in `~/.kefir/backups`). `--check` only asks (through kefird). See [release.md](release.md). |
| `kefir doctor` | Checks Node, the profile, kefird, the helpers, the macOS microphone and call-audio permissions, the microphones and the models, and says how to fix what fails. |
| `kefir --version` | The version, and the licence of every model Kefir downloads. |

`<id>` is a meeting's id, or its start as `kefir list` shows it (at least 4 characters) when no other meeting starts the same way.

## Output, language and exit codes

- Every command takes `--json`: the answer as JSON on stdout; an error as `{"error":{"message","code"}}` on stderr.
- Messages are in Spanish when the computer is in Spanish (the Mac's language list; on Linux `LC_ALL`, `LC_MESSAGES` or `LANG`) and in English otherwise. Exported files use Yogurt's own Spanish or English headings.
- Exit codes: `0` done, `1` error (a refusal such as "Already recording", a wrong command line), `2` kefird is not running, is stopping, or does not answer in time (30 s; 10 s for `daemon` and `doctor`).

`node app/out/kefir/e2e-cli.js` runs the end-to-end check Kefir CI runs: the CLI drives a real kefird in fake mode.
