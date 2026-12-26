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

/** Murmur's proxy, in front of a Hermes that answers like this. */
async function proxied(answer: http.RequestListener) {
  const hermesPort = await listen(http.createServer(answer))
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
    const port = await proxied(async (req, res) => {
      let received = 0
      for await (const chunk of req) received += (chunk as Buffer).length
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ received }))
    })
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(HERMES_MAX_FILE)]), 'big.bin')
    form.append('path', `/opt/data/attachments/${'a'.repeat(200)}.bin`)
    form.append('overwrite', 'false')
    const res = await fetch(`http://127.0.0.1:${port}/hermes/api/files/upload-stream`, { method: 'POST', body: form })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { received: number }).received).toBeGreaterThan(HERMES_MAX_FILE)
  }, 60_000)
})

describe('what the proxy brings back from Hermes', () => {
  it('is never the way to a login in front of it, for the browser to follow', async () => {
    const login = 'http://umbrel.local:2000/app-auth?origin=host&app=hermes-agent&path=%2Fapi%2Fsessions'
    for (const status of [301, 302, 307]) {
      const port = await proxied((_, res) => void res.writeHead(status, { location: login }).end())
      const res = await fetch(`http://127.0.0.1:${port}/hermes/api/sessions`, { redirect: 'manual' })
      expect(res.status).toBe(502)
      expect(res.headers.has('location')).toBe(false)
      expect(await res.text()).toContain('Hermes sent a page where Murmur expected data.')
    }
  })

  it('is its data, and that nothing has changed', async () => {
    const port = await proxied((req, res) => {
      if (req.headers['if-none-match']) return void res.writeHead(304, { etag: '"a"' }).end()
      res.writeHead(200, { 'content-type': 'application/json', etag: '"a"' }).end('{"sessions":[]}')
    })
    const url = `http://127.0.0.1:${port}/hermes/api/sessions`
    expect(await (await fetch(url)).json()).toEqual({ sessions: [] })
    expect((await fetch(url, { headers: { 'if-none-match': '"a"' } })).status).toBe(304)
  })
})
