// Murmur's Hermes instances, and the API that manages them. The app uses every
// one at once: each request says which Hermes it's for.
//
//   GET    /murmur/connections               → State: every Hermes with its status, first one first
//   POST   /murmur/connections               {name?, url, username?, password?, activate?} → tests, saves
//                                             {url, signIn}: signed in with single sign-on instead (sso.ts)
//                                             {found: id, username?, password?, activate?}: one Murmur found (setup.ts)
//                                             {builtin: true, activate?}: the Hermes that comes with Murmur
//   PATCH  /murmur/connections/:id           {name} renames; {url, username?, password?} tests, then saves
//   DELETE /murmur/connections/:id           → forgets one (never the managed one or the built-in)
//   POST   /murmur/connections/:id/activate  → (apps from before every Hermes was used at once) this browser's choice
//
// The older single-Hermes API still works, on the Hermes the request is for:
//
//   GET    /murmur/connection        → its Connection
//   POST   /murmur/connection/test   {url, username?, password?} → Connection, nothing saved
//   PUT    /murmur/connection        {url, username?, password?} → tests, saves (adds one on a first run)
//   DELETE /murmur/connection        → forgets it
//
// Which Hermes a request is for: the `x-murmur-hermes` header (REST) or the
// `?hermes=` parameter (a socket, a picture, a download); else the browser's
// `murmur_hermes` cookie, which names the first; else the first. A named id
// that no longer exists is refused (409 hermes_gone) rather than quietly sent
// to another Hermes, so one Hermes's things never reach another.
//
// The app learns which Hermes there are from the `murmur_servers` cookie, sent
// with the page: their ids, first one first.

import type http from 'node:http'
import { forgetHermes } from './browser-frames.ts'
import { forgetMade } from './made.ts'
import { forgetSaid } from './said.ts'
import {
  addBuiltin,
  addTarget,
  builtinConfig,
  cleanName,
  keyed,
  listTargets,
  memo,
  normalizeUrl,
  removeTarget,
  updateTarget,
  UrlError,
  type Credentials,
  type Sso,
  type Target,
} from './config.ts'
import { createHermes, MIN_HERMES_VERSION, type ConnectionInfo, type Hermes } from './hermes.ts'
import { appendCookie, readCookie, readJson, secure, sendJson } from './http.ts'
import { candidateById, publicStatus } from './discovery.ts'
import { takeGrant, type Grant } from './sso.ts'

export const HERMES_COOKIE = 'murmur_hermes'
export const SERVERS_COOKIE = 'murmur_servers'
export const HERMES_HEADER = 'x-murmur-hermes'
export const HERMES_PARAM = 'hermes'
const COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60

export type Connection = ConnectionInfo & { id: string; name: string }
type State = { active: string; connections: Connection[] }

// Loaded on first use, once the server's settings are known (config.ts).
const known = memo(() => ({ targets: listTargets(), instances: new Map<string, Hermes>() }))
const dropped = new Set<(hermes: Hermes) => void>()

/** Called with a Hermes whose sign-in or address changed, or that was removed, so its live sockets close. Returns a function that stops calling it. */
export function onDrop(fn: (hermes: Hermes) => void) {
  dropped.add(fn)
  return () => void dropped.delete(fn)
}

const targets = () => known().targets
const find = (id: string | null | undefined) => (id ? targets().find((t) => t.id === id) : undefined)

export function instance(target: Target) {
  const { instances } = known()
  let hermes = instances.get(target.id)
  if (!hermes) instances.set(target.id, (hermes = keeping(createHermes(target))))
  return hermes
}

/** A saved Hermes keeps its single sign-on's newest refresh token in murmur.json. */
function keeping(hermes: Hermes) {
  const { id, source } = hermes.target
  if (source === 'saved') hermes.keepSignIn((sso: Sso) => updateTarget(id, { sso }))
  return hermes
}

/** Every Hermes this Murmur has (not the unsaved default). */
export const knownTargets = () => targets().filter((t) => t.source !== 'default')

/** Re-read the list after a change, and drop what changed underneath. */
export function reload(changed?: string) {
  const { instances } = known()
  known().targets = listTargets()
  for (const [id, hermes] of [...instances]) {
    if (id === changed || !find(id)) {
      instances.delete(id)
      for (const fn of dropped) fn(hermes)
    }
  }
}

// ── Which Hermes ──────────────────────────────────────────────────────────

const pinnedId = (req: http.IncomingMessage, url?: URL) => {
  const header = req.headers[HERMES_HEADER]
  return (typeof header === 'string' && header) || url?.searchParams.get(HERMES_PARAM) || null
}

/** The browser's choice: its cookie, or the first. */
const browserTarget = (req: http.IncomingMessage) => find(readCookie(req, HERMES_COOKIE)) ?? targets()[0]

/** The Hermes a request is for, or null when it was pinned to one that's gone. */
function targetFor(req: http.IncomingMessage, url?: URL) {
  const pinned = pinnedId(req, url)
  const target = pinned ? (find(pinned) ?? null) : browserTarget(req)
  // Editing an address keeps the entry's id. A change sent for its former
  // occupant must stop here even before the browser has heard about the move.
  const expected = req.headers['x-murmur-address']
  if (target && expected !== undefined && expected !== encodeURIComponent(target.url)) return null
  const address = url?.pathname === '/hermes/api/ws' ? url.searchParams.get('murmur-address') : null
  if (target && address !== null && address !== target.url) return null
  return target
}

/** The Hermes to proxy a request to, or null (answer 409 hermes_gone). */
export function hermesFor(req: http.IncomingMessage, url: URL): Hermes | null {
  const target = targetFor(req, url)
  return target ? instance(target) : null
}

/** The Hermes a request is for, as its saved entry, or null when it was pinned to one that's gone. */
export const requestTarget = (req: http.IncomingMessage): Target | null => targetFor(req) ?? null

/** One Hermes by id, or null once it's been removed (telegram.ts, which outlives requests). */
export function hermesById(id: string): Hermes | null {
  const target = find(id)
  return target ? instance(target) : null
}

// ── The keyed Hermes's address ────────────────────────────────────────────

/** How often a saved Hermes is checked for having moved to the keyed address. */
const FOLLOW_MS = 60_000

/**
 * A saved Hermes on the keyed Hermes's host at another port moves to the
 * keyed address (keyFor) once that answers: when it's the same Hermes (the
 * same install), or the old port no longer answers at all. That's the Hermes
 * Agent app on umbrelOS, whose face moved from its dashboard (:18789) to its
 * Webapp, which lets Murmur in with the key alone. It keeps its id, its name
 * and its place, so the app carries on with its chats.
 */
export async function followKeyed() {
  const given = keyed()
  if (!given) return
  const host = new URL(given.url).hostname
  const movable = knownTargets().filter((t) => t.source === 'saved' && t.url !== given.url && new URL(t.url).hostname === host)
  if (!movable.length) return
  const there = await publicStatus(given.url)
  if (!there) return
  for (const target of movable) {
    if (targets().some((t) => t.url === given.url)) return
    const here = await publicStatus(target.url)
    if (here && !(here.installId && here.installId === there.installId)) continue
    updateTarget(target.id, { url: given.url, credentials: null, sso: null })
    reload(target.id)
    console.log(`Murmur: ${target.name} moved to ${given.url}.`)
  }
}

let following: ReturnType<typeof setInterval> | null = null

/** Check now, then every minute. */
export function startFollowing() {
  if (following || !keyed()) return
  const check = () => void followKeyed().catch((error) => console.warn(`Murmur: ${(error as Error).message}`))
  following = setInterval(check, FOLLOW_MS)
  following.unref?.()
  check()
}

export function stopFollowing() {
  if (following) clearInterval(following)
  following = null
}

/** The first Hermes, for the startup line. */
export const firstTarget = () => targets()[0]

export const cookieFor = (req: http.IncomingMessage, id: string) =>
  `${HERMES_COOKIE}=${id}; Path=/; Max-Age=${COOKIE_MAX_AGE_S}; SameSite=Lax${secure(req) ? '; Secure' : ''}`

/** Every Hermes's id, first one first: what the app reads before it asks anything. */
const serverIds = () => targets().map((t) => t.id).join('.')
export const serversCookie = (req: http.IncomingMessage) =>
  `${SERVERS_COOKIE}=${serverIds()}; Path=/; Max-Age=${COOKIE_MAX_AGE_S}; SameSite=Lax${secure(req) ? '; Secure' : ''}`

/**
 * Keep the browser's cookies saying which Hermes there are. Sent with the
 * page itself, so the app knows them (and whose things in local storage are
 * whose) before it asks anything. Not HttpOnly for that reason: they're ids,
 * not credentials. `murmur_servers` lists every one; `murmur_hermes` names
 * the first, which is where a request that names none goes (it was once the
 * browser's choice of one, and a page loading means the app that reads
 * `murmur_servers` is the one running).
 */
export function syncHermesCookie(req: http.IncomingMessage, res: http.ServerResponse, page?: URL) {
  if (readCookie(req, SERVERS_COOKIE) !== serverIds()) appendCookie(res, serversCookie(req))
  const chosen = readCookie(req, HERMES_COOKIE)
  const first = targets()[0].id
  if (page ? chosen !== first : !find(chosen)) appendCookie(res, cookieFor(req, first))
}

// ── Describing ────────────────────────────────────────────────────────────

export const describe = async (target: Target, fresh = false): Promise<Connection> => {
  const hermes = instance(target)
  const info = await (fresh ? hermes.check() : hermes.status())
  return { id: target.id, name: target.name, ...info }
}

export async function state(req: http.IncomingMessage, active = browserTarget(req).id): Promise<State> {
  return { active, connections: await Promise.all(targets().map((t) => describe(t))) }
}

// ── Changing ──────────────────────────────────────────────────────────────

export type Body = {
  name?: unknown
  url?: unknown
  username?: unknown
  password?: unknown
  activate?: unknown
  found?: unknown
  builtin?: unknown
  /** A finished single sign-on (sso.ts), in place of a username and password. */
  signIn?: unknown
}

const SIGN_IN_GONE = 'That sign-in has expired. Sign in again.'

/**
 * What a form describes. A blank password keeps the saved one for the same
 * address and user; no sign-in at all keeps a saved single sign-on for the
 * same address.
 */
function candidate(body: Body, saved?: Target): { url: string; credentials?: Credentials; sso?: Grant | Sso } {
  const url = normalizeUrl(body.url)
  if (body.signIn !== undefined) {
    const grant = takeGrant(body.signIn, url)
    if (!grant) throw new SignInGone()
    return { url, sso: grant }
  }
  const username = typeof body.username === 'string' ? body.username.trim() : ''
  let password = typeof body.password === 'string' ? body.password : ''
  if (username && !password && saved?.url === url && saved.credentials?.username === username) {
    password = saved.credentials.password
  }
  if (username && password) return { url, credentials: { username, password } }
  return { url, sso: !username && saved?.url === url && saved.sso ? saved.sso : undefined }
}

class SignInGone extends Error {}

const urlProblem = (body: Body, error: UrlError): ConnectionInfo => ({
  url: typeof body.url === 'string' ? body.url : '',
  managed: false,
  source: 'saved',
  mode: 'unknown',
  status: 'unreachable',
  error: error.message,
})

/** Test what a form describes. Connected: returns the trial, already signed in. Else answers 422 and returns null. */
async function trial(res: http.ServerResponse, body: Body, saved?: Target) {
  let next: ReturnType<typeof candidate>
  try {
    next = candidate(body, saved)
  } catch (error) {
    if (error instanceof SignInGone) {
      sendJson(res, 422, { ...urlProblem(body, new UrlError(SIGN_IN_GONE)), mode: 'sso', status: 'needs-login' })
      return null
    }
    if (!(error instanceof UrlError)) throw error
    sendJson(res, 422, urlProblem(body, error))
    return null
  }
  const other = targets().find((t) => t.url === next.url && t.id !== saved?.id && t.source !== 'default')
  if (other) {
    sendJson(res, 409, { error: `Murmur is already connected to this Hermes, as “${other.name}”.` })
    return null
  }
  const id = saved?.id ?? 'new'
  // Its saved single sign-on, unchanged: asked through the one Hermes that renews it, never a second.
  const hermes =
    saved && next.sso && next.sso === saved.sso
      ? instance(saved)
      : createHermes({ id, name: '', url: next.url, source: 'saved', credentials: next.credentials, sso: next.sso })
  const info = await hermes.check()
  if (info.status !== 'connected') {
    sendJson(res, 422, { id, name: saved?.name ?? '', ...info })
    return null
  }
  // Reachable but too old: saying so now beats an app that half works.
  if (info.outdated) {
    const error = `This Hermes is version ${info.hermesVersion}. Murmur needs ${MIN_HERMES_VERSION} or newer, so update Hermes and try again.`
    sendJson(res, 422, { id, name: saved?.name ?? '', ...info, error })
    return null
  }
  return { ...next, hermes }
}

/** Add one. Its trial is already signed in, so it carries on as the real thing. */
async function add(res: http.ServerResponse, body: Body) {
  const tried = await trial(res, body)
  if (!tried) return null
  const target = addTarget({
    name: cleanName(body.name),
    url: tried.url,
    credentials: tried.credentials,
    sso: tried.hermes.sso() ?? undefined,
  })
  reload()
  known().instances.set(target.id, keepingAs(tried.hermes, target.id))
  return target
}

/**
 * A trial that became a saved Hermes keeps its sign-in there from now on, and goes by its saved
 * id: what's noted of it (a restart it's asked for, say) is for that Hermes, not for "new".
 */
function keepingAs(hermes: Hermes, id: string) {
  hermes.target.id = id
  hermes.keepSignIn((sso: Sso) => updateTarget(id, { sso }))
  return hermes
}

const NOT_FOUND = 'That Hermes isn’t answering anymore.'

/**
 * Add what a request names: an address, one Murmur found (by id, so the app
 * never says where a sign-in goes), or the built-in. Null when it answered
 * already (it couldn't be added).
 */
export async function addNamed(res: http.ServerResponse, body: Body): Promise<Target | null> {
  if (body.builtin === true) {
    if (!builtinConfig()) {
      sendJson(res, 404, { error: 'not_found', message: 'This Murmur doesn’t come with a Hermes.' })
      return null
    }
    const target = addBuiltin()
    reload()
    return target
  }
  if (body.found !== undefined) {
    const found = candidateById(body.found)
    if (!found) {
      sendJson(res, 404, { error: 'not_found', message: NOT_FOUND })
      return null
    }
    return add(res, { ...body, url: found.url, name: body.name ?? found.label })
  }
  return add(res, body)
}

/** Change one's address or sign-in, keeping its id (and so the browser's things for it). */
async function update(res: http.ServerResponse, target: Target, body: Body) {
  const tried = await trial(res, body, target)
  if (!tried) return null
  // Another address can be a different Hermes with the very same chat names and counts.
  if (tried.url !== find(target.id)?.url) forgetSaid(target.id)
  updateTarget(target.id, {
    url: tried.url,
    credentials: tried.credentials ?? null,
    sso: tried.hermes.sso(),
    name: cleanName(body.name),
  })
  reload(target.id)
  known().instances.set(target.id, keepingAs(tried.hermes, target.id))
  return find(target.id)!
}

function remove(req: http.IncomingMessage, res: http.ServerResponse, target: Target) {
  removeTarget(target.id)
  // What its agents' browsers were showing goes with it, the list of what they made, and what their chats last said.
  forgetHermes(target.id)
  forgetMade(target.id)
  forgetSaid(target.id)
  reload()
  appendCookie(res, serversCookie(req))
  // This browser's requests that name no Hermes went to it: they go to the first now.
  if (browserTarget(req).id !== readCookie(req, HERMES_COOKIE)) appendCookie(res, cookieFor(req, targets()[0].id))
}

const reply = (res: http.ServerResponse, status: number, body: unknown) => (sendJson(res, status, body), true)

const MANAGED = 'Murmur’s server configuration sets this Hermes, so it can’t be changed here.'
const BUILTIN_FIXED = 'Murmur’s built-in Hermes comes with Murmur, so it can’t be changed here.'

export async function handleConnection(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
  // ── The list ──
  if (path === '/murmur/connections') {
    if (req.method === 'GET') return reply(res, 200, await state(req))
    if (req.method !== 'POST') return false
    const body = (await readJson(req).catch(() => ({}))) as Body
    const target = await addNamed(res, body)
    if (!target) return true
    appendCookie(res, serversCookie(req))
    let active: string | undefined
    if (body.activate === true) {
      appendCookie(res, cookieFor(req, target.id))
      active = target.id
    }
    sendJson(res, 200, { connection: await describe(target, true), ...(await state(req, active)) })
    return true
  }

  const one = /^\/murmur\/connections\/([A-Za-z0-9]{1,32})(\/activate)?$/.exec(path)
  if (one) {
    const target = find(one[1])
    if (!target) return reply(res, 404, { error: 'Murmur doesn’t know that Hermes.' })
    if (one[2]) {
      if (req.method !== 'POST') return false
      appendCookie(res, cookieFor(req, target.id))
      sendJson(res, 200, await state(req, target.id))
      return true
    }
    if (req.method === 'PATCH') {
      const body = (await readJson(req).catch(() => ({}))) as Body
      const name = cleanName(body.name)
      if (body.url === undefined && body.username === undefined && body.password === undefined && body.signIn === undefined) {
        if (!name) return reply(res, 422, { error: 'Give this Hermes a name.' })
        if (target.source === 'default') return reply(res, 409, { error: 'Connect to this Hermes before naming it.' })
        updateTarget(target.id, { name })
        known().targets = listTargets()
        sendJson(res, 200, { connection: await describe(find(target.id)!), ...(await state(req)) })
        return true
      }
      if (target.source !== 'saved') return reply(res, 409, { error: target.source === 'builtin' ? BUILTIN_FIXED : MANAGED })
      const updated = await update(res, target, body)
      if (updated) sendJson(res, 200, { connection: await describe(updated, true), ...(await state(req)) })
      return true
    }
    if (req.method === 'DELETE') {
      if (target.source === 'builtin') return reply(res, 409, { error: 'Murmur’s built-in Hermes comes with Murmur, so it can’t be removed.' })
      if (target.source !== 'saved') return reply(res, 409, { error: 'Murmur’s server configuration sets this Hermes, so it can’t be removed.' })
      remove(req, res, target)
      sendJson(res, 200, await state(req))
      return true
    }
    return false
  }

  // ── The single-Hermes API, on this request's Hermes ──
  if (!path.startsWith('/murmur/connection')) return false
  const target = targetFor(req)
  if (!target) return reply(res, 409, { error: 'hermes_gone' })

  if (path === '/murmur/connection' && req.method === 'GET') {
    sendJson(res, 200, await describe(target, true))
    return true
  }
  if (path === '/murmur/connection/test' && req.method === 'POST') {
    const body = (await readJson(req).catch(() => ({}))) as Body
    try {
      const { url, credentials, sso } = candidate({ ...body, signIn: undefined }, target)
      // A saved single sign-on is only ever renewed by its own Hermes: ask that one.
      if (sso) return reply(res, 200, await describe(target, true))
      sendJson(res, 200, { id: target.id, name: target.name, ...(await createHermes({ ...target, source: 'saved', url, credentials, sso: undefined, token: undefined }).check()) })
    } catch (error) {
      if (!(error instanceof UrlError)) throw error
      sendJson(res, 422, urlProblem(body, error))
    }
    return true
  }
  const saving = path === '/murmur/connection' && req.method === 'PUT'
  const forgetting = path === '/murmur/connection' && req.method === 'DELETE'
  if (!saving && !forgetting) return false
  if (target.source === 'env') return reply(res, 409, { error: MANAGED })
  if (target.source === 'builtin') return reply(res, 409, { error: BUILTIN_FIXED })

  if (forgetting) {
    if (target.source !== 'saved') return reply(res, 409, { error: 'There’s no saved Hermes to forget.' })
    remove(req, res, target)
    sendJson(res, 200, await describe(targets()[0], true))
    return true
  }
  const body = (await readJson(req).catch(() => ({}))) as Body
  // A first run (nothing saved yet) adds one; otherwise this changes the one in use.
  const saved = target.source === 'default' ? await add(res, body) : await update(res, target, body)
  if (!saved) return true
  appendCookie(res, serversCookie(req))
  if (saved.id !== readCookie(req, HERMES_COOKIE)) appendCookie(res, cookieFor(req, saved.id))
  sendJson(res, 200, await describe(saved, true))
  return true
}
