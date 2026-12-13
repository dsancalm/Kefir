/**
 * What `electron` is in Kefir's build (kefir.vite.config.ts): nothing. Yogurt's modules that still import it check for
 * what they use (paths.ts: app, engine.ts: utilityProcess) and go without Electron when it is missing.
 */
export const app = undefined
export const utilityProcess = undefined
export default { app, utilityProcess }
