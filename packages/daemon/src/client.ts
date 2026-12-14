import { createConnection } from 'node:net'

/** what kefird answered with instead of a result (rpc.ts): code 1 is a refused request, negative codes are JSON-RPC's own */
export class DaemonError extends Error {
  constructor(message: string, readonly code: number, readonly data?: unknown) { super(message) }
}
/** nothing answers on the socket: the daemon is not running (the CLI exits with 2 then) */
export class NoDaemonError extends Error {}
/** kefird is there but did not answer in time (hung, or far too busy): the CLI counts it as not available (exit 2) */
export class DaemonTimeoutError extends Error {}

/** One request to kefird over its socket, and its result */
export function call<T = unknown>(socketPath: string, method: string, params?: Record<string, unknown>, o: { timeoutMs?: number } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath)
    let buffer = '', connected = false
    const timer = setTimeout(() => finish(() => reject(new DaemonTimeoutError(`kefird did not answer ${method} in ${(o.timeoutMs ?? 30_000) / 1000} s`))), o.timeoutMs ?? 30_000)
    const finish = (fn: () => void) => { clearTimeout(timer); socket.destroy(); fn() }
    socket.setEncoding('utf8')
    socket.on('connect', () => {
      connected = true
      socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }) + '\n')
    })
    socket.on('data', (chunk: string) => {
      buffer += chunk
      const nl = buffer.indexOf('\n')
      if (nl < 0) return
      let msg: { result?: T; error?: { message: string; code: number; data?: unknown } }
      try { msg = JSON.parse(buffer.slice(0, nl)) } catch { finish(() => reject(new Error('kefird sent an answer that is not JSON'))); return }
      if (msg.error) { const err = msg.error; finish(() => reject(new DaemonError(err.message, err.code, err.data))) }
      else finish(() => resolve(msg.result as T))
    })
    socket.on('error', (e: NodeJS.ErrnoException) => finish(() => reject(!connected && ['ENOENT', 'ECONNREFUSED'].includes(e.code ?? '') ? new NoDaemonError('kefird is not running') : e)))
    socket.on('close', () => finish(() => reject(new Error('kefird closed the connection'))))
  })
}
