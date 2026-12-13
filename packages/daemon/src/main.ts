/**
 * kefird, Kefir's daemon (app/out/kefir/kefird.js once built, see app/kefir.vite.config.ts):
 *   kefird                run in the foreground (what the service runs, and `kefir daemon start`)
 *   kefird install        run it as a service of this session (launchd on a Mac, systemd --user on Linux)
 *   kefird uninstall      stop the service and remove it
 *   kefird --version
 * YOGURT_FAKE=1 runs it with Yogurt's stand-ins for the mic, the call and the models (tests).
 */
import { join } from 'node:path'
import { userDataDir } from '../../../app/src/main/paths'
import { runDaemon, VERSION } from './daemon'
import { install, uninstall } from './service'

/** what the service passes on from this environment, so it runs with the same profile and helpers as by hand */
const SERVICE_ENV = ['KEFIR_RESOURCES', 'YOGURT_MODELS_DIR', 'YOGURT_USER_DATA', 'XDG_DATA_HOME']

const command = process.argv[2] ?? 'run'
try {
  if (command === 'run') await runDaemon({ workerDir: __dirname })
  else if (command === '--version' || command === 'version') console.log(VERSION)
  else if (command === 'install') {
    const env = Object.fromEntries(SERVICE_ENV.flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])))
    const file = install({ node: process.execPath, script: process.argv[1], env }, { logDir: join(userDataDir(), 'logs') })
    console.log(`kefird is installed as a service (${file}) and running`)
  } else if (command === 'uninstall') {
    const file = uninstall()
    console.log(file ? `kefird's service is stopped and removed (${file})` : 'kefird was not installed as a service')
  } else {
    console.error(`unknown command: ${command}\nusage: kefird [run|install|uninstall|--version]`)
    process.exit(1)
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
