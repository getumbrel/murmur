// Murmur's server, ready to start from the command line (index.ts) or inside
// another app (the desktop app, desktop/main.ts).

import http from 'node:http'
import type net from 'node:net'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { cookieValue, handleAccess, isSignedIn, onSignOut } from './access.ts'
import { handleAnywhere, startAnywhere, stopAnywhere } from './anywhere.ts'
import { memo, setting, useEnv, type Env } from './config.ts'
import { handleBrowserFrames } from './browser-frames.ts'
import { handleMade, stopMade } from './made.ts'
import { handleNews, startNews } from './news.ts'
import { handleStores, startStores, stopStores, storesOpened, type StoresOptions } from './stores.ts'
import { handleAskAgain, startAskAgain, stopAskAgain } from './ask-again.ts'
import { handleConnection, hermesFor, onDrop, requestTarget, startFollowing, stopFollowing, syncHermesCookie } from './connection.ts'
import { accepted, hostAllowed, originAllowed, requestUrl, sendJson } from './http.ts'
import { APP_FLOOR } from '../shared/native-app.ts'
import { handleNotifications, startNotifications, stopNotifications, type NativeNote } from './notifications.ts'
import { isOAuthReturn, OAUTH_RETURN } from './oauth-return.ts'
import { handleSignIn, isSignInReturn, signInReturn } from './sso.ts'
import { createProxy, refuse } from './proxy.ts'
import { handleSetup, setupSettled, startSetup } from './setup.ts'
import { handleSiteIcon } from './site-icons.ts'
import { handleTelegram, startTelegram, stopTelegram } from './telegram.ts'
import { handleServices } from './services.ts'
import { handleMatrix, stopMatrix } from './matrix.ts'
import { handleUmbrel } from './umbrel.ts'
import { handleVoiceKey } from './voice-keys.ts'

// Model servers commonly installed alongside Hermes on umbrelOS.
const localCandidates = memo(() =>
  (setting('MURMUR_LOCAL_MODEL_URLS') ?? 'Ollama=http://ollama_ollama_1:11434,LocalAI=http://localai_api_1:8080')
    .split(',')
    .map((entry) => {
      const [name, url] = entry.split('=')
      return { name: name.trim(), url: url.trim().replace(/\/$/, '') }
    }),
)

// ── Local model discovery ───────────────────────────────────────────────────

async function probe(url: string, path: string) {
  const res = await fetch(url + path, { signal: AbortSignal.timeout(1500) })
  if (!res.ok) throw new Error(String(res.status))
  return res.json() as Promise<Record<string, unknown>>
}

async function discoverLocal() {
  const found = await Promise.all(
    localCandidates().map(async ({ name, url }) => {
      try {
        // Ollama's native listing carries sizes; fall back to the OpenAI shape.
        const tags = await probe(url, '/api/tags').catch(() => null)
        if (tags && Array.isArray(tags.models)) {
          const models = (tags.models as { name: string; size?: number; details?: { parameter_size?: string } }[]).map(
            (m) => ({ id: m.name, size: m.size ?? null, parameters: m.details?.parameter_size ?? null }),
          )
          return { name, baseUrl: `${url}/v1`, models }
        }
        const list = await probe(url, '/v1/models')
        const models = ((list.data as { id: string }[]) ?? []).map((m) => ({ id: m.id, size: null, parameters: null }))
        return { name, baseUrl: `${url}/v1`, models }
      } catch {
        return null
      }
    }),
  )
  return found.filter(Boolean)
}

// ── Static files ────────────────────────────────────────────────────────────

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

// The app is never framed (an approval card must not be clickjacked) or sniffed.
const STATIC_HEADERS = {
  'content-security-policy': "frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
}

// Text assets are compressed once at build time (vite.config.ts writes .br and
// .gz beside them); each request gets the best one the browser takes: br,
// then gzip, else the file as it is.
// Images and fonts are already compressed and always go as they are.
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest', '.txt', '.xml', '.wasm'])
const ENCODINGS = [
  ['br', '.br'],
  ['gzip', '.gz'],
] as const

/**
 * What Murmur says of itself on every page, for its own apps on a phone (shared/native-app.ts): its version (the built
 * app says, in version.json) and the oldest app it works with. An app that's fallen too far behind, or got too far
 * ahead, says so in Murmur's place instead of failing in ways nobody could explain.
 */
const versions = new Map<string, string | null>()
function pageHeaders(staticDir: string) {
  if (!versions.has(staticDir)) {
    let version: unknown = null
    try {
      version = (JSON.parse(readFileSync(join(staticDir, 'version.json'), 'utf8')) as { version?: unknown }).version
    } catch {
      // Not built with one (a development build): it says only which apps it takes.
    }
    versions.set(staticDir, typeof version === 'string' && /^[\w.+-]{1,32}$/.test(version) ? version : null)
  }
  const version = versions.get(staticDir)
  return { 'murmur-app-floor': APP_FLOOR, ...(version && { 'murmur-version': version }) }
}

function serveStatic(staticDir: string, req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const pathname = decodeURIComponent(url.pathname) // checked by requestUrl
  let file = normalize(join(staticDir, pathname))
  if (file !== staticDir && !file.startsWith(staticDir + sep)) {
    res.writeHead(403).end()
    return
  }
  let stat = statSafe(file)
  if (stat?.isDirectory()) stat = statSafe((file = join(file, 'index.html')))
  if (!stat) {
    // Unknown asset paths 404; everything else is an app route.
    if (pathname.startsWith('/assets/')) return void res.writeHead(404, STATIC_HEADERS).end()
    stat = statSafe((file = join(staticDir, 'index.html')))
    if (!stat) return void res.writeHead(404).end('Murmur has not been built yet.')
  }
  const immutable = file.startsWith(join(staticDir, 'assets') + sep)
  const compressible = COMPRESSIBLE.has(extname(file))
  let body = { path: file, size: stat.size, encoding: '' }
  if (compressible) {
    const takes = accepted(req.headers['accept-encoding'])
    for (const [encoding, suffix] of ENCODINGS) {
      const sibling = takes(encoding) ? statSafe(file + suffix) : null
      if (sibling?.isFile()) {
        body = { path: file + suffix, size: sibling.size, encoding }
        break
      }
    }
  }
  res.writeHead(200, {
    ...STATIC_HEADERS,
    'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    'content-length': body.size,
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...(body.encoding && { 'content-encoding': body.encoding }),
    ...(extname(file) === '.html' && pageHeaders(staticDir)),
    // Caches keep one copy per encoding, even of a file that went uncompressed.
    ...(compressible && { vary: 'Accept-Encoding' }),
  })
  if (req.method === 'HEAD') return void res.end()
  createReadStream(body.path)
    .on('error', () => res.destroy())
    .pipe(res)
}

function statSafe(path: string) {
  try {
    return statSync(path)
  } catch {
    return null
  }
}

// ── Server ──────────────────────────────────────────────────────────────────

export type ServerOptions = {
  /** Port to listen on, 0 for any free one. Default: PORT, else 3000. */
  port?: number
  /** Address to listen on. Default: every interface. */
  host?: string
  /** Where murmur.json lives. Default: DATA_DIR, else ./data. */
  dataDir?: string
  /** The built web app. Default: STATIC_DIR, else ./dist. */
  staticDir?: string
  /** Settings to use instead of process.env (HERMES_URL, MURMUR_PASSWORD, …). */
  env?: Env
  /**
   * Every request but /healthz must carry this header. An app that embeds the
   * server adds it in its own browser, so nothing else on the machine can use
   * the server through its loopback port. It goes no further than this server.
   */
  requireHeader?: { name: string; value: string }
  /** Shows a notification on this computer, for an app that embeds the server (notifications.ts). */
  notify?: (note: NativeNote) => void
  /**
   * Where the library Devices runs on (anywhere-iroh.ts) is, for an app that carries it beside its own bundle rather
   * than in node_modules (the desktop app). Default: node_modules.
   */
  irohDir?: string
  /** In place of the real stores' links and timing, where Murmur's apps are looked for (stores.ts): for tests only. */
  stores?: StoresOptions
}

export type RunningServer = { url: string; port: number; server: http.Server; close: () => Promise<void> }

const isHermes = (path: string) => path === '/hermes' || path.startsWith('/hermes/')
const isHermesApi = (path: string) => path.startsWith('/hermes/api/')

const blockedHost = (res: http.ServerResponse, host = '') => {
  res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' })
  res.end(
    `Murmur doesn’t know the address “${host}”, so it isn’t answering there.\n` +
      'If it’s yours, add it to MURMUR_ALLOWED_HOSTS (comma-separated) and restart Murmur.\n' +
      'Murmur refuses unknown names so other websites can’t reach it through a name they control.\n',
  )
}

function headerCheck(required: ServerOptions['requireHeader']) {
  if (!required) return () => true
  const name = required.name.toLowerCase()
  const expected = Buffer.from(required.value)
  return (req: http.IncomingMessage) => {
    const header = req.headers[name]
    delete req.headers[name] // Never forwarded to Hermes.
    const given = Buffer.from(typeof header === 'string' ? header : '')
    return given.length === expected.length && timingSafeEqual(given, expected)
  }
}

/**
 * Starts Murmur's server. Its settings are process-wide (config.ts), so one
 * process runs one Murmur server at a time.
 */
export function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  let env = options.env ?? process.env
  if (options.dataDir || options.staticDir) {
    env = { ...env, ...(options.dataDir && { DATA_DIR: options.dataDir }), ...(options.staticDir && { STATIC_DIR: options.staticDir }) }
  }
  useEnv(env)
  // First, while the data folder is as this start found it: a fresh one never shows what's new (news.ts).
  startNews()
  // Where Murmur's apps can be got yet, which a fresh one also needs to know it is (stores.ts); checked in the background.
  startStores(options.stores)
  startSetup()
  // A saved Hermes Agent app at its dashboard moves to its Webapp, once that's there (connection.ts).
  void setupSettled().then(startFollowing)
  // Telegram setups a restart interrupted carry on once the Hermes is settled.
  void setupSettled().then(startTelegram)
  // Notifications, for the devices that asked, from every Hermes Murmur knows.
  void setupSettled().then(() => startNotifications({ notify: options.notify }))
  // Questions kept for when a model is back, which a restart mustn't lose.
  void setupSettled().then(startAskAgain)
  const staticDir = resolve(env.STATIC_DIR ?? 'dist')
  const carriesHeader = headerCheck(options.requireHeader)

  const proxy = createProxy(hermesFor)
  const unsubscribe = [
    onDrop((hermes) => proxy.closeWhere((owner) => owner.hermes === hermes)),
    onSignOut((session) => proxy.closeWhere((owner) => owner.session === session)),
  ]

  const server = http.createServer(async (req, res) => {
    const url = requestUrl(req)
    if (!url) return void res.writeHead(400).end()
    const path = url.pathname
    if (path === '/healthz') return void res.writeHead(200).end('ok')
    if (!hostAllowed(req)) return blockedHost(res, req.headers.host)
    // An app's sign-in coming back may be in the person's own browser, without the header (oauth-return.ts),
    // and so may a sign-in to Hermes itself (sso.ts).
    const oauthReturn = isOAuthReturn(req, path)
    const signInBack = isSignInReturn(req, path)
    if (!carriesHeader(req) && !oauthReturn && !signInBack) return void res.writeHead(403).end()

    try {
      // An update's first start may still be settling which Hermes this Murmur uses (setup.ts).
      await setupSettled()
      const page = !isHermes(path) && !path.startsWith('/murmur/')
      // A notification's link opens on the Hermes it's from (?hermes=<id>).
      syncHermesCookie(req, res, page ? url : undefined)
      if (page) return serveStatic(staticDir, req, res, url)
      if (path === '/murmur/shell.json' && (req.method === 'GET' || req.method === 'HEAD')) {
        const manifest = join(staticDir, 'murmur-shell.json')
        const stat = statSafe(manifest)
        if (!stat?.isFile()) return sendJson(res, 404, { error: 'not_found' })
        res.writeHead(200, {
          ...STATIC_HEADERS,
          'content-type': 'application/json',
          'content-length': stat.size,
          'cache-control': 'no-cache',
        })
        if (req.method === 'HEAD') return void res.end()
        createReadStream(manifest)
          .on('error', () => res.destroy())
          .pipe(res)
        return
      }
      const mutating = req.method !== 'GET' && req.method !== 'HEAD'
      if ((isHermes(path) || mutating) && !originAllowed(req)) return sendJson(res, 403, { error: 'cross_origin' })
      if (isHermes(path) && !isHermesApi(path)) return sendJson(res, 404, { error: 'not_found' })
      if (oauthReturn) return await proxy.proxyOAuthReturn(req, res, url)
      if (signInBack) return await signInReturn(res, url)
      if (await handleAccess(req, res, path)) return
      if (!isSignedIn(req)) return sendJson(res, 401, { error: 'signed_out' })
      if (isHermes(path)) return await proxy.proxyHttp(req, res, url)
      if (await handleSetup(req, res, path)) return
      if (await handleSignIn(req, res, path)) return
      if (await handleConnection(req, res, path)) return
      if (await handleTelegram(req, res, path)) return
      if (await handleMatrix(req, res, path)) return
      if (await handleNotifications(req, res, path)) return
      if (await handleAskAgain(req, res, path)) return
      if (req.method === 'GET' && path === '/murmur/anywhere') storesOpened()
      if (await handleAnywhere(req, res, path)) return
      if (await handleNews(req, res, path)) return
      if (await handleStores(req, res, path)) return
      if (await handleUmbrel(req, res, url)) return
      if (await handleVoiceKey(req, res, url)) return
      if (await handleSiteIcon(req, res, url)) return
      if (await handleBrowserFrames(req, res, url, requestTarget(req)?.id ?? null)) return
      if (await handleMade(req, res, url)) return
      if (await handleServices(req, res, url)) return
      if (path === '/murmur/local') return sendJson(res, 200, { servers: await discoverLocal() })
      sendJson(res, 404, { error: 'not_found' })
    } catch (error) {
      console.error(error)
      if (!res.headersSent) sendJson(res, 500, { error: 'internal' })
      else res.destroy()
    }
  })

  server.on('upgrade', (req, socket: net.Socket, head) => {
    // Node leaves an upgraded socket's errors to us; unhandled, one would crash the server.
    socket.on('error', () => socket.destroy())
    const url = requestUrl(req)
    if (!url) return refuse(socket, 400, 'Bad Request')
    if (!isHermesApi(url.pathname) || isOAuthReturn(req, url.pathname) || url.pathname.startsWith(OAUTH_RETURN)) {
      return refuse(socket, 404, 'Not Found')
    }
    if (!carriesHeader(req) || !hostAllowed(req) || !originAllowed(req)) return refuse(socket, 403, 'Forbidden')
    if (!isSignedIn(req)) return refuse(socket, 401, 'Unauthorized')
    setupSettled()
      .then(() => proxy.proxyUpgrade(req, socket, head, url, cookieValue(req)))
      .catch((error) => {
        console.error(error)
        socket.destroy()
      })
  })

  // Long-lived streams must never time out at this hop.
  server.requestTimeout = 0
  server.headersTimeout = 60_000
  server.keepAliveTimeout = 65_000

  const close = async () => {
    // Anywhere first, and waited for: its phones are hung up on and told why, not left to find out.
    const anywhereStopped = stopAnywhere()
    await new Promise<void>((done) => {
      for (const fn of unsubscribe) fn()
      stopTelegram()
      stopFollowing()
      stopMatrix()
      stopNotifications()
      stopAskAgain()
      stopMade()
      stopStores()
      proxy.closeWhere(() => true)
      server.close(() => done())
      server.closeAllConnections()
    })
    await anywhereStopped
  }

  return new Promise((ready, fail) => {
    const failed = (error: Error) => {
      for (const fn of unsubscribe) fn()
      fail(error)
    }
    server.once('error', failed)
    server.listen(options.port ?? Number(env.PORT ?? 3000), options.host, () => {
      server.off('error', failed)
      const port = (server.address() as net.AddressInfo).port
      // Murmur's own app on a phone, let in through this same listener (anywhere.ts). In an app that keeps the server
      // to itself, a phone's requests carry the app's header, which Anywhere adds and the phone never sees.
      startAnywhere({ port, host: options.host, access: options.requireHeader, irohDir: options.irohDir })
      const host = !options.host || options.host === '0.0.0.0' || options.host === '::' ? 'localhost' : options.host
      ready({ url: `http://${host.includes(':') ? `[${host}]` : host}:${port}`, port, server, close })
    })
  })
}
