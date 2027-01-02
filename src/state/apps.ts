// Apps an agent can use: Murmur's catalog of MCP servers (Notion, Linear,
// Todoist…; apps-catalog.ts), each hosted by the app's maker and mostly
// signed into with OAuth. MCP servers are per agent (each profile keeps its
// own list and its own sign-ins), so everything here is for one agent.
//
// Connecting one: Murmur adds it at its address, as any MCP server is added,
// then asks Hermes to start the sign-in. Hermes would send the app back to its
// own address, which the browser can't reach, so Murmur first sets the
// server's oauth.redirect_uri to its own relay for it (server/oauth-return.ts).
// The sign-in opens in a new tab, and this tab asks Hermes how it's going
// until the app's keys are saved.

import { create } from 'zustand'
import { useQueries, useQuery, type QueryClient } from '@tanstack/react-query'
import { api, HermesError } from '@/hermes/rest'
import { openChats, rpc, wireOf } from '@/hermes/gateway'
import { byHermes, firstHermes, hermesOf, isMain, profileOf } from '@/hermes/instance'
import { keptByAgent } from '@/hermes/kept'
import { isDesktop } from '@/lib/desktop'
import { appName } from '@/features/apps/marks'
import type { CatalogApp } from './apps-catalog'

export type { CatalogApp }

export type AppServer = {
  name: string
  url?: string | null
  /** A server Hermes starts itself, on its own computer, rather than one at an address. */
  command?: string | null
  auth?: string | null
  enabled: boolean
  source?: string
}

type Flow = {
  flow_id: string
  status: 'starting' | 'authorization_required' | 'approved' | 'error'
  authorization_url?: string | null
  error?: string | null
  /** Once it's approved, what the app offers. */
  tools?: Tool[]
}

const q = (profile: string) => `profile=${encodeURIComponent(profile)}`
const path = (name: string) => encodeURIComponent(name)

// ── The catalog ─────────────────────────────────────────────────────────────

// Everyday apps lead, roughly by how many people use them; developer tools follow.
const EVERYDAY = [
  'notion',
  'todoist',
  'canva',
  'figma',
  'linear',
  'airtable',
  'calendly',
  'miro',
  'clickup',
  'monday',
  'atlassian',
  'gamma',
  'craft',
  'fireflies',
  'wordpress-com',
  'webflow',
  'paypal',
  'square',
  'stripe',
  'robinhood',
  'twelve-data',
  'wolfram',
  'kiwi',
  'trivago',
  'alltrails',
  'intercom',
  'attio',
  'close',
  'klaviyo',
  'comfy-cloud',
]

/** The catalog, split into everyday apps (in order) and developer tools. */
export function arrange(apps: CatalogApp[]) {
  const rank = (a: CatalogApp) => EVERYDAY.indexOf(a.name)
  return {
    everyday: apps.filter((a) => rank(a) >= 0).sort((a, b) => rank(a) - rank(b)),
    developer: apps.filter((a) => rank(a) < 0).sort((a, b) => appName(a.name).localeCompare(appName(b.name))),
  }
}

export const appsKey = (profile: string) => ['apps', profile] as const
/** How the servers added by their address are doing (mcp-servers.ts). */
export const reachKey = (profile: string) => ['mcp-reach', profile] as const

const serversOf = async (profile: string) => (await api.get<{ servers: AppServer[] }>(`/api/mcp/servers?${q(profile)}`)).servers

/** The apps (MCP servers) an agent has. Ones a plugin brings along aren't the person's to change. */
export function useAgentApps(profile: string, enabled = true) {
  return useQuery({
    queryKey: appsKey(profile),
    enabled,
    queryFn: async () => (await serversOf(profile)).filter((s) => s.source !== 'plugin'),
    staleTime: 30_000,
  })
}

// ── Whether each one works ──────────────────────────────────────────────────

export type Health = 'ok' | 'signin' | 'down'

export function healthOf(server: Pick<AppServer, 'auth'>, probe: { ok: boolean; error?: string }): Health {
  if (probe.ok) return 'ok'
  if (server.auth === 'oauth' && /oauth|token|authori[sz]|regist|redirect/i.test(probe.error ?? '')) return 'signin'
  return 'down'
}

export type Tool = { name: string; description?: string }
export type Probe = { ok: boolean; error?: string; tools?: Tool[] }

// Hermes's test connects to the app for real, and stumbles when several run at once: one at a time.
// As each ends it also ends every sign-in still open (docs/hermes/workarounds.md), so a sign-in waits its
// turn to start, and the tests wait until it's over. One the person is waiting on (a server they just
// added) goes to the front, and doesn't wait for that.
type Job = {
  profile: string
  urgent: boolean
  run: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}
const waiting: Job[] = []
let running = false
function inLine<T>(profile: string, run: () => Promise<T>, urgent = false): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const job = { profile, urgent, run, resolve, reject } as Job
    if (urgent) waiting.unshift(job)
    else waiting.push(job)
    void next()
  })
}
async function next() {
  if (running) return
  const at = waiting.findIndex((job) => job.urgent || !signingIn(hermesOf(job.profile)))
  if (at < 0) return
  const [job] = waiting.splice(at, 1)
  running = true
  try {
    job.resolve(await job.run())
  } catch (error) {
    job.reject(error)
  } finally {
    running = false
    void next()
  }
}

/**
 * Whether Hermes broke off, so nobody can say what came of it: a 500, as when it cuts a test short because another one
 * ended (from your phone, say), or a 502, when it hung up without an answer.
 */
const hungUp = (e: unknown) => e instanceof HermesError && (e.status === 500 || e.status === 502)
/** Asks once more, a moment later, if Hermes hangs up. For what does no harm twice. */
const twice = <T>(ask: () => Promise<T>) =>
  ask().catch(async (e) => {
    if (!hungUp(e)) throw e
    await wait(1000)
    return ask()
  })

/** Connects to one of an agent's servers for real, lists what it offers, and lets go. */
export function probeServer(profile: string, name: string, { urgent = false } = {}) {
  return inLine(profile, () => twice(() => api.post<Probe>(`/api/mcp/servers/${path(name)}/test?${q(profile)}`)), urgent)
}

/** How each switched-on app is doing; undefined while checking, or when Hermes couldn't say. */
export function useAppHealth(profile: string, servers: AppServer[] | undefined, enabled = true) {
  const on = (servers ?? []).filter((s) => s.enabled && s.name !== 'umbrel')
  const results = useQueries({
    queries: on.map((s) => ({
      queryKey: ['apps-health', profile, s.name, s.url] as const,
      enabled,
      queryFn: () =>
        probeServer(profile, s.name).then((probe) => healthOf(s, probe)),
      staleTime: 5 * 60_000,
      retry: false,
    })),
  })
  return Object.fromEntries(on.map((s, i) => [s.name, results[i]?.data])) as Record<string, Health | undefined>
}

// ── Connecting ──────────────────────────────────────────────────────────────

type Phase =
  /** Adding it to the agent and starting the sign-in. */
  | 'adding'
  /** The sign-in is open in another tab. */
  | 'signing-in'
  /** The browser wouldn't open the tab: it takes a tap. */
  | 'blocked'
  | 'done'
  | 'failed'

export type Connection = {
  phase: Phase
  url?: string
  flowId?: string
  message?: string
  added?: boolean
  /** Connected with a token instead: there's no sign-in to open. */
  token?: boolean
  /** What it offers, once it's signed in to. */
  tools?: Tool[]
}

type Store = Record<string, Connection>
export const useConnections = create<Store>(() => ({}))
export const keyOf = (profile: string, app: string) => `${profile}\n${app}`
const patch = (key: string, next: Connection | null) =>
  useConnections.setState((all) => {
    const copy = { ...all }
    if (next) copy[key] = next
    else delete copy[key]
    return copy
  }, true)

export const useConnection = (profile: string, app: string | undefined) =>
  useConnections((all) => (app ? all[keyOf(profile, app)] : undefined))

/** Whether an app is still being connected. */
export const isBusy = (phase: string | undefined) => phase === 'adding' || phase === 'signing-in' || phase === 'blocked'

/** How a connection under way turns out, once it has. Nothing when it's called off. */
export function connectionOver(profile: string, app: string) {
  const now = () => useConnections.getState()[keyOf(profile, app)]
  return new Promise<Connection | undefined>((resolve) => {
    if (!isBusy(now()?.phase)) return resolve(now())
    const stop = useConnections.subscribe(() => {
      if (isBusy(now()?.phase)) return
      stop()
      resolve(now())
    })
  })
}

/** Whether anything is being connected on a Hermes. Once nothing is, its tests go on. */
const signingIn = (hermes: string | null) =>
  Object.entries(useConnections.getState()).some(([key, c]) => isBusy(c.phase) && hermesOf(key.split('\n')[0]) === hermes)
useConnections.subscribe(() => void next())

/**
 * Where the app sends the browser back: Murmur's relay to Hermes. To a Hermes
 * other than the first, the address says which (the first's stays as it
 * always was, since apps signed into before know it by that).
 */
export const returnUrl = (origin: string, app: string, hermes: string | null = firstHermes()) =>
  `${origin}/hermes/api/mcp/oauth/callback/${path(app)}${hermes && hermes !== firstHermes() ? `?hermes=${encodeURIComponent(hermes)}` : ''}`

/** Has an app the agent has send the browser back to Murmur, once it's signed in to. Where that is. */
export async function returnHere(profile: string, app: string) {
  const redirect_uri = returnUrl(location.origin, app, hermesOf(profile))
  await twice(() => api.put(`/api/config?${q(profile)}`, { config: { mcp_servers: { [app]: { oauth: { redirect_uri } } } }, profile }))
  return redirect_uri
}

/** Whether what went wrong is where the app would send the browser back to. (An https address it mentions isn't.) */
export const wantsHttps = (raw: string) => /redirect.?uri|\bhttps\b(?!:\/\/)/i.test(raw)

/** What went wrong, in a sentence for the person. `secure`: Murmur is on https or this computer. */
export function friendlyError(name: string, raw: string, secure: boolean) {
  if (wantsHttps(raw))
    return secure
      ? `${name} didn’t accept Murmur’s address.`
      : `${name} only signs in on a secure address. Open Murmur over https to connect it.`
  if (/pre-approved|manually-registered|automatic client registration|registration (\(403\)|response|failed: 4)/i.test(raw))
    return `${name} doesn’t let Hermes sign in to it yet.`
  if (/expired|timed? ?out|not found/i.test(raw)) return 'The sign-in took too long. Try again.'
  return `Couldn’t connect ${name}. Try again in a moment.`
}

export const secureHere = () => location.protocol === 'https:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)

/**
 * A tab opened in the tap itself, since browsers block ones opened later. It
 * says "Opening Notion…" until the sign-in is ready, and after a while that it's
 * still on its way. The desktop app opens sign-ins in the person's browser
 * instead, so there's none.
 */
export function openSignInTab(name: string): Window | null {
  if (isDesktop) return null
  const tab = window.open('', '_blank')
  if (!tab) return null
  try {
    tab.opener = null
    const doc = tab.document
    doc.title = name
    // (A page without this is laid out for a desktop, and its words are tiny on a phone.)
    doc.head.append(Object.assign(doc.createElement('meta'), { name: 'viewport', content: 'width=device-width, initial-scale=1' }))
    doc.documentElement.style.colorScheme = 'light dark'
    doc.body.style.cssText =
      'margin:0;height:100dvh;display:grid;place-content:center;gap:4px;text-align:center;font:15px/1.4 -apple-system,system-ui,sans-serif;color:GrayText;background:Canvas'
    const say = (words: string) => doc.body.appendChild(Object.assign(doc.createElement('div'), { textContent: words }))
    say(`Opening ${name}…`)
    say('This can take a few more seconds.').animate({ opacity: [0, 1] }, { delay: 4000, duration: 400, fill: 'both' })
  } catch {
    // It still opens the sign-in.
  }
  return tab
}

/** Shows the sign-in: in the tab opened for it, else a new one. False when the browser refused. */
export function showSignIn(url: string, tab?: Window | null) {
  if (tab && !tab.closed) {
    tab.location.replace(url)
    return true
  }
  const opened = window.open(url, '_blank')
  if (opened) opened.opener = null
  // The desktop app hands it to the browser and says no window opened.
  return !!opened || isDesktop
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A sign-in just called off isn't over until Hermes has tried its server three more times: eight seconds, and what the server takes. How often that's asked about, and how many times. */
const WINDS_DOWN = { every: 1200, times: 12 }

const startSignIn = (profile: string, app: string) =>
  inLine(
    profile,
    async () => {
      for (let i = 0; ; i++) {
        try {
          return await twice(() => api.post<Flow>(`/api/mcp/servers/${path(app)}/auth?${q(profile)}`))
        } catch (e) {
          if (!(e instanceof HermesError && e.status === 409 && /in progress/i.test(e.message)) || i >= WINDS_DOWN.times) throw e
          await wait(WINDS_DOWN.every)
        }
      }
    },
    true,
  )

/**
 * Waits for Hermes to put back the sign-in an app had before one Hermes began in a chat, which until 1.1.2 it does as
 * that one winds down: over any made meanwhile. Where there was none, nothing shows when that is, so it takes as long as it can.
 */
export async function signInBack(profile: string, app: string) {
  type Listed = { servers: { name: string; oauth_tokens_present?: boolean | null }[] }
  for (let i = 0; i < WINDS_DOWN.times; i++) {
    const { servers } = await rpc<Listed>('mcp.servers.list', { profile }).catch((): Listed => ({ servers: [] }))
    if (servers.some((s) => s.name === app && s.oauth_tokens_present)) return
    await wait(WINDS_DOWN.every)
  }
}

/** Adds a server to the agent's list. When Hermes hangs up on that, the list says whether it did. */
export async function saveServer(profile: string, server: { name: string; url: string; auth?: string; bearer_token?: string }) {
  const save = () => api.post(`/api/mcp/servers?${q(profile)}`, { ...server, profile })
  try {
    await save()
  } catch (e) {
    if (!hungUp(e)) throw e
    await wait(1000)
    if (!(await serversOf(profile)).some((s) => s.name === server.name && s.url === server.url)) await save()
  }
}

export async function removeServer(profile: string, app: string) {
  try {
    await twice(() => api.delete(`/api/mcp/servers/${path(app)}?${q(profile)}`))
  } catch (e) {
    if (!(e instanceof HermesError && e.status === 404)) throw e
  }
}

/** Running chats (on the agent's Hermes) pick up the change now rather than on their next start. */
export const reload = (profile: string) => reloadAgents([profile])

/**
 * The same for these agents. Hermes runs each agent apart: an agent no reload names doesn't know
 * the app at all, in a new chat either, so each is named.
 *
 * Where the dashboard runs the chats, a reload that names none is the main agent's, and every other
 * agent is reached only through one of its chats, so each of theirs is named too, all at once.
 */
export async function reloadAgents(agentIds: readonly string[]) {
  const reload = (params: Record<string, unknown>, hermes: string | null) =>
    rpc('reload.mcp', { confirm: true, ...params }, undefined, hermes).catch(() => {})
  for (const [hermes, ids] of byHermes(agentIds)) {
    if (await wireOf(hermes).catch(() => undefined)) {
      for (const profile of ids) await reload({ profile }, hermes)
      continue
    }
    const named = ids.filter((id) => !isMain(id)).flatMap((id) => openChats(hermes, profileOf(id)).slice(0, 1))
    await Promise.all([reload({}, hermes), ...named.map((session_id) => reload({ session_id }, hermes))])
  }
}

/** A sign-in under way, which is the agent's own: asked about without saying whose, Hermes says there's none. */
const flowPath = (profile: string, flowId: string) => `/api/mcp/oauth/flows/${encodeURIComponent(flowId)}?${q(profile)}`
const callOff = (profile: string, flowId: string) => twice(() => api.delete(flowPath(profile, flowId))).catch(() => {})

/** The last sign-in this browser opened for each app, by agent: kept, since a reload half-way forgets the rest. */
const lastSignIn = keptByAgent<Record<string, string>>('murmur:app-sign-ins')

/**
 * Lets go of an app's sign-in left open, its tab closed or Murmur reloaded half-way. For five minutes it would
 * hold Hermes's place for this app, which starts no other meanwhile.
 */
export async function letGo(profile: string, app: string) {
  const left = useConnections.getState()[keyOf(profile, app)]?.flowId ?? lastSignIn.get(profile)?.[app]
  if (left) await callOff(profile, left)
}

/** An app's address, with the details the person gave in place of their ${NAME}s. */
export const addressOf = (app: Pick<CatalogApp, 'url' | 'required_env'>, env: Record<string, string> = {}) =>
  app.required_env.reduce((url, e) => url.replaceAll(`\${${e.name}}`, env[e.name]?.trim() ?? ''), app.url ?? '')

/**
 * Adds an app from the catalog to an agent: at its address, signed into or
 * not, switched on, with the tools its entry leaves out or keeps. False when
 * the agent had it already, which is left as it was.
 */
export async function addApp(profile: string, app: CatalogApp, env?: Record<string, string>) {
  const auth = app.auth_type === 'oauth' ? 'oauth' : 'none'
  try {
    await saveServer(profile, { name: app.name, url: addressOf(app, env), auth })
  } catch (e) {
    if (e instanceof HermesError && e.status === 409 && /already exists/i.test(e.message)) return false
    throw e
  }
  // The rest isn't said when adding by address: Hermes merges it into the server just saved.
  const server = { enabled: true, ...(app.tools && { tools: app.tools }) }
  try {
    await twice(() => api.put(`/api/config?${q(profile)}`, { config: { mcp_servers: { [app.name]: server } }, profile }))
  } catch (e) {
    await removeServer(profile, app.name).catch(() => {})
    throw e
  }
  return true
}

/** Reads again what the agent has, and how each is doing. Only the first is waited for: a test may be waiting for this sign-in. */
export function refresh(qc: QueryClient, profile: string) {
  void qc.invalidateQueries({ queryKey: ['apps-health', profile] })
  void qc.invalidateQueries({ queryKey: reachKey(profile) })
  return qc.invalidateQueries({ queryKey: appsKey(profile) })
}

/**
 * Connects an app to an agent: adds it (with `env`, for the few that ask for
 * something) and, for one that's signed into, starts the sign-in in `tab`.
 * Progress is in useConnection. If it doesn't work out, an app added here is
 * taken away again, so nothing half-connected stays behind. `ready`: what has
 * to be over first.
 */
export async function connectApp(
  qc: QueryClient,
  profile: string,
  app: CatalogApp,
  { name, tab, env, added: had, ready }: { name: string; tab?: Window | null; env?: Record<string, string>; added: boolean; ready?: Promise<unknown> },
) {
  const key = keyOf(profile, app.name)
  const left = letGo(profile, app.name)
  patch(key, { phase: 'adding' })
  await left
  let added = false
  try {
    await ready
    if (!had) added = await addApp(profile, app, env)
    if (app.auth_type !== 'oauth') {
      tab?.close()
      await reload(profile)
      await refresh(qc, profile)
      return patch(key, { phase: 'done', added })
    }
    await signIn(qc, profile, app.name, { name, added, show: (url) => showSignIn(url, tab) })
  } catch (e) {
    tab?.close()
    if (added) await removeServer(profile, app.name).catch(() => {})
    patch(key, { phase: 'failed', message: friendlyError(name, (e as Error).message ?? '', secureHere()) })
    void refresh(qc, profile)
  }
}

/**
 * Starts signing in to an app the agent has, shows it with `show` (false when it takes a tap first), and
 * follows it from there. `added`: it's only here for this, and goes if it doesn't work out. Throws when
 * Hermes can't start one.
 */
export async function signIn(
  qc: QueryClient,
  profile: string,
  app: string,
  { name, added, show }: { name: string; added: boolean; show: (url: string) => boolean },
) {
  const key = keyOf(profile, app)
  patch(key, { phase: 'adding' })
  await returnHere(profile, app)
  const { status, authorization_url: url, flow_id: flowId, error } = await startSignIn(profile, app)
  lastSignIn.set(profile, { ...lastSignIn.get(profile), [app]: flowId })
  // Any server can say where its sign-in is: only a web page is opened from here.
  if (status === 'error' || !url || !/^https?:\/\//i.test(url)) throw new Error(error || 'error')
  patch(key, { phase: show(url) ? 'signing-in' : 'blocked', url, flowId, added })
  void watch(qc, profile, app, name, flowId)
}

/** Opens an app's sign-in (again), from a tap. */
export function openSignIn(profile: string, app: string) {
  const key = keyOf(profile, app)
  const now = useConnections.getState()[key]
  if (now?.url && showSignIn(now.url)) patch(key, { ...now, phase: 'signing-in' })
}

// ── On this Umbrel ──────────────────────────────────────────────────────────

// Apps people may run on the same Umbrel as Hermes. Inside an app's container
// umbrel.local doesn't resolve, and the app's port on the Umbrel sits behind
// its login, so Hermes reaches the app's own container by name instead. That
// also rules out signing in: n8n names umbrel.local as where to finish, so
// it's connected with the access token n8n hands out instead.
const ON_UMBREL: Record<string, { url: string; steps: string }> = {
  'n8n-official': {
    url: 'http://n8n_server_1:5678/mcp-server/http',
    steps:
      'In n8n, open Settings › Instance-level MCP and turn it on. Then choose Connect › API key and copy the access token. n8n shows it only once; the button beside it makes a new one.',
  },
}

/** What's left to do in the app itself once it's connected, for the few that need it. */
const NEXT: Record<string, string> = {
  'n8n-official': 'Next, pick which workflows it can use, in n8n’s Settings › Instance-level MCP.',
}
export const nextStep = (app: string): string | undefined => NEXT[app]

/** How to connect an app that's on this Umbrel, when it can be. */
export const onUmbrel = (app: string) => ON_UMBREL[app]

/** What a token test's failure means, in a sentence for the person. `place` is the Umbrel, as umbrelOf says it. */
export function tokenError(name: string, raw: string, place = 'this Umbrel') {
  if (/\b401\b|unauthori[sz]ed|forbidden|\b403\b/i.test(raw))
    return `${name} didn’t accept that token. Copy a new one from ${name} and try again.`
  if (/^not found$|\b404\b/i.test(raw.trim()))
    return `Turn on Instance-level MCP in ${name}’s settings, then try again.`
  if (/name or service|no address|resolve|connection attempts failed|refused|unreachable/i.test(raw))
    return `Couldn’t find ${name} on ${place}. Check it’s installed and running.`
  return `Couldn’t connect ${name}. Try again in a moment.`
}

/** "Bearer eyJ…", or the token on its own, with whatever came along when it was copied. */
export const cleanToken = (text: string) =>
  text
    .trim()
    .replace(/^bearer\s+/i, '')
    .replace(/\s+/g, '')

/**
 * Connects an app on this Umbrel with its token: adds it at its container's
 * address, checks it answers, and takes it away again if it doesn't.
 */
export async function connectOnUmbrel(
  qc: QueryClient,
  profile: string,
  app: CatalogApp,
  name: string,
  token: string,
  place = 'this Umbrel',
) {
  const key = keyOf(profile, app.name)
  const where = ON_UMBREL[app.name]
  patch(key, { phase: 'adding', token: true })
  let added = false
  try {
    await saveServer(profile, { name: app.name, url: where.url, auth: 'header', bearer_token: cleanToken(token) })
    added = true
    const probe = await probeServer(profile, app.name, { urgent: true })
    if (!probe.ok) throw new Error(probe.error ?? '')
    await reload(profile)
    await refresh(qc, profile)
    patch(key, { phase: 'done', token: true, added })
  } catch (e) {
    if (added) await removeServer(profile, app.name).catch(() => {})
    patch(key, { phase: 'failed', token: true, message: tokenError(name, (e as Error).message ?? '', place) })
    void refresh(qc, profile)
  }
}

/** Asks Hermes how the sign-in is going until it's done, fails, or is given up on. */
async function watch(qc: QueryClient, profile: string, app: string, name: string, flowId: string) {
  const key = keyOf(profile, app)
  const current = () => useConnections.getState()[key]
  const until = Date.now() + 6 * 60_000
  while (Date.now() < until) {
    await wait(1500)
    if (current()?.flowId !== flowId) return
    let flow: Flow
    try {
      flow = await api.get<Flow>(flowPath(profile, flowId))
    } catch (e) {
      if (e instanceof HermesError && e.status === 404) return fail('expired')
      continue
    }
    if (current()?.flowId !== flowId) return
    if (flow.status === 'approved') {
      await reload(profile)
      await refresh(qc, profile)
      return patch(key, { ...current(), phase: 'done', tools: flow.tools })
    }
    if (flow.status === 'error') return fail(flow.error ?? '')
  }
  void callOff(profile, flowId)
  return fail('expired')

  async function fail(raw: string) {
    const was = current()
    if (was?.added) await removeServer(profile, app).catch(() => {})
    patch(key, { phase: 'failed', message: friendlyError(name, raw, secureHere()) })
    void refresh(qc, profile)
  }
}

/** Stops a sign-in in progress, and takes away the app it was adding. */
export async function cancelConnect(qc: QueryClient, profile: string, app: string) {
  const key = keyOf(profile, app)
  const was = useConnections.getState()[key]
  patch(key, null)
  if (was?.flowId) await callOff(profile, was.flowId)
  if (was?.added) await removeServer(profile, app).catch(() => {})
  void refresh(qc, profile)
}

/** Leaves the page a sign-in is on: one that's open goes on without it, and one that never was is called off. */
export function leaveSignIn(qc: QueryClient, profile: string, app: string) {
  const phase = useConnections.getState()[keyOf(profile, app)]?.phase
  if (phase === 'blocked') void cancelConnect(qc, profile, app)
  else if (!isBusy(phase)) clearConnection(profile, app)
}

/** Forgets how a connection went, once the person has seen it. */
export const clearConnection = (profile: string, app: string) => patch(keyOf(profile, app), null)

/** The same for all of an agent's that are over. */
export function forgetFinished(profile: string) {
  for (const [key, { phase }] of Object.entries(useConnections.getState())) {
    const [owner, app] = key.split('\n')
    if (owner === profile && !isBusy(phase)) clearConnection(owner, app)
  }
}

// ── Managing ────────────────────────────────────────────────────────────────

export async function setAppEnabled(qc: QueryClient, profile: string, app: string, enabled: boolean) {
  qc.setQueryData<AppServer[]>(appsKey(profile), (list) => list?.map((s) => (s.name === app ? { ...s, enabled } : s)))
  try {
    await api.put(`/api/mcp/servers/${path(app)}/enabled?${q(profile)}`, { enabled, profile })
    await reload(profile)
  } finally {
    void refresh(qc, profile)
  }
}

/** Takes an app away from the agent. Hermes keeps its sign-in, so adding it back is quick. */
export async function removeApp(qc: QueryClient, profile: string, app: string) {
  qc.setQueryData<AppServer[]>(appsKey(profile), (list) => list?.filter((s) => s.name !== app))
  try {
    await removeServer(profile, app)
    await reload(profile)
  } finally {
    void refresh(qc, profile)
  }
}
