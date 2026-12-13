/**
 * What `electron` is in Kefir's build (kefir.vite.config.ts): nothing. Yogurt's modules that still import it check for
 * what they use (paths.ts: app, engine.ts: utilityProcess) and go without Electron when it is missing. The others are
 * named only so modules kefird takes a helper from (updates.ts: updateCheckDue) can be imported; nothing calls them.
 */
export const app = undefined
export const utilityProcess = undefined
export const BrowserWindow = undefined
export const ipcMain = undefined
export const net = undefined
export const Notification = undefined
export default { app, utilityProcess }
