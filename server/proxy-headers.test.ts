import http from 'node:http'
import type net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { Hermes } from './hermes.ts'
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
  return (server.address() as net.AddressInfo).port
}

/** The headers Hermes gets when a browser sends these: with a request, and with a socket. */
async function reaching(headers: http.OutgoingHttpHeaders) {
  const got: http.IncomingHttpHeaders[] = []
  const hermes = http.createServer((req, res) => {
    got.push(req.headers)
    res.end('{}')
  })
  hermes.on('upgrade', (req, socket) => {
    got.push(req.headers)
    socket.end('HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n')
  })
  const target = {
    target: { id: 'hermes' },
    url: new URL(`http://127.0.0.1:${await listen(hermes)}`),
    prefix: '',
    restAuth: async () => ({ headers: { authorization: 'Bearer murmur' }, credential: 'c' }),
    socketAuth: async () => ({ param: ['ticket', 't'] as [string, string], credential: 'c' }),
    reject: () => {},
  } as unknown as Hermes
  const proxy = createProxy(() => target)
  const murmur = http.createServer((req, res) => void proxy.proxyHttp(req, res, new URL(req.url!, 'http://x')))
  murmur.on('upgrade', (req, socket: net.Socket, head) => void proxy.proxyUpgrade(req, socket, head, new URL(req.url!, 'http://x'), null))
  const port = await listen(murmur)
  const ask = (path: string, more: http.OutgoingHttpHeaders = {}) =>
    new Promise<void>((done, failed) => {
      const req = http.get({ port, path, headers: { ...headers, ...more } })
      req.on('response', (res) => void res.resume().on('end', done))
      req.on('upgrade', (_, socket) => void (socket.destroy(), done()))
      req.on('error', failed)
    })
  await ask('/hermes/api/sessions')
  await ask('/hermes/api/ws', { connection: 'Upgrade', upgrade: 'websocket' })
  const [request, socket] = got
  return { request: request!, socket: socket! }
}

describe('what Hermes hears of the browser', () => {
  it('is nothing of who it is or where its page came from: Murmur speaks for it', async () => {
    const { request, socket } = await reaching({
      origin: 'https://murmur.example',
      referer: 'https://murmur.example/',
      cookie: 'murmur_session=secret',
      authorization: 'Bearer theirs',
      'x-forwarded-for': '203.0.113.7',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'websocket',
      'sec-fetch-dest': 'websocket',
      'sec-fetch-user': '?1',
    })
    const theirs = (headers: http.IncomingHttpHeaders) => Object.keys(headers).filter((key) => /^(origin|referer|cookie|x-forwarded-|sec-fetch-)/.test(key))
    expect(theirs(request)).toEqual([])
    expect(theirs(socket)).toEqual([])
    expect(request.authorization).toBe('Bearer murmur')
    expect(socket.authorization).toBeUndefined()
  })

  it('is everything else it asked with', async () => {
    const asked = { 'accept-language': 'en-GB', 'user-agent': 'Safari', 'if-none-match': '"a"', 'sec-websocket-key': 'a2V5', 'sec-websocket-version': '13' }
    const { request, socket } = await reaching(asked)
    expect(request).toMatchObject(asked)
    expect(socket).toMatchObject(asked)
  })
})
