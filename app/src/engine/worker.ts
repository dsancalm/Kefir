import { createLlm } from './llm'
import { createHandler } from './handler'
import type { EngineEvent, EngineRequest } from '../shared/engine-protocol'

/**
 * The notes model's process: requests from the main process (src/main/engine.ts). In the app it is an Electron utility
 * process (parentPort); outside Electron (Kefir) a child_process.fork, with Node's own message channel.
 */
const port = process.parentPort
const send = (e: EngineEvent) => { if (port) port.postMessage(e); else process.send?.(e) }
const handle = createHandler(createLlm({ log: (level, text) => send({ type: 'log', level, text }) }), send)
if (port) port.on('message', ({ data }: { data: EngineRequest }) => { void handle(data) })
else {
  process.on('message', (data) => { void handle(data as EngineRequest) })
  // the process that forked it is gone: nothing will ask again, and the model must not stay in memory
  process.on('disconnect', () => process.exit(0))
}
