import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// as in Kefir's build (app/kefir.vite.config.ts): `electron` is an empty stand-in, so Yogurt's modules run as in plain Node
export default defineConfig({
  resolve: { alias: { electron: resolve(import.meta.dirname, '../../app/src/kefir/electron.ts') } },
  test: { include: ['test/**/*.test.ts'], testTimeout: 10_000 },
})
