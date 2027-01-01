// /hermes/api/* → the Hermes the request is for, credentials attached server-side.
// REST is streamed through node:http(s); WebSocket upgrades are spliced as raw
// sockets once Hermes has accepted the handshake.

import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import zlib from 'node:zlib'
import type { Hermes } from './hermes.ts'
import { HERMES_PARAM } from './connection.ts'
import { accepted, sendJson } from './http.ts'
import { sendReturnPage } from './oauth-return.ts'
import { noteIfRestart } from './restarts.ts'

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer'])
// Browser-side identity never reaches Hermes; Murmur speaks for the browser.
// That includes where it says a page came from (Sec-Fetch-*, which Safari and
// Firefox send with a socket too): Hermes's Webapp would take Murmur for a page
// of its own and turn its plugins' sockets away, which a call on ChatGPT and an
// iPhone's microphone in any other call need.
// Forwarding headers go too: Hermes trusts them from loopback, and they would
// let the browser pick the client address Hermes sees. And Hermes answers as it
// is: Murmur does the compressing, smaller than the gzip Hermes 1.1 would send.
const STRIP = new Set([
  'host',
  'cookie',
  'origin',
  'referer',
  'authorization',
  'x-hermes-session-token',
  'forwarded',
  'x-real-ip',
  'x-murmur-address',
  'accept-encoding',
])
const stripped = (key: string) => HOP_BY_HOP.has(key) || STRIP.has(key) || /^(x-forwarded|sec-fetch)-/.test(key)
// Only server/anywhere.ts itself may send this header (MARK); never let Hermes spoof it.
const ANYWHERE_MARK = 'murmur-anywhere'
const ANYWHERE_MARK_LINE = /^murmur-anywhere\s*:/i
/**
 * How long a quiet connection to Hermes is kept for what's asked next. Hermes hangs up on it after 5 seconds, so Murmur
 * lets go of it first: whatever goes down one as it closes gets no answer.
 */
export const KEPT_MS = 4000
const connections = new http.Agent({ keepAlive: true, timeout: KEPT_MS })
const secureConnections = new https.Agent({ keepAlive: true, timeout: KEPT_MS })
const HEAD_END = Buffer.from('\r\n\r\n')
const MAX_UPGRADE_HEAD = 32 * 1024
/** The biggest file Hermes takes in one upload (the composer says so too). */
export const HERMES_MAX_FILE = 100 * 1024 * 1024
/**
 * Upper bound on a buffered non-GET request body so a replayable upload cannot exhaust server memory:
 * the biggest file Hermes takes, with room for the form it's sent in.
 */
const MAX_PROXY_BODY = HERMES_MAX_FILE + 1024 * 1024

// Hermes pages carry its session token; only files the person asked for may be markup.
const MARKUP = /^\s*(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml)/i
const DOWNLOAD = '/hermes/api/fs/download'
// Hermes sends JSON as it is. A long chat's transcript is the most Murmur
// fetches, and it shrinks several times over. Brotli stays at a quality that
// costs less time than it saves on a phone's connection.
const JSON_TYPE = /^\s*application\/(?:[\w.+-]+\+)?json\b/i
const BROTLI = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }

/** Hermes's path for a request. Murmur's own `?hermes=` (which Hermes) stays here. */
function upstreamPath(hermes: Hermes, url: URL) {
  const params = new URLSearchParams(url.search)
  params.delete(HERMES_PARAM)
  if (url.pathname === '/hermes/api/ws') params.delete('murmur-address')
  const search = params.size ? `?${params}` : ''
  return hermes.prefix + url.pathname.replace(/^\/hermes/, '') + search
}
const defaultPort = (url: URL) => Number(url.port || (url.protocol === 'https:' ? 443 : 80))
// URL keeps IPv6 brackets for the Host header. Node's socket APIs take the bare address.
const dialHost = (url: URL) => url.hostname.replace(/^\[|\]$/g, '')

function forwardHeaders(req: http.IncomingMessage, hermes: Hermes, auth: Record<string, string>) {
  const headers: http.OutgoingHttpHeaders = {}
  for (const [key, value] of Object.entries(req.headers)) {
    if (!stripped(key)) headers[key] = value
  }
  return { ...headers, ...auth, host: hermes.url.host }
}

type Pick = (req: http.IncomingMessage, url: URL) => Hermes | null

/** Removes any `murmur-anywhere` header (and any folded continuation lines) from a raw HTTP response head. */
function stripUpgradeMark(rawHead: Buffer) {
  const lines = rawHead.toString('latin1').split('\r\n')
  const kept: string[] = [lines[0]]
  let dropping = false
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (!/^[ \t]/.test(line)) dropping = ANYWHERE_MARK_LINE.test(line)
    if (!dropping) kept.push(line)
  }
  return Buffer.from(kept.join('\r\n'), 'latin1')
}

export function createProxy(pick: Pick, { maxBody = MAX_PROXY_BODY }: { maxBody?: number } = {}) {
  // Live sockets, with the Murmur sign-in that opened each and the Hermes they reach.
  const sockets = new Map<net.Socket, { session: string | null; hermes: Hermes }>()

  async function proxyHttp(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    const hermes = pick(req, url)
    if (!hermes) return gone(res)
    // Buffer the body so a request with a stale credential can be replayed once.
    let body: Buffer | undefined
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const declared = Number(req.headers['content-length'])
      if (Number.isFinite(declared) && declared > maxBody) return tooLarge(req, res)
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += (chunk as Buffer).length
        if (size > maxBody) return tooLarge(req, res)
        chunks.push(chunk as Buffer)
      }
      body = Buffer.concat(chunks)
    }
    if (!mayReadKey(url, body)) return sendJson(res, 403, { error: 'not_for_browsers' })
    noteIfRestart(hermes.target.id, req.method, url.pathname.replace(/^\/hermes/, ''))
    const send = async (retried: boolean) => {
      let auth: Awaited<ReturnType<Hermes['restAuth']>>
      try {
        auth = await hermes.restAuth()
      } catch (error) {
        return unavailable(res, (error as Error).message)
      }
      if (res.destroyed) return
      const secure = hermes.url.protocol === 'https:'
      const upstream = (secure ? https : http).request(
        {
          agent: secure ? secureConnections : connections,
          host: dialHost(hermes.url),
          port: defaultPort(hermes.url),
          method: req.method,
          path: upstreamPath(hermes, url),
          headers: forwardHeaders(req, hermes, auth.headers),
        },
        (up) => {
          // Hermes hangs up after an error, without saying so. Whatever went down this connection next would get no
          // answer, and nobody could say whether it was done. So nothing does.
          if ((up.statusCode ?? 0) >= 500) upstream.shouldKeepAlive = false
          if ((up.statusCode === 401 || up.statusCode === 403) && !retried) {
            up.resume()
            hermes.reject(auth.credential)
            return void send(true)
          }
          const type = String(up.headers['content-type'] ?? '')
          // Its data never redirects: this is a login in front of Hermes, and a page for the browser to follow it to.
          const elsewhere = up.headers.location && Math.floor((up.statusCode ?? 0) / 100) === 3
          if (elsewhere || (MARKUP.test(type) && url.pathname !== DOWNLOAD)) {
            up.destroy()
            return unavailable(res, 'Hermes sent a page where Murmur expected data.')
          }
          const headers: http.OutgoingHttpHeaders = {}
          for (const [key, value] of Object.entries(up.headers)) {
            if (!HOP_BY_HOP.has(key) && key !== 'set-cookie' && key !== ANYWHERE_MARK) headers[key] = value
          }
          // Never let intermediaries buffer streamed responses.
          headers['x-accel-buffering'] = 'no'
          headers['cache-control'] ??= 'no-store'
          headers['x-content-type-options'] = 'nosniff'
          // A downloaded page or SVG opened in a tab runs in an opaque origin, away from Murmur.
          if (MARKUP.test(type)) headers['content-security-policy'] = 'sandbox'
          const encoding = up.statusCode === 200 && JSON_TYPE.test(type) ? encodingFor(req, up) : undefined
          if (encoding) {
            headers['content-encoding'] = encoding
            headers.vary = [headers.vary, 'Accept-Encoding'].filter(Boolean).join(', ')
            delete headers['content-length']
          }
          res.writeHead(up.statusCode ?? 502, headers)
          up.on('error', () => res.destroy())
          if (!encoding) return void up.pipe(res)
          const zip = encoding === 'br' ? zlib.createBrotliCompress(BROTLI) : zlib.createGzip()
          zip.on('error', () => res.destroy())
          up.pipe(zip).pipe(res)
        },
      )
      // A <video> seeking, or a closed tab: stop reading from Hermes.
      res.on('close', () => {
        if (!res.writableFinished) upstream.destroy()
      })
      upstream.on('error', () => unavailable(res))
      upstream.end(body)
    }
    await send(false)
  }

  async function proxyUpgrade(req: http.IncomingMessage, client: net.Socket, head: Buffer, target: URL, session: string | null, retried = false) {
    const hermes = pick(req, target)
    if (!hermes) return refuse(client, 409, 'Conflict')
    let auth: Awaited<ReturnType<Hermes['socketAuth']>>
    try {
      auth = await hermes.socketAuth()
    } catch {
      return refuse(client, 502, 'Bad Gateway')
    }
    if (client.destroyed) return
    const url = new URL(upstreamPath(hermes, target), hermes.url)
    url.searchParams.delete('token')
    url.searchParams.delete('ticket')
    url.searchParams.set(...auth.param)

    const port = defaultPort(hermes.url)
    const onConnect = () => {
      const lines = [`GET ${url.pathname}${url.search} HTTP/1.1`]
      for (const [key, value] of Object.entries(forwardHeaders(req, hermes, {}))) {
        for (const v of Array.isArray(value) ? value : [value]) lines.push(`${key}: ${v}`)
      }
      lines.push('connection: Upgrade', 'upgrade: websocket')
      upstream.write(lines.join('\r\n') + '\r\n\r\n')
      if (head.length) upstream.write(head)
    }
    const upstream =
      hermes.url.protocol === 'https:'
        ? tls.connect({ host: dialHost(hermes.url), port, servername: hermes.url.hostname }, onConnect)
        : net.connect(port, dialHost(hermes.url), onConnect)

    const close = () => {
      upstream.destroy()
      client.destroy()
      sockets.delete(client)
    }
    const dropUpstream = () => {
      upstream.destroy()
      sockets.delete(client)
    }

    // Look at the handshake reply before splicing: Hermes refuses a stale
    // credential with a plain HTTP 401/403, so fetch a fresh one and retry once.
    // Buffer until the end of the response headers so we can strip any spoofed
    // `murmur-anywhere` header before forwarding.
    let rawHead = Buffer.alloc(0)
    const onHead = (chunk: Buffer) => {
      rawHead = Buffer.concat([rawHead, chunk])
      const end = rawHead.indexOf(HEAD_END)
      if (end < 0) {
        if (rawHead.length > MAX_UPGRADE_HEAD) {
          upstream.off('data', onHead)
          close()
        }
        return
      }
      upstream.off('data', onHead)
      const headBytes = rawHead.subarray(0, end)
      const rest = rawHead.subarray(end + HEAD_END.length)
      const status = Number(headBytes.subarray(0, 16).toString('latin1').match(/^HTTP\/1\.[01] (\d{3})/)?.[1])
      if ((status === 401 || status === 403) && !retried) {
        upstream.off('close', close).off('error', close)
        client.off('close', dropUpstream).off('error', close)
        upstream.destroy()
        hermes.reject(auth.credential)
        return void proxyUpgrade(req, client, head, target, session, true)
      }
      const cleaned = stripUpgradeMark(headBytes)
      client.write(Buffer.concat([cleaned, HEAD_END, rest]))
      upstream.pipe(client)
      client.pipe(upstream)
      if (status === 101) sockets.set(client, { session, hermes })
    }
    upstream.on('data', onHead)
    // Registered up front: a Hermes that hangs up without answering must not
    // leave the browser waiting.
    upstream.on('close', close)
    upstream.on('error', close)
    client.on('error', close)
    client.on('close', dropUpstream)
  }

  /** An app's sign-in coming back (oauth-return.ts): Hermes takes the code, Murmur shows its own page. */
  async function proxyOAuthReturn(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    const hermes = pick(req, url)
    if (!hermes) return sendReturnPage(res, false)
    let ok = false
    try {
      const up = await fetch(new URL(upstreamPath(hermes, url), hermes.url), {
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      })
      await up.body?.cancel()
      ok = up.ok
    } catch {
      // Unreachable: the page says it didn't go through.
    }
    sendReturnPage(res, ok)
  }

  /** Drop live sockets so browsers redial: one sign-in's (sign-out), or one Hermes's (it changed or went). */
  function closeWhere(match: (owner: { session: string | null; hermes: Hermes }) => boolean) {
    for (const [socket, owner] of sockets) {
      if (!match(owner)) continue
      socket.destroy()
      sockets.delete(socket)
    }
  }

  return { proxyHttp, proxyUpgrade, proxyOAuthReturn, closeWhere }
}

/** The best encoding the browser takes for this response, unless Hermes encoded it or it's too small to gain. */
function encodingFor(req: http.IncomingMessage, up: http.IncomingMessage) {
  if (up.headers['content-encoding'] || Number(up.headers['content-length'] ?? Infinity) < 1024) return undefined
  const takes = accepted(req.headers['accept-encoding'])
  return takes('br') ? 'br' : takes('gzip') ? 'gzip' : undefined
}

/**
 * Hermes hands the real value of any key to whoever asks through /api/env/reveal, and every request
 * here carries Murmur's credentials. Keys stay in Hermes: all a browser may read this way is the
 * key of a connected server, which it copies to new agents (umbrel-mcp.ts).
 */
export function mayReadKey(url: URL, body?: Buffer) {
  let path: string
  try {
    path = decodeURIComponent(url.pathname).replace(/\/{2,}/g, '/').replace(/\/+$/, '')
  } catch {
    return false
  }
  // A window ticket can be exchanged for the dashboard's session key. Only
  // the server may mint credentials on behalf of a connected browser.
  if (['/hermes/api/webapp/window-ticket', '/hermes/api/webapp/socket-ticket', '/hermes/api/auth/ws-ticket'].includes(path)) return false
  if (path !== '/hermes/api/env/reveal') return true
  try {
    const { key } = JSON.parse(body?.toString() ?? '') as { key?: unknown }
    return typeof key === 'string' && /^MCP_[A-Z0-9_]+_API_KEY$/.test(key)
  } catch {
    return false
  }
}

export function refuse(socket: net.Socket, status: number, text: string) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`)
}

/** The tab was pinned to a Hermes that's since been removed: it starts over on the browser's current one. */
function gone(res: http.ServerResponse) {
  res.writeHead(409, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify({ error: 'hermes_gone' }))
}

function tooLarge(req: http.IncomingMessage, res: http.ServerResponse) {
  req.pause()
  if (res.headersSent) return req.destroy()
  res.writeHead(413, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    connection: 'close',
  })
  res.end(JSON.stringify({ error: 'payload_too_large' }), () => req.destroy())
}

function unavailable(res: http.ServerResponse, detail = 'Hermes is not responding.') {
  if (res.headersSent) return res.destroy()
  res.writeHead(502, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify({ error: 'hermes_unreachable', detail }))
}
