// Murmur's gate: who Murmur's relays let in (server/vouch.ts, gate/README.md).
// One program, run two ways:
//
//   the list   GATE_FILE and GATE_SECRET set: keeps who Murmurs have vouched for (registry.ts).
//              Runs once, behind HTTPS. With GATE_STATS_FILE it counts how much the relays
//              are used, a day at a time (stats.ts), and with GATE_DASH_PORT it shows that
//              on a page of its own, on a second, private listener (dash.ts).
//   a door     GATE_REGISTRY and GATE_SECRET set: answers one relay's question about each
//              caller, from the list (door.ts). Runs beside each relay, on 127.0.0.1 only.
//              With GATE_RELAY_NAME it tells the list once a minute how much its relay is used.
//
// Settings, from the environment only:
//   PORT            where it listens (8090)
//   GATE_SECRET     what a door shows the list; the same on both. Or GATE_SECRET_FILE, a file it's in.
//   GATE_FILE       the list: where it's kept
//   GATE_REGISTRY   a door: the list's https address
//   GATE_DOOR_FILE  a door: where it keeps what it was told
//   GATE_PROXIED    the list: set when a proxy on this machine is in front, so who's asking is what it says (X-Forwarded-For)
//   GATE_STATS_FILE the list: where the day's numbers are kept. Without it they're only in memory
//   GATE_DASH_PORT  the list: where the dashboard listens. No secret is asked for there, so it's never public:
//   GATE_DASH_HOST  the address it listens on, 127.0.0.1 unless set to another private one
//   GATE_RELAY_NAME a door: its relay's name (fra), to say how much the relay is used
//   GATE_RELAY_METRICS a door: where its relay shows its counters (http://127.0.0.1:9090/metrics)

import http from 'node:http'
import { readFileSync } from 'node:fs'
import { createDash } from './dash.ts'
import { createDoor } from './door.ts'
import { createRegistry } from './registry.ts'
import { createStats } from './stats.ts'

const env = (name: string) => process.env[name]?.trim() || undefined

function fail(message: string): never {
  console.error(`Murmur gate: ${message}`)
  process.exit(1)
}

const validPort = (value: number) => Number.isInteger(value) && value >= 1 && value <= 65535
const isTruthy = (value: string | undefined) => value !== undefined && ['1', 'true', 'yes'].includes(value.toLowerCase())
const isWildcardHost = (host: string) => {
  const clean = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (!clean || clean === '0.0.0.0' || clean === '*') return true
  return clean.includes(':') && clean.split(':').every((group) => group === '' || /^0+$/.test(group))
}
const configureServer = (s: http.Server) => {
  s.headersTimeout = 10_000
  s.requestTimeout = 15_000
  s.keepAliveTimeout = 65_000
}

const port = Number(env('PORT') ?? 8090)
if (!validPort(port)) fail(`PORT has to be a port number between 1 and 65535 (${env('PORT')}).`)
const secretFile = env('GATE_SECRET_FILE')
const secret = env('GATE_SECRET') ?? (secretFile && readFileSync(secretFile, 'utf8').trim())
if (!secret || secret.length < 32) fail('Set GATE_SECRET (or GATE_SECRET_FILE) to at least 32 characters.')
const [file, registry] = [env('GATE_FILE'), env('GATE_REGISTRY')]
if (!file === !registry) fail('Set GATE_FILE to keep the list, or GATE_REGISTRY to be a relay’s door: one or the other.')

let server: http.Server
let dash: http.Server | undefined
let stop: () => void
if (file) {
  const stats = createStats({ file: env('GATE_STATS_FILE') })
  const list = createRegistry({ file, secret, stats })
  const proxied = isTruthy(env('GATE_PROXIED'))
  stop = () => {
    list.stop()
    stats.stop()
  }
  server = http.createServer((req, res) => {
    // Behind a proxy on this machine, the last address it added is the one it saw.
    const forwarded = proxied ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() : undefined
    list.handle(req, res, forwarded || req.socket.remoteAddress || '').catch(() => {
      if (!res.headersSent) res.writeHead(500).end()
    })
  })
  configureServer(server)
  server.listen(port, proxied ? '127.0.0.1' : undefined, () => console.log(`Murmur gate: keeping the list on :${port}`))

  const dashPort = env('GATE_DASH_PORT')
  if (dashPort) {
    // Its own listener, never the public one, on a private address only: nobody is asked for a secret here.
    const dashHost = env('GATE_DASH_HOST') ?? '127.0.0.1'
    const dashPortNum = Number(dashPort)
    if (!validPort(dashPortNum) || dashPortNum === port) fail(`GATE_DASH_PORT has to be a port of its own (${dashPort}).`)
    if (isWildcardHost(dashHost)) fail('GATE_DASH_HOST has to be one private address, not every address.')
    const page = createDash(stats)
    dash = http.createServer(page)
    configureServer(dash)
    dash.listen(dashPortNum, dashHost, () => console.log(`Murmur gate: the relays’ dashboard on http://${dashHost.includes(':') ? `[${dashHost}]` : dashHost}:${dashPortNum}/`))
  }
} else {
  if (!URL.canParse(registry!)) fail(`GATE_REGISTRY isn’t an address (${registry}).`)
  const registryUrl = new URL(registry!)
  const localRegistry = ['127.0.0.1', 'localhost', '[::1]'].includes(registryUrl.hostname)
  if (registryUrl.protocol !== 'https:' && !(registryUrl.protocol === 'http:' && localRegistry)) {
    fail(`GATE_REGISTRY has to use https (${registry}).`)
  }
  const relay = env('GATE_RELAY_NAME')
  if (relay && !/^[a-z0-9][a-z0-9-]{0,31}$/.test(relay)) fail(`GATE_RELAY_NAME is a short name in small letters, digits and dashes (${relay}).`)
  const metrics = env('GATE_RELAY_METRICS')
  if (metrics && !URL.canParse(metrics)) fail(`GATE_RELAY_METRICS isn’t an address (${metrics}).`)
  const door = createDoor({ registry: registry!, secret, file: env('GATE_DOOR_FILE'), relay, metrics })
  stop = door.stop
  server = http.createServer((req, res) => {
    door.handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end()
    })
  })
  configureServer(server)
  // The relay beside it is the only one who asks.
  server.listen(port, '127.0.0.1', () => console.log(`Murmur gate: a relay’s door on 127.0.0.1:${port}, asking ${registryUrl.host}`))
}

let shuttingDown = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (shuttingDown) return
    shuttingDown = true
    const hard = setTimeout(() => {
      stop()
      process.exit(1)
    }, 5000)
    hard.unref?.()
    const closeOne = (s?: http.Server) =>
      new Promise<void>((done) => {
        if (!s) return done()
        s.close(() => done())
        s.closeIdleConnections()
      })
    void Promise.all([closeOne(dash), closeOne(server)]).then(() => {
      clearTimeout(hard)
      stop()
      process.exit(0)
    })
  })
}
