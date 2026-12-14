/**
 * kefir, Kefir's command line (app/out/kefir/kefir.js once built, see app/kefir.vite.config.ts). `kefir help` lists the
 * commands; they talk to kefird (app/out/kefir/kefird.js, next to it), which `kefir daemon start` starts.
 */
import { run } from './run'

process.exitCode = await run(process.argv.slice(2))
