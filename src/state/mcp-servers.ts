// An agent's own MCP servers: ones added by their address, rather than from
// Murmur's catalog of apps (state/apps-catalog.ts) or by Umbrel (state/umbrel-mcp.ts).
// Hermes keeps them all in one list per agent; which are whose is told apart
// by name: a catalog app keeps its catalog name, Umbrel's start "umbrel".
//
// Adding one: Murmur saves it with Hermes, then has Hermes connect to it for
// real. Hermes saves any address without asking it anything, so a server that
// doesn't answer as one is taken away again, and what it said back decides
// what the person is told: it wants a key, it's a website, it isn't there.
// One that wants to know who's asking may have a sign-in, as the catalog's
// apps do (state/apps.ts): that's offered first, and a key when it has none.

import { useQueries, useQuery, type QueryClient } from '@tanstack/react-query'
import { HermesError } from '@/hermes/rest'
import { appName } from '@/features/apps/marks'
import {
  cleanToken,
  clearConnection,
  connectApp,
  healthOf,
  letGo,
  probeServer,
  reachKey,
  refresh,
  reload,
  removeServer,
  saveServer,
  secureHere,
  setAppEnabled,
  signIn,
  useAgentApps,
  wantsHttps,
  type AppServer,
  type Probe,
  type Tool,
} from './apps'
import { CATALOG_NAMES } from './apps-catalog'
import { UMBREL_SERVER } from './umbrel-mcp'

export type { Tool }

/** One of the agent's own servers, not an app from the catalog or Umbrel's. */
export const isOwnServer = (server: Pick<AppServer, 'name'>, catalog: ReadonlySet<string> = CATALOG_NAMES) =>
  server.name !== UMBREL_SERVER && !server.name.startsWith(`${UMBREL_SERVER}-`) && !catalog.has(server.name)

/** The agent's own servers: undefined while loading. */
export function useOwnServers(agentId: string, enabled = true) {
  const servers = useAgentApps(agentId, enabled)
  return {
    data: servers.data?.filter((s) => isOwnServer(s)),
    isError: servers.isError,
    refetch: servers.refetch,
  }
}

// ── How each one's doing ────────────────────────────────────────────────────

export type Reach =
  /** It answered, with what it offers. */
  | { state: 'ok'; tools: Tool[] }
  /** It answered, but wants a key (or a new one). */
  | { state: 'key' }
  /** It was signed in to, and wants that again. */
  | { state: 'signin' }
  | { state: 'down' }

export function reachOf(server: Pick<AppServer, 'auth'>, probe: Probe): Reach {
  if (probe.ok) return { state: 'ok', tools: probe.tools ?? [] }
  if (healthOf(server, probe) === 'signin') return { state: 'signin' }
  return problemOf(probe.error ?? '', true) === 'wrong-key' ? { state: 'key' } : { state: 'down' }
}

/** Signed in to since, or given a key, it's asked afresh. */
const reachKeyOf = (profile: string, server: AppServer | undefined) =>
  [...reachKey(profile), server?.name, server?.url, server?.auth] as const

/** How each switched-on server is doing; undefined while checking. Each check is a real connection. */
export function useReach(profile: string, servers: AppServer[] | undefined, enabled = true) {
  const on = (servers ?? []).filter((s) => s.enabled)
  const results = useQueries({
    queries: on.map((s) => ({
      queryKey: reachKeyOf(profile, s),
      enabled,
      queryFn: () => probeServer(profile, s.name).then((probe) => reachOf(s, probe)),
      staleTime: 5 * 60_000,
      retry: false,
    })),
  })
  return Object.fromEntries(on.map((s, i) => [s.name, results[i]?.data])) as Record<string, Reach | undefined>
}

/** One server's reach, for its own page. */
export function useServerReach(profile: string, server: AppServer | undefined, enabled = true) {
  return useQuery({
    queryKey: reachKeyOf(profile, server),
    enabled: enabled && !!server?.enabled,
    queryFn: () => probeServer(profile, server!.name).then((probe) => reachOf(server!, probe)),
    staleTime: 5 * 60_000,
    retry: false,
  })
}

// ── Addresses and names ─────────────────────────────────────────────────────

const LOCAL_HOST = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])$|\.(local|lan|home|internal|localdomain)$/i

/**
 * A server's address as typed, made whole: "homeassistant.local:8123/mcp_server/sse"
 * gets http (a name on this network rarely has a certificate), "mcp.example.com/mcp"
 * gets https. Null for anything that isn't a web address.
 */
export function normalizeAddress(raw: string): string | null {
  const text = raw.trim()
  if (!text || /\s/.test(text)) return null
  let full = text
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const host = text.replace(/[/?#].*$/, '').replace(/:\d+$/, '')
    full = `${LOCAL_HOST.test(host) || !host.includes('.') ? 'http' : 'https'}://${text}`
  }
  try {
    const url = new URL(full)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password)
      return null
    return url.href
  } catch {
    return null
  }
}

/** Where a server is, the way a person would say it: "homeassistant.local", "192.168.1.20". */
export function placeOf(url: string | null | undefined) {
  if (!url) return ''
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

// Servers people run at home, known by their address, so they're called what they are.
const KNOWN: [RegExp, string][] = [
  [/home-?assistant|:8123\b|\/mcp_server\b/i, 'home-assistant'],
  [/\bn8n\b/i, 'n8n'],
]
// Words in an address that say it's a server, not whose.
const GENERIC = new Set([
  'mcp', 'api', 'www', 'app', 'apps', 'server', 'servers', 'sse', 'http', 'https', 'stream', 'streamable',
  'message', 'messages', 'v1', 'v2', 'v3', 'mcp-server', 'mcp_server', 'remote', 'public', 'local', 'localhost',
])

/**
 * A name for a new server, from its address: "mcp.notion.com" → "notion",
 * "homeassistant.local:8123/…" → "home-assistant", an address that's only a
 * number → "server". Shown as appName shows any ("Home Assistant"), and never
 * one the agent has already, one the catalog uses for an app, or Umbrel's.
 */
export function nameFor(address: string, taken: ReadonlySet<string>) {
  const url = new URL(address)
  const host = url.hostname.toLowerCase()
  const known = KNOWN.find(([pattern]) => pattern.test(`${url.host}${url.pathname}`))?.[1]
  const words = LOCAL_HOST.test(host) && !/\.(local|lan|home|internal|localdomain)$/.test(host)
    ? url.pathname.split('/')
    : host.split('.').slice(0, host.includes('.') ? -1 : undefined)
  const word = words.map((w) => w.toLowerCase()).find((w) => w && !GENERIC.has(w) && !/^\d+$/.test(w))
  const slug = (known ?? word ?? 'server').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'server'
  // "umbrel" is Murmur's own connection to an Umbrel (state/umbrel-mcp.ts): one added by hand is yours.
  const base = slug.startsWith(UMBREL_SERVER) ? `my-${slug}` : slug
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
}

/** "Turns on/opens a device or entity." → "Turns on/opens a device or entity"; no description → "Hass turn on". */
export function toolLine(tool: Tool) {
  const first = tool.description?.trim().split(/(?<=[.!?])\s+|\n/)[0]?.replace(/[.!]$/, '')
  if (first) return first
  const words = tool.name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim()
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

// ── Adding one ──────────────────────────────────────────────────────────────

export type Problem =
  /** It wants a key, and none was given. */
  | 'key'
  /** It has a sign-in, which can't come back here: Murmur isn't open on a secure address. */
  | 'insecure'
  /** It turned the key down. */
  | 'wrong-key'
  /** A web page answered: the app's own address, not its server's. */
  | 'website'
  /** Something's there, but no server at that address. */
  | 'not-there'
  /** Nothing answered. */
  | 'unreachable'
  | 'other'

/** What Hermes's attempt to connect means. `keyed`: a key went with it. */
export function problemOf(raw: string, keyed: boolean): Problem {
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|authenticat/i.test(raw)) return keyed ? 'wrong-key' : 'key'
  if (/text\/html|not an mcp response/i.test(raw)) return 'website'
  if (/^not found$|\b404\b|\b405\b|method not allowed|\b406\b|not acceptable/i.test(raw.trim())) return 'not-there'
  if (/connection attempts failed|name or service|nodename|no address|resolve|refused|unreachable|timed? ?out|timeout|getaddrinfo|ssl|certificate|connect/i.test(raw))
    return 'unreachable'
  return 'other'
}

export type Added =
  | { ok: true; name: string; tools: Tool[] }
  /** It's added, and waits to be signed in to: how that goes is in useConnection, and it's taken away again if it doesn't work out. */
  | { ok: false; problem: 'sign-in'; name: string }
  | { ok: false; problem: Problem | 'address' }

type NewServer = { address: string; key?: string; name?: string; taken: ReadonlySet<string> }

/**
 * Adds a server by its address (with a key, when it asked for one), checks it
 * answers as a server, and takes it away again if it doesn't. `name` keeps
 * the one it had, when it's being added again.
 */
export async function addServer(qc: QueryClient, profile: string, server: NewServer): Promise<Added> {
  const added = await tryServer(qc, profile, server)
  await refresh(qc, profile)
  return added
}

async function tryServer(qc: QueryClient, profile: string, { address, key, name: given, taken }: NewServer): Promise<Added> {
  const url = normalizeAddress(address)
  if (!url) return { ok: false, problem: 'address' }
  const token = key ? cleanToken(key) : ''
  const name = given ?? nameFor(url, taken)
  let added = false
  try {
    await saveServer(profile, { name, url, ...(token && { auth: 'header', bearer_token: token }) })
    added = true
    const probe = await probeServer(profile, name, { urgent: true })
    if (probe.ok) {
      await reload(profile)
      return { ok: true, name, tools: probe.tools ?? [] }
    }
    let problem: Problem | 'sign-in' = problemOf(probe.error ?? '', !!token)
    // It asks who this is (401, not a plain no): it may have a sign-in for that.
    if (problem === 'key' && /\b401\b/.test(probe.error ?? '')) problem = await offerSignIn(qc, profile, name)
    if (problem === 'sign-in') return { ok: false, problem, name }
    await removeServer(profile, name).catch(() => {})
    return { ok: false, problem }
  } catch (e) {
    if (added) await removeServer(profile, name).catch(() => {})
    if (e instanceof HermesError && e.status === 409 && !given) return tryServer(qc, profile, { address, key, taken: new Set([...taken, name]) })
    return { ok: false, problem: 'other' }
  }
}

/**
 * Has Hermes start signing in to a server just added, to be opened with a tap.
 * Hermes asks the server whether it can, so one that only takes a key says so.
 */
async function offerSignIn(qc: QueryClient, profile: string, name: string): Promise<'sign-in' | 'insecure' | 'key'> {
  try {
    // (It may have been here before, with a sign-in left open.)
    await letGo(profile, name)
    await signIn(qc, profile, name, { name: appName(name), added: true, show: () => false })
    return 'sign-in'
  } catch (e) {
    clearConnection(profile, name)
    return wantsHttps((e as Error).message) && !secureHere() ? 'insecure' : 'key'
  }
}

/** Signs in to a server the agent has: for the first time, or again. `tab` was opened for it in the tap. */
export const signInToServer = (qc: QueryClient, profile: string, server: AppServer, tab?: Window | null) =>
  connectApp(
    qc,
    profile,
    { name: server.name, description: '', auth_type: 'oauth', required_env: [], url: server.url ?? null },
    { name: appName(server.name), tab, added: true },
  )

/**
 * Switches a server on or off for the agent. Hold its check until this is
 * done: one sent before Hermes has it back finds it still off, and would say
 * it can't be reached.
 */
export async function setServerEnabled(qc: QueryClient, profile: string, server: AppServer, enabled: boolean) {
  await setAppEnabled(qc, profile, server.name, enabled)
  await qc.resetQueries({ queryKey: [...reachKey(profile), server.name] })
}

/**
 * Gives a server the agent has a new key: Hermes takes a key only when a server's added, so it's added again.
 * The list isn't read in between, or its page would find it gone.
 */
export async function rekeyServer(qc: QueryClient, profile: string, server: AppServer, key: string): Promise<Added> {
  if (!server.url) return { ok: false, problem: 'other' }
  await removeServer(profile, server.name)
  const result = await tryServer(qc, profile, { address: server.url, key, name: server.name, taken: new Set() })
  // A key that didn't work leaves it as it was, wanting one.
  if (!result.ok) await saveServer(profile, { name: server.name, url: server.url }).catch(() => {})
  await refresh(qc, profile)
  // Until it's known how it's doing with this one.
  await qc.refetchQueries({ queryKey: [...reachKey(profile), server.name], type: 'active' }, { cancelRefetch: false })
  return result
}
