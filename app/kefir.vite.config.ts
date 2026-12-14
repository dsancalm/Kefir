import { resolve, sep } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import app from './package.json'

/**
 * Kefir: Yogurt's core (src/main) built for plain Node, without Electron, into out/kefir/ (next to out/main, so the
 * paths main's modules take from __dirname, such as ../../resources and ../../e2e/fixtures, find the same folders).
 * ES modules (node-llama-cpp can't be required), with __dirname and require put in front as electron-vite does for
 * out/main. Packages stay in node_modules; `electron` is an empty stand-in.
 *   pnpm -C app exec vite build -c kefir.vite.config.ts && KEFIR_FAKE=1 node app/out/kefir/smoke.js
 * kefird (packages/daemon) is built here too, as out/kefir/kefird.js, with the workers it forks (engine.js, voices.js)
 * and its end-to-end check (e2e-meeting.js); the CLI (packages/cli) as out/kefir/kefir.js, with its own (e2e-cli.js).
 * As electron-vite does for the app, only app/package.json's dependencies stay in node_modules (native code, big
 * packages); everything else is bundled, so a Kefir release ships just those (packages/release/package.mjs).
 */
const cjsShim = [
  "import __kefir_module__ from 'node:module'",
  'const __filename = import.meta.filename',
  'const __dirname = import.meta.dirname',
  'const require = __kefir_module__.createRequire(import.meta.url)',
].join('\n')

/**
 * Kefir's name in what Yogurt's modules say (app/src: messages, errors, logs and the locale tables): every "Yogurt" in
 * their code becomes "Kefir" in this build, without changing their files (so Yogurt's changes still merge). Kefir's own
 * code (packages/) names Yogurt only where it means Yogurt, and is left as it is.
 */
const kefirName: Plugin = {
  name: 'kefir-name',
  enforce: 'post',
  transform(code, id) {
    if (!id.startsWith(resolve(import.meta.dirname, 'src') + sep) || !code.includes('Yogurt')) return null
    return { code: code.replaceAll('Yogurt', 'Kefir'), map: null }
  },
}

export default defineConfig({
  plugins: [kefirName],
  resolve: { alias: { electron: resolve(import.meta.dirname, 'src/kefir/electron.ts') } },
  ssr: { noExternal: true, external: Object.keys(app.dependencies) },
  build: {
    ssr: true,
    outDir: 'out/kefir',
    emptyOutDir: true,
    target: 'node24',
    minify: false,
    // the packages bundled in (yauzl, yazl, zod and what they use) have their licences written next to the bundle,
    // as electron.vite.config.ts does for the app
    license: { fileName: 'LICENSES.txt' },
    rollupOptions: {
      input: {
        smoke: resolve(import.meta.dirname, 'src/kefir/smoke.ts'), kefird: resolve(import.meta.dirname, '../packages/daemon/src/main.ts'),
        'e2e-meeting': resolve(import.meta.dirname, '../packages/daemon/e2e/meeting.ts'),
        kefir: resolve(import.meta.dirname, '../packages/cli/src/main.ts'), 'e2e-cli': resolve(import.meta.dirname, '../packages/cli/e2e/cli.ts'),
        engine: resolve(import.meta.dirname, 'src/engine/worker.ts'), voices: resolve(import.meta.dirname, 'src/main/voices/worker.ts'),
      },
      output: { format: 'es', entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js', banner: cjsShim },
    },
  },
})
