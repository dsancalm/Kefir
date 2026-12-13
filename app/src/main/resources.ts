import { join } from 'node:path'

// Without Electron, so the modules that need it (store.ts reaches calendar.ts and vocab.ts) don't load Electron for it

/**
 * The folder with the helpers (bin/), the VAD model, the word list...: Electron's resources folder in the packaged app;
 * outside Electron (Kefir) KEFIR_RESOURCES when its launcher sets it. Undefined otherwise: callers then look next to the
 * build (resources/ in the repo), as in a dev run.
 */
export const resourcesDir = (): string | undefined => process.resourcesPath || process.env.KEFIR_RESOURCES || undefined
/** a file in resourcesDir(), when there is one */
export const inResources = (...parts: string[]): string | undefined => { const dir = resourcesDir(); return dir ? join(dir, ...parts) : undefined }
