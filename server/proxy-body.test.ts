import http from 'node:http'
import type net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createProxy, HERMES_MAX_FILE } from './proxy.ts'
import type { Hermes } from './hermes.ts'

const servers: http.Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))))
})

async function listen(server: http.Server) {
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return (server.address() as net.AddressInfo).port
}

/** A Hermes that says how much it was sent, and Murmur's proxy in front of it. */
async function proxied() {
  const hermesPort = await listen(
    http.createServer(async (req, res) => {
      let received = 0
      for await (const chunk of req) received += (chunk as Buffer).length
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ received }))
    }),
  )
  const target = {
    target: { id: 'hermes' },
    url: new URL(`http://127.0.0.1:${hermesPort}`),
    prefix: '',
    restAuth: async () => ({ headers: {}, credential: 'c' }),
    socketAuth: async () => ({ param: ['token', 't'] as [string, string], credential: 'c' }),
    reject: () => {},
  } as unknown as Hermes
  const proxy = createProxy(() => target)
  return listen(http.createServer((req, res) => void proxy.proxyHttp(req, res, new URL(req.url!, 'http://x'))))
}

describe('what the proxy carries to Hermes', () => {
  it('carries the biggest file Hermes takes, in the form the composer sends it in', async () => {
    const port = await proxied()
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(HERMES_MAX_FILE)]), 'big.bin')
    form.append('path', `/opt/data/attachments/${'a'.repeat(200)}.bin`)
    form.append('overwrite', 'false')
    const res = await fetch(`http://127.0.0.1:${port}/hermes/api/files/upload-stream`, { method: 'POST', body: form })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { received: number }).received).toBeGreaterThan(HERMES_MAX_FILE)
  }, 60_000)
})
