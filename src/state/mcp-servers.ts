// An agent's own MCP servers: ones added by their address, rather than from
// Hermes's catalog of apps (state/apps.ts) or by Umbrel (state/umbrel-mcp.ts).
// Hermes keeps them all in one list per agent; which are whose is told apart
// by name: a catalog app keeps its catalog name, Umbrel's start "umbrel".
//
// Adding one: Murmur saves it with Hermes, then has Hermes connect to it for
// real. Hermes saves any address without asking it anything, so a server that
// doesn't answer as one is taken away again, and what it said back decides
// what the person is told: it wants a key, it's a website, it isn't there.

import { useQueries, useQuery, type QueryClient } from '@tanstack/react-query'
import { api, HermesError } from '@/hermes/rest'
import { hermesOf } from '@/hermes/instance'
import {
  appsKey,
  cleanToken,
  probeServer,
  reload,
  removeServer,
  setAppEnabled,
  useAgentApps,
  useCatalog,
  type AppServer,
  type Probe,
} from './apps'
import { UMBREL_SERVER } from './umbrel-mcp'

export type Tool = { name: string; description?: string }

const q = (profile: string) => `profile=${encodeURIComponent(profile)}`

/** One of the agent's own servers, not an app from the catalog or Umbrel's. */
export const isOwnServer = (server: Pick<AppServer, 'name'>, catalog: ReadonlySet<string>) =>
  server.name !== UMBREL_SERVER && !server.name.startsWith(`${UMBREL_SERVER}-`) && !catalog.has(server.name)

/**
 * The catalog's names on the agent's Hermes, once known. A Hermes whose
 * catalog can't be read has none, so every server it has counts as one added
 * by address: each still shows up in exactly one place.
 */
export function useCatalogNames(agentId: string, enabled = true) {
  const catalog = useCatalog(hermesOf(agentId), enabled)
  if (catalog.isError) return new Set<string>()
  return catalog.data ? new Set(catalog.data.map((a) => a.name)) : undefined
}

/** The agent's own servers: undefined while loading. */
export function useOwnServers(agentId: string, enabled = true) {
  const servers = useAgentApps(agentId, enabled)
  const names = useCatalogNames(agentId, enabled)
  return {
    data: servers.data && names ? servers.data.filter((s) => isOwnServer(s, names)) : undefined,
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
  | { state: 'down' }

export const reachKey = (profile: string) => ['mcp-reach', profile] as const

function reachOf(probe: Probe): Reach {
  if (probe.ok) return { state: 'ok', tools: probe.tools ?? [] }
  return problemOf(probe.error ?? '', true) === 'wrong-key' ? { state: 'key' } : { state: 'down' }
}

/** How each switched-on server is doing; undefined while checking. Each check is a real connection. */
export function useReach(profile: string, servers: AppServer[] | undefined, enabled = true) {
  const on = (servers ?? []).filter((s) => s.enabled)
  const results = useQueries({
    queries: on.map((s) => ({
      queryKey: [...reachKey(profile), s.name, s.url] as const,
      enabled,
      queryFn: () => probeServer(profile, s.name).then(reachOf),
      staleTime: 5 * 60_000,
      retry: false,
    })),
  })
  return Object.fromEntries(on.map((s, i) => [s.name, results[i]?.data])) as Record<string, Reach | undefined>
}

/** One server's reach, for its own page. */
export function useServerReach(profile: string, server: AppServer | undefined, enabled = true) {
  return useQuery({
    queryKey: [...reachKey(profile), server?.name, server?.url] as const,
    enabled: enabled && !!server?.enabled,
    queryFn: () => probeServer(profile, server!.name).then(reachOf),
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

export type Added = { ok: true; name: string; tools: Tool[] } | { ok: false; problem: Problem | 'address' }

/**
 * Adds a server by its address (with a key, when it asked for one), checks it
 * answers as a server, and takes it away again if it doesn't. `name` keeps
 * the one it had, when it's being added again with a new key.
 */
export async function addServer(
  qc: QueryClient,
  profile: string,
  { address, key, name: given, taken }: { address: string; key?: string; name?: string; taken: ReadonlySet<string> },
): Promise<Added> {
  const url = normalizeAddress(address)
  if (!url) return { ok: false, problem: 'address' }
  const token = key ? cleanToken(key) : ''
  const name = given ?? nameFor(url, taken)
  let added = false
  try {
    await api.post(`/api/mcp/servers?${q(profile)}`, {
      name,
      url,
      profile,
      ...(token && { auth: 'header', bearer_token: token }),
    })
    added = true
    const probe = await probeServer(profile, name, { urgent: true })
    if (!probe.ok) {
      await removeServer(profile, name).catch(() => {})
      added = false
      return { ok: false, problem: problemOf(probe.error ?? '', !!token) }
    }
    await reload(profile)
    return { ok: true, name, tools: probe.tools ?? [] }
  } catch (e) {
    if (added) await removeServer(profile, name).catch(() => {})
    if (e instanceof HermesError && e.status === 409 && !given) return addServer(qc, profile, { address, key, taken: new Set([...taken, name]) })
    return { ok: false, problem: 'other' }
  } finally {
    await refresh(qc, profile)
  }
}

/**
 * Switches a server on or off for the agent. Hold its check until this is
 * done: one sent before Hermes has it back finds it still off, and would say
 * it can't be reached.
 */
export async function setServerEnabled(qc: QueryClient, profile: string, server: AppServer, enabled: boolean) {
  await setAppEnabled(qc, profile, server.name, enabled)
  await qc.resetQueries({ queryKey: [...reachKey(profile), server.name] })
}

/** Gives a server the agent has a new key: Hermes takes a key only when a server's added, so it's added again. */
export async function rekeyServer(qc: QueryClient, profile: string, server: AppServer, key: string): Promise<Added> {
  if (!server.url) return { ok: false, problem: 'other' }
  await removeServer(profile, server.name)
  const result = await addServer(qc, profile, { address: server.url, key, name: server.name, taken: new Set() })
  // A key that didn't work leaves it as it was, wanting one.
  if (!result.ok) await api.post(`/api/mcp/servers?${q(profile)}`, { name: server.name, url: server.url, profile }).catch(() => {})
  if (!result.ok) await refresh(qc, profile)
  return result
}

const refresh = (qc: QueryClient, profile: string) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: appsKey(profile) }),
    qc.invalidateQueries({ queryKey: reachKey(profile) }),
  ])
