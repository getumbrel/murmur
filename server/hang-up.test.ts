// Hermes hangs up a few milliseconds after an error, without saying so (docs/hermes/workarounds.md). What was sent down
// that connection by then gets no answer, and may have been done all the same.

import { once } from 'node:events'
import http from 'node:http'
import type net from 'node:net'
import { setTimeout as pause } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { lookPath } from '../shared/messengers.ts'
import { createHermes } from './hermes.ts'
import { createProxy } from './proxy.ts'

const servers: http.Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
  }
})

async function listen(server: http.Server) {
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
}

/** A Hermes that's failing, with Murmur in front of it. `done` is all it was asked to do, answered or not. */
async function failing() {
  const done: string[] = []
  const hangingUp = new WeakSet<net.Socket>()
  // (Hermes doesn't say how long it keeps a quiet connection either, which Node would.)
  const server = http.createServer({ keepAliveTimeout: 0 }, (req, res) => {
    if (req.url !== '/api/status') done.push(`${req.method} ${req.url}`)
    if (hangingUp.has(req.socket)) return void req.socket.destroy()
    if (req.url === '/api/broken') {
      hangingUp.add(req.socket)
      return void res.writeHead(500, { 'content-length': 21 }).end('Internal Server Error')
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"version":"1.1.1","auth_required":false}')
  })
  const hermes = createHermes({ id: 'hermes', name: 'Hermes', url: await listen(server), source: 'saved', token: 'secret' })
  const proxy = createProxy(() => hermes)
  const murmur = await listen(http.createServer((req, res) => void proxy.proxyHttp(req, res, new URL(req.url!, 'http://x'))))
  const ask = async (method: string, path: string) => (await fetch(`${murmur}/hermes${path}`, { method })).status
  await hermes.restAuth()
  return { server, hermes, ask, done }
}

describe('after an error from Hermes', () => {
  it('what the app asks next goes through, and is done once', async () => {
    const { ask, done } = await failing()
    for (const method of ['GET', 'POST', 'DELETE']) {
      expect(await ask('GET', '/api/broken')).toBe(500)
      expect(await ask(method, '/api/next')).toBe(200)
      expect(done.splice(0)).toEqual(['GET /api/broken', `${method} /api/next`])
    }
  })

  it('what Murmur reads for itself is asked once more, and nothing else is', async () => {
    const { server, hermes, done } = await failing()
    const next = async (ask: () => Promise<unknown>) => {
      // One connection, so that what's asked next goes down the one that had the error.
      server.closeIdleConnections()
      await pause(10)
      expect((await hermes.send('GET', '/api/broken')).status).toBe(500)
      await pause(10)
      done.length = 0
      return ask()
    }
    expect(await next(() => hermes.read('/api/next'))).toMatchObject({ version: '1.1.1' })
    expect(done).toEqual(['GET /api/next', 'GET /api/next'])
    // How a messenger is doing is asked with a POST, but all that does is look.
    const look = lookPath('telegram', 'default')
    expect(await next(() => hermes.send('POST', look))).toMatchObject({ status: 200 })
    expect(done).toEqual([`POST ${look}`, `POST ${look}`])
    expect(await next(() => hermes.write('PUT', '/api/next', {}))).toBe(false)
    expect(done).toEqual(['PUT /api/next'])
  })
})

it('a quiet connection is let go of before Hermes hangs up on it, 5 seconds after it was last used', async () => {
  const { server, ask } = await failing()
  const opened = once(server, 'connection')
  expect(await ask('GET', '/api/next')).toBe(200)
  const quiet = performance.now()
  const [connection] = await opened
  await once(connection, 'close')
  expect(performance.now() - quiet).toBeLessThan(4800)
}, 10_000)
