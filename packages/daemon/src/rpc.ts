import { chmodSync, rmSync } from 'node:fs'
import { createConnection, createServer, type Server, type Socket } from 'node:net'

/**
 * kefird's API: JSON-RPC 2.0 over a local socket, one JSON message per line each way. Only the person who runs the daemon
 * can connect (the socket is 0600, in their profile). The CLI (packages/cli) and the tests talk to it through client.ts.
 */
export type Handler = (params: Record<string, unknown>) => unknown

/** an error the caller should see as is (code 1: the request was refused, e.g. "already recording") */
export class RpcError extends Error {
  constructor(message: string, readonly code = 1, readonly data?: unknown) { super(message) }
}

export const PARSE_ERROR = -32700, INVALID_REQUEST = -32600, METHOD_NOT_FOUND = -32601, INVALID_PARAMS = -32602, INTERNAL_ERROR = -32603
/** one request may not be bigger than this: a client that sends more without a newline is cut off */
const MAX_LINE = 1024 * 1024

type Request = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }

/** One line in, one line out (none for a notification, a request without an id) */
export async function answer(line: string, methods: Record<string, Handler>): Promise<string | undefined> {
  let req: Request
  try { req = JSON.parse(line) } catch { return reply(null, { code: PARSE_ERROR, message: 'Parse error' }) }
  const id = req && typeof req === 'object' && (typeof req.id === 'string' || typeof req.id === 'number') ? req.id : null
  if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') return reply(id, { code: INVALID_REQUEST, message: 'Invalid request' })
  const notification = !('id' in req)
  const method = Object.hasOwn(methods, req.method) ? methods[req.method] : undefined
  if (!method) return notification ? undefined : reply(id, { code: METHOD_NOT_FOUND, message: `Unknown method: ${req.method}` })
  if (req.params !== undefined && (typeof req.params !== 'object' || req.params === null || Array.isArray(req.params))) {
    return notification ? undefined : reply(id, { code: INVALID_PARAMS, message: 'params must be an object' })
  }
  try {
    const result = await method((req.params ?? {}) as Record<string, unknown>)
    return notification ? undefined : JSON.stringify({ jsonrpc: '2.0', id, result: result ?? null })
  } catch (e) {
    if (notification) return undefined
    if (e instanceof RpcError) return reply(id, { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) })
    console.error(`rpc ${req.method} failed`, e)
    return reply(id, { code: INTERNAL_ERROR, message: e instanceof Error ? e.message : String(e) })
  }
}
const reply = (id: unknown, error: { code: number; message: string; data?: unknown }) => JSON.stringify({ jsonrpc: '2.0', id, error })

function serveSocket(socket: Socket, methods: Record<string, Handler>) {
  socket.setEncoding('utf8')
  let buffer = ''
  // answers go out in the order the requests came, even when a later one is quicker
  let queue = Promise.resolve()
  socket.on('data', (chunk: string) => {
    buffer += chunk
    if (buffer.length > MAX_LINE && !buffer.includes('\n')) { socket.destroy(); return }
    let nl: number
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line) continue
      queue = queue.then(async () => {
        const out = await answer(line, methods)
        if (out !== undefined && socket.writable) socket.write(out + '\n')
      })
    }
  })
  socket.on('error', () => { /* the client went away */ })
}

/**
 * Listens on path, created 0600 (the umask is narrowed while the socket file is made, so it is never open to others).
 * A socket file left by a daemon that crashed is removed first: the caller holds the profile lock (lock.ts), so no
 * daemon is behind it.
 */
export async function listen(path: string, methods: Record<string, Handler>): Promise<Server> {
  rmSync(path, { force: true })
  const server = createServer((socket) => serveSocket(socket, methods))
  const before = process.umask(0o177)
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, () => { server.off('error', reject); resolve() }) })
  } finally { process.umask(before) }
  chmodSync(path, 0o600)
  return server
}

/** true when a daemon answers on this socket (a short ping) */
export function answers(path: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path)
    const done = (ok: boolean) => { clearTimeout(timer); socket.destroy(); resolve(ok) }
    const timer = setTimeout(() => done(false), timeoutMs)
    socket.on('error', () => done(false))
    socket.on('connect', () => socket.write(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'ping' }) + '\n'))
    socket.on('data', () => done(true))
  })
}
