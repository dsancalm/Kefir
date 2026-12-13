import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { answer, answers, listen, RpcError } from '../src/rpc'
import { call, DaemonError, NoDaemonError } from '../src/client'

const methods = {
  echo: (p: Record<string, unknown>) => p,
  refuse: () => { throw new RpcError('Already recording', 1, { id: 'm1' }) },
  crash: () => { throw new Error('boom') },
  slow: async () => { await new Promise((r) => setTimeout(r, 50)); return 'slow' },
}
const parse = async (line: string) => JSON.parse((await answer(line, methods))!)

describe('the JSON-RPC answers', () => {
  // the CLI tells a refusal (exit 1) from a broken request by the code, so each kind of failure keeps its own
  it('gives the result for a known method, with the request id', async () => {
    expect(await parse('{"jsonrpc":"2.0","id":7,"method":"echo","params":{"a":1}}')).toEqual({ jsonrpc: '2.0', id: 7, result: { a: 1 } })
  })
  it('says what was wrong with a request that is not JSON-RPC', async () => {
    expect((await parse('not json')).error.code).toBe(-32700)
    expect((await parse('{"id":1,"method":"echo"}')).error.code).toBe(-32600)
    expect((await parse('{"jsonrpc":"2.0","id":1,"method":"nope"}')).error.code).toBe(-32601)
    expect((await parse('{"jsonrpc":"2.0","id":1,"method":"echo","params":[1]}')).error.code).toBe(-32602)
    // an inherited name is not a method
    expect((await parse('{"jsonrpc":"2.0","id":1,"method":"toString"}')).error.code).toBe(-32601)
  })
  it("passes a refusal on with its own code and data, and hides nothing of an internal failure's message", async () => {
    expect((await parse('{"jsonrpc":"2.0","id":1,"method":"refuse"}')).error).toEqual({ code: 1, message: 'Already recording', data: { id: 'm1' } })
    expect((await parse('{"jsonrpc":"2.0","id":1,"method":"crash"}')).error).toEqual({ code: -32603, message: 'boom' })
  })
  it('answers nothing to a notification (no id)', async () => {
    expect(await answer('{"jsonrpc":"2.0","method":"echo"}', methods)).toBeUndefined()
  })
})

describe('the socket', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kefir-rpc-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'kefir.sock')

  it('is 0600 (only the person who runs kefird can connect), and replaces a file left by a crash', async () => {
    writeFileSync(path, 'left by a crash')
    const server = await listen(path, methods)
    try {
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(statSync(path).isSocket()).toBe(true)
      expect(await call(path, 'echo', { title: 'Daily' })).toEqual({ title: 'Daily' })
      await expect(call(path, 'refuse')).rejects.toMatchObject({ constructor: DaemonError, code: 1, data: { id: 'm1' } })
      // the lock's staleness check: a ping gets an answer while a daemon serves the socket
      expect(await answers(path)).toBe(true)
    } finally { await new Promise((r) => server.close(r)) }
  })
  it('answers requests sent on one connection in the order they came', async () => {
    const server = await listen(path, methods)
    try {
      const { createConnection } = await import('node:net')
      const socket = createConnection(path)
      let got = ''
      const done = new Promise<void>((resolve) => socket.on('data', (d) => { got += d; if (got.split('\n').length > 2) resolve() }))
      socket.write('{"jsonrpc":"2.0","id":1,"method":"slow"}\n{"jsonrpc":"2.0","id":2,"method":"echo"}\n')
      await done
      socket.destroy()
      expect(got.trim().split('\n').map((l) => JSON.parse(l).id)).toEqual([1, 2])
    } finally { await new Promise((r) => server.close(r)) }
  })
  it('tells the client when no daemon is there (the CLI exits with 2 then)', async () => {
    await expect(call(join(dir, 'none.sock'), 'status')).rejects.toBeInstanceOf(NoDaemonError)
    expect(await answers(join(dir, 'none.sock'))).toBe(false)
  })
})
