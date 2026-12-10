// A pretend umbrelOS sign-in in front of a Murmur you're running, for testing
// browser-behind-umbrelOS sessions without an Umbrel (such as a session that
// runs out under an open browser page). Murmur's native iPhone and Android apps
// connect straight to Murmur's own listener over Anywhere and never pass through
// umbrelOS's app gateway.
//
//   node dev/fake-gateway.ts [--murmur http://localhost:3000] [--port 18793] [--login 2000] [--password umbrel] [--https] [--reset-certificate]
//
// Open http://localhost:18793 and it behaves as Murmur does on an Umbrel, the
// way umbrelOS's app gateway does it (umbreld's app-gateway.ts):
//
// - Signed out, any page or call answers 302 to the sign-in page, which is on
//   another port of the same host: /app-auth?origin=host&app=murmur&path=…
// - Signing in there posts a one-time `handoff` (and `r`, where to go back to)
//   as a form to /umbrel_/api/v1/auth/handoff on Murmur's own port, which sets
//   an HttpOnly UMBREL_APP_SESSION cookie for a week and redirects to `r`.
// - With the cookie, everything is passed to Murmur (the live connection
//   too), with the cookie taken off and X-Forwarded-Host/-Proto/-For put on.
// - The files a phone fetches without cookies when Murmur is added to the Home
//   Screen are let through without it (umbrel/murmur/docker-compose.yml).
//
// GET /forget on the sign-in port signs everyone out, as a session running out does.
//
// With --https both ports answer HTTPS as well as plain http, as umbrelOS's do,
// with a certificate from an authority of this pretend Umbrel's own (made with
// `openssl` the first time, then kept), and port 80 says what that authority
// is the way an Umbrel does (GET /trpc/system.localHttpsIdentity). Over HTTPS
// the cookie is __Host-UMBREL_APP_SESSION_HTTPS, as it is on umbrelOS.
// --reset-certificate starts it with a new authority, as umbrelOS's Reset
// certificate does: what trusted the old one mustn't take the new one on faith.

import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`)
  return at > 0 ? (process.argv[at + 1] ?? fallback) : fallback
}
const murmur = new URL(arg('murmur', 'http://localhost:3000'))
const appPort = Number(arg('port', '18793'))
const loginPort = Number(arg('login', '2000'))
const password = arg('password', 'umbrel')
const secure = process.argv.includes('--https')

const COOKIE = 'UMBREL_APP_SESSION'
const SECURE_COOKIE = '__Host-UMBREL_APP_SESSION_HTTPS'
const LOGIN_COOKIE = 'FAKE_UMBREL_LOGIN'
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const WHITELIST = ['/manifest.webmanifest', '/favicon.svg', '/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png']

const sessions = new Set<string>()
const logins = new Set<string>()
const handoffs = new Set<string>()
const token = () => randomBytes(24).toString('base64url')

const cookies = (header = '') =>
  Object.fromEntries(header.split(';').flatMap((pair) => (pair.includes('=') ? [[pair.slice(0, pair.indexOf('=')).trim(), pair.slice(pair.indexOf('=') + 1).trim()]] : [])))
const without = (header = '', name: string) =>
  header
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => pair && !pair.startsWith(`${name}=`))
    .join('; ')
const hostname = (req: http.IncomingMessage) => new URL(`http://${req.headers.host ?? 'localhost'}`).hostname
const encrypted = (req: http.IncomingMessage) => Boolean((req.socket as { encrypted?: boolean }).encrypted)
const scheme = (req: http.IncomingMessage) => (encrypted(req) ? 'https' : 'http')
const signedIn = (req: http.IncomingMessage) => sessions.has(cookies(req.headers.cookie)[encrypted(req) ? SECURE_COOKIE : COOKIE] ?? '')
const path = (req: http.IncomingMessage) => (req.url ?? '/').split('?')[0]

async function form(req: http.IncomingMessage) {
  let body = ''
  for await (const chunk of req) body += chunk
  return new URLSearchParams(body)
}

/** What Murmur gets: the request as it came, without umbrelOS's own cookie, and told who it's for. */
function forwarded(req: http.IncomingMessage) {
  const headers = { ...req.headers }
  const rest = without(without(req.headers.cookie, COOKIE), SECURE_COOKIE)
  if (rest) headers.cookie = rest
  else delete headers.cookie
  headers['x-forwarded-proto'] = scheme(req)
  if (req.headers.host) headers['x-forwarded-host'] = req.headers.host
  headers['x-forwarded-for'] = req.socket.remoteAddress ?? ''
  return headers
}

// ── Murmur's port ───────────────────────────────────────────────────────────

const appRequest = async (req: http.IncomingMessage, res: http.ServerResponse) => {
  if (req.method === 'POST' && path(req) === '/umbrel_/api/v1/auth/handoff') {
    const body = await form(req)
    if (!handoffs.delete(body.get('handoff') ?? '')) return void res.writeHead(401).end('Unauthorized')
    const session = token()
    sessions.add(session)
    const back = new URL(body.get('r') ?? '/', 'http://umbrel.local')
    const name = encrypted(req) ? `${SECURE_COOKIE}=${session}; Secure` : `${COOKIE}=${session}`
    res.writeHead(302, {
      'set-cookie': `${name}; Path=/; Expires=${new Date(Date.now() + WEEK_MS).toUTCString()}; HttpOnly; SameSite=Lax`,
      location: `${back.pathname}${back.search}${back.hash}`,
    })
    return void res.end()
  }
  if (!signedIn(req) && !WHITELIST.includes(path(req))) {
    const search = new URLSearchParams({ origin: 'host', app: 'murmur', path: req.url ?? '/' })
    res.writeHead(302, { location: `${scheme(req)}://${hostname(req)}:${loginPort}/app-auth?${search}` })
    return void res.end()
  }
  const up = http.request({ host: murmur.hostname, port: murmur.port, method: req.method, path: req.url, headers: forwarded(req) }, (answer) => {
    res.writeHead(answer.statusCode ?? 502, answer.headers)
    answer.pipe(res)
  })
  up.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end('Murmur isn’t answering.')))
  req.pipe(up)
}

const appUpgrade = (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
  socket.on('error', () => socket.destroy())
  if (!signedIn(req)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
    return void socket.destroy()
  }
  const up = net.connect(Number(murmur.port), murmur.hostname, () => {
    const headers = Object.entries(forwarded(req)).flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).map((v) => `${name}: ${v}`))
    up.write([`${req.method} ${req.url} HTTP/1.1`, ...headers, '', ''].join('\r\n'))
    up.write(head)
    socket.pipe(up).pipe(socket)
  })
  up.on('error', () => socket.destroy())
  socket.on('close', () => up.destroy())
}

// ── The sign-in page's port ─────────────────────────────────────────────────

const page = (appOrigin: string) => `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Log in · pretend umbrelOS</title>
<style>
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; font: 17px -apple-system, system-ui, sans-serif; color: #fff;
    background: radial-gradient(120% 90% at 30% 10%, #5b6cff, #1b1147 60%, #0a0618); }
  form { display: grid; gap: 14px; width: min(320px, calc(100vw - 48px)); text-align: center; }
  h1 { margin: 0; font-size: 22px; font-weight: 600; letter-spacing: -0.02em; }
  p { margin: 0; opacity: 0.7; font-size: 14px; }
  input, button { font: inherit; height: 48px; border-radius: 999px; border: 1px solid rgb(255 255 255 / 0.25); padding: 0 20px; }
  input { background: rgb(255 255 255 / 0.1); color: inherit; text-align: center; }
  button { background: #fff; color: #1b1147; font-weight: 600; border: 0; }
  [role=alert] { color: #ffb4b4; min-height: 1.2em; font-size: 14px; }
</style>
<form id="login">
  <h1>Log in to open Murmur</h1>
  <p>A pretend umbrelOS (dev/fake-gateway.ts)</p>
  <input name="password" type="password" placeholder="Umbrel password" aria-label="Umbrel password" autocomplete="current-password" autofocus>
  <button>Log in</button>
  <div role="alert"></div>
</form>
<script>
  // As umbrelOS's own page does it: the handoff goes to the app's port as a form, with where to go back to.
  const back = new URLSearchParams(location.search).get('path') || '/'
  function handOff(handoff) {
    const form = Object.assign(document.createElement('form'), { method: 'POST', action: ${JSON.stringify(appOrigin)} + '/umbrel_/api/v1/auth/handoff' })
    for (const [name, value] of [['handoff', handoff], ['r', back]]) form.append(Object.assign(document.createElement('input'), { type: 'hidden', name, value }))
    document.body.append(form)
    form.submit()
  }
  // Signed in to umbrelOS already: straight through.
  fetch('/v1/account/session').then(async (res) => res.ok && handOff((await res.json()).handoff))
  document.getElementById('login').addEventListener('submit', async (event) => {
    event.preventDefault()
    const res = await fetch('/login', { method: 'POST', body: new URLSearchParams(new FormData(event.target)) })
    if (res.ok) handOff((await res.json()).handoff)
    else document.querySelector('[role=alert]').textContent = 'That password didn’t work.'
  })
</script>`

const loginRequest = async (req: http.IncomingMessage, res: http.ServerResponse) => {
  const json = (status: number, body: unknown, headers: http.OutgoingHttpHeaders = {}) =>
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }).end(JSON.stringify(body))
  const handoff = () => {
    const once = token()
    handoffs.add(once)
    return { handoff: once }
  }
  switch (`${req.method} ${path(req)}`) {
    case 'GET /app-auth':
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      return void res.end(page(`${scheme(req)}://${hostname(req)}:${appPort}`))
    case 'GET /v1/account/session':
      return logins.has(cookies(req.headers.cookie)[LOGIN_COOKIE] ?? '') ? json(200, handoff()) : json(401, { error: 'signed out' })
    case 'POST /login': {
      if ((await form(req)).get('password') !== password) return json(401, { error: 'wrong password' })
      const id = token()
      logins.add(id)
      return json(200, handoff(), { 'set-cookie': `${LOGIN_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax` })
    }
    case 'GET /forget':
      sessions.clear()
      logins.clear()
      return json(200, { ok: true })
    default:
      return void res.writeHead(404).end()
  }
}

// ── Plain http and HTTPS on one port, as umbrelOS answers ───────────────────

/**
 * An authority of this pretend Umbrel's own, and a certificate from it for the
 * names it's reached by. Kept between runs, as an Umbrel keeps its own, so an
 * app that trusted it yesterday still does; --reset-certificate makes a new
 * one, as umbrelOS's Reset certificate does.
 */
function makeCertificate() {
  const dir = join(tmpdir(), 'murmur-fake-umbrel')
  const read = (name: string) => readFileSync(join(dir, name), 'utf8')
  const kept = () => ({ authority: read('ca.pem'), cert: read('leaf.pem'), key: read('leaf.key') })
  if (!process.argv.includes('--reset-certificate') && existsSync(join(dir, 'leaf.pem'))) return kept()
  mkdirSync(dir, { recursive: true })
  const run = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' })
  writeFileSync(join(dir, 'leaf.ext'), 'subjectAltName=DNS:localhost,DNS:umbrel.local,IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n')
  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '30', '-subj', '/O=Umbrel/CN=Pretend Umbrel Local HTTPS CA')
  run('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/O=Umbrel/CN=umbrel.local')
  run('x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'leaf.pem', '-days', '30', '-extfile', 'leaf.ext')
  return kept()
}

type Upgrade = (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => void

/** Listens once and hands each connection to http or HTTPS by its first byte (a TLS hello starts 0x16). */
function listen(port: number, onRequest: http.RequestListener, onUpgrade: Upgrade | undefined, tls: { cert: string; key: string } | undefined, ready: () => void) {
  const plain = http.createServer(onRequest)
  if (onUpgrade) plain.on('upgrade', onUpgrade)
  if (!tls) return void plain.listen(port, ready)
  const encryptedServer = https.createServer(tls, onRequest)
  if (onUpgrade) encryptedServer.on('upgrade', onUpgrade)
  net
    .createServer((socket) => {
      socket.once('readable', () => {
        const first = socket.read(1) as Buffer | null
        if (!first) return void socket.destroy()
        socket.unshift(first)
        ;(first[0] === 0x16 ? encryptedServer : plain).emit('connection', socket)
      })
      socket.on('error', () => socket.destroy())
    })
    .listen(port, ready)
}

const certificate = secure ? makeCertificate() : undefined
const also = secure ? ', and over https' : ''
listen(appPort, appRequest, appUpgrade, certificate, () => console.log(`Murmur, as on an Umbrel: http://localhost:${appPort}${also} (password: ${password})`))
listen(loginPort, loginRequest, undefined, certificate, () => console.log(`Its sign-in page:        http://localhost:${loginPort}/app-auth${also}`))
if (certificate) {
  // Where an Umbrel says what its authority is: its own page's port.
  http
    .createServer((req, res) => {
      if (path(req) !== '/trpc/system.localHttpsIdentity') return void res.writeHead(404).end()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ result: { data: { id: 'pretend', caCertificate: certificate.authority } } }))
    })
    .on('error', (error) => console.warn(`Can’t say what its authority is on port 80 (${error.message}), so nothing will trust its HTTPS.`))
    .listen(80, () => console.log('Its authority:           http://localhost/trpc/system.localHttpsIdentity'))
}
