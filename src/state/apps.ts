// Apps an agent can use: Murmur's catalog of MCP servers (Notion, Linear,
// Todoist…; apps-catalog.ts), each hosted by the app's maker and mostly
// signed into with OAuth. MCP servers are per agent (each profile keeps its
// own list and its own sign-ins), so everything here is for one agent.
//
// Connecting one: Murmur adds it at its address, as any MCP server is added
// (every Hermes takes that the same way; 1.0 has no catalog to install from),
// then asks Hermes to start the sign-in. Hermes would send the app back to its
// own address, which the browser can't reach, so Murmur first sets the
// server's oauth.redirect_uri to its own relay for it (server/oauth-return.ts).
// The sign-in opens in a new tab, and this tab asks Hermes how it's going
// until the app's keys are saved.

import { create } from 'zustand'
import { useQueries, useQuery, type QueryClient } from '@tanstack/react-query'
import { api, HermesError, on } from '@/hermes/rest'
import { openChats, rpc, wireOf } from '@/hermes/gateway'
import { byHermes, firstHermes, hermesOf, isMain, profileOf } from '@/hermes/instance'
import { isDesktop } from '@/lib/desktop'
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
}

const q = (profile: string) => `profile=${encodeURIComponent(profile)}`
const path = (name: string) => encodeURIComponent(name)

// ── The catalog ─────────────────────────────────────────────────────────────

// Can't start a sign-in through Hermes (checked against 0.22): they only take
// apps they've approved (Algolia, Dropbox, Strava), want a developer app of
// your own (Asana, Hugging Face), or turn down Hermes's request (Indeed, Semgrep).
// Asana connects through Nous instead (state/hosted-apps.ts).
const UNAVAILABLE = new Set(['algolia', 'asana', 'dropbox', 'hugging_face', 'indeed', 'semgrep', 'strava'])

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

/**
 * Whether Murmur offers an app: one it can sign in to and add without
 * installing anything. Every app in Murmur's catalog is; an app that isn't
 * can still come through Nous (state/hosted-apps.ts), as Asana does.
 */
export const isOffered = (app: Pick<CatalogApp, 'name' | 'needs_install'>) =>
  !UNAVAILABLE.has(app.name) && !app.needs_install

/** What's worth offering, split into everyday apps (in order) and developer tools. */
export function arrange(apps: CatalogApp[], nameOf: (name: string) => string) {
  const shown = apps.filter(isOffered)
  const rank = (a: CatalogApp) => EVERYDAY.indexOf(a.name)
  return {
    everyday: shown.filter((a) => rank(a) >= 0).sort((a, b) => rank(a) - rank(b)),
    developer: shown.filter((a) => rank(a) < 0).sort((a, b) => nameOf(a.name).localeCompare(nameOf(b.name))),
  }
}

export const appsKey = (profile: string) => ['apps', profile] as const

/** The apps (MCP servers) an agent has. Ones a plugin brings along aren't the person's to change. */
export function useAgentApps(profile: string, enabled = true) {
  return useQuery({
    queryKey: appsKey(profile),
    enabled,
    queryFn: async () => {
      const { servers } = await api.get<{ servers: AppServer[] }>(`/api/mcp/servers?${q(profile)}`)
      return servers.filter((s) => s.source !== 'plugin')
    },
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

export type Probe = { ok: boolean; error?: string; tools?: { name: string; description?: string }[] }

// Hermes's test connects to the app for real, and stumbles when several run at once: one at a time.
// One the person is waiting on (a server they just added) goes to the front.
type Job = { run: () => Promise<unknown>; resolve: (value: unknown) => void; reject: (error: unknown) => void }
const waiting: Job[] = []
let running = false
function inLine<T>(run: () => Promise<T>, urgent = false): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const job = { run, resolve, reject } as Job
    if (urgent) waiting.unshift(job)
    else waiting.push(job)
    void next()
  })
}
async function next() {
  if (running) return
  const job = waiting.shift()
  if (!job) return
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

/** Connects to one of an agent's servers for real, lists what it offers, and lets go. */
export const probeServer = (profile: string, name: string, { urgent = false } = {}) =>
  inLine(() => api.post<Probe>(`/api/mcp/servers/${path(name)}/test?${q(profile)}`), urgent)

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

export type Phase =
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
}

type Store = Record<string, Connection>
export const useConnections = create<Store>(() => ({}))
const keyOf = (profile: string, app: string) => `${profile}\n${app}`
const patch = (key: string, next: Connection | null) =>
  useConnections.setState((all) => {
    const copy = { ...all }
    if (next) copy[key] = next
    else delete copy[key]
    return copy
  }, true)

export const useConnection = (profile: string, app: string | undefined) =>
  useConnections((all) => (app ? all[keyOf(profile, app)] : undefined))

/**
 * Where the app sends the browser back: Murmur's relay to Hermes. To a Hermes
 * other than the first, the address says which (the first's stays as it
 * always was, since apps signed into before know it by that).
 */
export const returnUrl = (origin: string, app: string, hermes: string | null = firstHermes()) =>
  `${origin}/hermes/api/mcp/oauth/callback/${path(app)}${hermes && hermes !== firstHermes() ? `?hermes=${encodeURIComponent(hermes)}` : ''}`

/** What went wrong, in a sentence for the person. `secure`: Murmur is on https or this computer. */
export function friendlyError(name: string, raw: string, secure: boolean) {
  if (/pre-approved|manually-registered|registration \(403\)/i.test(raw))
    return `${name} doesn’t let Hermes sign in to it yet.`
  if (/https|redirect.?uri/i.test(raw))
    return secure
      ? `${name} didn’t accept Murmur’s address.`
      : `${name} only signs in on a secure address. Open Murmur over https to connect it.`
  if (/expired|timed? ?out|not found/i.test(raw)) return 'The sign-in took too long. Try again.'
  return `Couldn’t connect ${name}. Try again in a moment.`
}

const secureHere = () => location.protocol === 'https:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)

/**
 * A tab opened in the tap itself, since browsers block ones opened later. It
 * says "Opening Notion…" until the sign-in is ready. The desktop app opens
 * sign-ins in the person's browser instead, so there's none.
 */
export function openSignInTab(name: string): Window | null {
  if (isDesktop) return null
  const tab = window.open('', '_blank')
  if (!tab) return null
  try {
    tab.opener = null
    const doc = tab.document
    doc.title = name
    doc.documentElement.style.colorScheme = 'light dark'
    doc.body.style.cssText =
      'margin:0;height:100vh;display:grid;place-items:center;font:15px -apple-system,system-ui,sans-serif;color:GrayText;background:Canvas'
    doc.body.textContent = `Opening ${name}…`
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

async function startSignIn(profile: string, app: string): Promise<Flow> {
  // A sign-in just cancelled holds its place for a moment.
  for (let i = 0; ; i++) {
    try {
      return await api.post<Flow>(`/api/mcp/servers/${path(app)}/auth?${q(profile)}`)
    } catch (e) {
      if (!(e instanceof HermesError && e.status === 409 && /in progress/i.test(e.message)) || i >= 4) throw e
      await wait(1200)
    }
  }
}

export async function removeServer(profile: string, app: string) {
  try {
    await api.delete(`/api/mcp/servers/${path(app)}?${q(profile)}`)
  } catch (e) {
    if (!(e instanceof HermesError && e.status === 404)) throw e
  }
}

/** Running chats (on the agent's Hermes) pick up the change now rather than on their next start. */
export const reload = (profile: string) => reloadAgents([profile])

/**
 * The same for these agents. A gateway Hermes (1.0 on) runs each agent apart: an agent no reload
 * names doesn't know the app at all, in a new chat either, so each is named.
 *
 * A Hermes that keeps its chats the old way reloads its main agent: before 1.0 with every other
 * agent and every open chat, from 1.0 alone, an agent of its own reached only through one of its
 * chats a reload names. So each other agent's is named too, all at once: before 1.0, those are
 * taken in with the first.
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

/** A sign-in under way is Hermes's, not an agent's: its address says no agent, so each call says the agent's Hermes. */
const flowPath = (flowId: string) => `/api/mcp/oauth/flows/${encodeURIComponent(flowId)}`

/** An app's address, with the details the person gave in place of their ${NAME}s. */
export const addressOf = (app: Pick<CatalogApp, 'url' | 'required_env'>, env: Record<string, string> = {}) =>
  app.required_env.reduce((url, e) => url.replaceAll(`\${${e.name}}`, env[e.name]?.trim() ?? ''), app.url ?? '')

/**
 * Adds an app from the catalog to an agent, set up as Hermes's own catalog
 * set it up (0.23): at its address, signed into or not, switched on, with the
 * tools its entry leaves out or keeps. False when the agent had it already,
 * which is left as it was.
 */
export async function addApp(profile: string, app: CatalogApp, env?: Record<string, string>) {
  const auth = app.auth_type === 'oauth' ? 'oauth' : 'none'
  try {
    await api.post(`/api/mcp/servers?${q(profile)}`, { name: app.name, url: addressOf(app, env), auth, profile })
  } catch (e) {
    if (e instanceof HermesError && e.status === 409 && /already exists/i.test(e.message)) return false
    throw e
  }
  // The rest isn't said when adding by address: Hermes merges it into the server just saved.
  const server = { enabled: true, ...(app.tools && { tools: app.tools }) }
  try {
    await api.put(`/api/config?${q(profile)}`, { config: { mcp_servers: { [app.name]: server } }, profile })
  } catch (e) {
    await removeServer(profile, app.name).catch(() => {})
    throw e
  }
  return true
}

const refresh = (qc: QueryClient, profile: string) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: appsKey(profile) }),
    qc.invalidateQueries({ queryKey: ['apps-health', profile] }),
  ])

/**
 * Connects an app to an agent: adds it (with `env`, for the few that ask for
 * something) and, for one that's signed into, starts the sign-in in `tab`.
 * Progress is in useConnection. If it doesn't work out, an app added here is
 * taken away again, so nothing half-connected stays behind.
 */
export async function connectApp(
  qc: QueryClient,
  profile: string,
  app: CatalogApp,
  { name, tab, env, added: had }: { name: string; tab?: Window | null; env?: Record<string, string>; added: boolean },
) {
  const key = keyOf(profile, app.name)
  // A sign-in left open (its tab closed, say) would hold Hermes's place for this app: let it go.
  const stale = useConnections.getState()[key]?.flowId
  patch(key, { phase: 'adding' })
  if (stale) await api.delete(flowPath(stale), undefined, on(hermesOf(profile))).catch(() => {})
  let added = false
  try {
    if (!had) added = await addApp(profile, app, env)
    if (app.auth_type !== 'oauth') {
      tab?.close()
      await reload(profile)
      await refresh(qc, profile)
      return patch(key, { phase: 'done', added })
    }
    const config = { mcp_servers: { [app.name]: { oauth: { redirect_uri: returnUrl(location.origin, app.name, hermesOf(profile)) } } } }
    await api.put(`/api/config?${q(profile)}`, { config, profile })
    const flow = await startSignIn(profile, app.name)
    if (flow.status === 'error' || !flow.authorization_url) throw new Error(flow.error || 'error')
    const shown = showSignIn(flow.authorization_url, tab)
    patch(key, { phase: shown ? 'signing-in' : 'blocked', url: flow.authorization_url, flowId: flow.flow_id, added })
    void watch(qc, profile, app.name, name, flow.flow_id)
  } catch (e) {
    tab?.close()
    if (added) await removeServer(profile, app.name).catch(() => {})
    patch(key, { phase: 'failed', message: friendlyError(name, (e as Error).message ?? '', secureHere()) })
    void refresh(qc, profile)
  }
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
    await api.post(`/api/mcp/servers?${q(profile)}`, {
      name: app.name,
      url: where.url,
      auth: 'header',
      bearer_token: cleanToken(token),
      profile,
    })
    added = true
    const probe = await api.post<{ ok: boolean; error?: string }>(
      `/api/mcp/servers/${path(app.name)}/test?${q(profile)}`,
    )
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
      flow = await api.get<Flow>(flowPath(flowId), on(hermesOf(profile)))
    } catch (e) {
      if (e instanceof HermesError && e.status === 404) return fail('expired')
      continue
    }
    if (current()?.flowId !== flowId) return
    if (flow.status === 'approved') {
      await reload(profile)
      await refresh(qc, profile)
      return patch(key, { ...current(), phase: 'done' })
    }
    if (flow.status === 'error') return fail(flow.error ?? '')
  }
  void api.delete(flowPath(flowId), undefined, on(hermesOf(profile))).catch(() => {})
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
  if (was?.flowId) await api.delete(flowPath(was.flowId), undefined, on(hermesOf(profile))).catch(() => {})
  if (was?.added) await removeServer(profile, app).catch(() => {})
  void refresh(qc, profile)
}

/** Forgets how a connection went, once the person has seen it. */
export const clearConnection = (profile: string, app: string) => patch(keyOf(profile, app), null)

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
