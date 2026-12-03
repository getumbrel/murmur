// What Settings › Models connects is for every agent on a Hermes (DESIGN.md,
// One Murmur), but Hermes keeps model servers and API keys per agent and
// copies them into one only when it's made: the main agent's keys whole, and
// just the model server its first model is on. So once the main agent has a
// model server, or a new address for one, the app asks here to hand it on to
// the others, and to catch up agents made before this, or in another app.
//
//   POST /murmur/services/share {server: <id>, before?, apiKey?} → {behind: [<agent>…]}
//     The main agent's model server, as it is now, to every other agent:
//     added where it's missing, moved where it was (at `before`). `apiKey` is
//     one just typed for it ('' for none); left out, each copy keeps the key
//     it has, or gets the main agent's if it has none for this address.
//   POST /murmur/services/share {agents: [<agent>…]} → {behind: [<agent>…]}
//     The main agent's provider keys and model servers that these agents
//     don't have. Only ever adds: what an agent has of its own stays.
//
// `behind` are the agents that didn't get all of it, to ask about again later.
//
// It's done here because it can take the main agent's key, which a browser
// is never shown (proxy.ts, mayReadKey). Only what the main agent has is read
// (a provider key it has set, or the key of one of its model servers), each
// at most once a request since Hermes allows few reads a minute, and only
// ever written to another agent on the same Hermes: never sent back, kept or
// logged.

import type http from 'node:http'
import { hermesFor } from './connection.ts'
import type { Hermes } from './hermes.ts'
import { readJson, sendJson } from './http.ts'

export type Send = Hermes['send']

type EnvRow = { is_set?: boolean; category?: string }
type Agent = { name: string; is_default?: boolean; model?: string | null }
type Endpoint = {
  id: string
  name: string
  base_url: string
  model: string
  models?: string[]
  has_api_key?: boolean
  /** "${HERMES_PROVIDER_…_API_KEY}" when the key is in .env: where it's kept. */
  api_key_preview?: string | null
  is_current?: boolean
}

export type Share = { server: string; before?: string; apiKey?: string } | { agents: string[] }

const PROFILE = /^[A-Za-z0-9_-]{1,64}$/

class Refused extends Error {
  status: number
  constructor(status: number) {
    super(`Hermes said ${status}`)
    this.status = status
  }
}

/** The models a server offers, as Hermes wants them back. */
const modelsOf = (e: Endpoint) => (e.models?.length ? e.models : [e.model])

/** Where a model server's key is kept in .env, from how Hermes shows it. */
const keyEnvOf = (e: Endpoint) => /^\$\{(\w+)\}$/.exec(e.api_key_preview ?? '')?.[1]

/** An agent's own copy of a model server: kept under the same id, or at the same address (or where it was `before`). */
const copyOf = (servers: Endpoint[], e: Endpoint, before?: string) =>
  servers.find((s) => s.id === e.id) ?? servers.find((s) => s.base_url === e.base_url || (!!before && s.base_url === before))

const sameOrigin = (a: string, b: string) => {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return a === b
  }
}

/** One Hermes, as far as handing on its main agent's services goes. */
function on(send: Send) {
  const q = (agent: string) => `profile=${encodeURIComponent(agent)}`
  async function ask<T>(method: string, path: string, body?: unknown) {
    const res = await send<T>(method, path, body)
    if (res.status < 200 || res.status > 299 || res.body === null) throw new Refused(res.status)
    return res.body
  }
  const values = new Map<string, Promise<string | null>>()
  return {
    agents: async () => (await ask<{ profiles?: Agent[] }>('GET', '/api/profiles')).profiles ?? [],
    env: (agent: string) => ask<Record<string, EnvRow>>('GET', `/api/env?${q(agent)}`),
    servers: async (agent: string) => (await ask<{ endpoints?: Endpoint[] }>('GET', `/api/providers/custom-endpoints?${q(agent)}`)).endpoints ?? [],
    setKey: (agent: string, key: string, value: string) => ask('PUT', `/api/env?${q(agent)}`, { key, value }),
    saveServer: (agent: string, server: Record<string, unknown>) => ask('POST', `/api/providers/custom-endpoints?${q(agent)}`, server),
    /** The main agent's value for a key (null: it has none), read once however many agents need it. */
    value(main: string, key: string) {
      if (!values.has(key)) {
        const read = send<{ value?: string }>('POST', `/api/env/reveal?${q(main)}`, { key, profile: main }).then((res) => {
          if (res.status === 404) return null
          if (res.status !== 200) throw new Refused(res.status)
          return res.body?.value || null
        })
        // A refusal (most likely too many reads) is for this request only.
        values.set(key, read)
      }
      return values.get(key)!
    },
  }
}

type On = ReturnType<typeof on>

async function mainAndOthers(hermes: On) {
  const agents = await hermes.agents()
  const main = agents.find((a) => a.is_default)
  if (!main) throw new Refused(404)
  return { main: main.name, others: agents.filter((a) => !a.is_default && PROFILE.test(a.name)) }
}

/** The main agent's model server `id`, as it is now, to every other agent. */
export async function shareServer(send: Send, { server, before, apiKey }: { server: string; before?: string; apiKey?: string }) {
  const hermes = on(send)
  const { main, others } = await mainAndOthers(hermes)
  const saved = (await hermes.servers(main)).find((e) => e.id === server)
  if (!saved) throw new Refused(404)
  const env = keyEnvOf(saved)

  /** The key to send with an agent's copy: left out keeps the one it has. */
  async function keyFor(copy: Endpoint | undefined) {
    if (apiKey !== undefined) return apiKey
    // Hermes won't send a key to an address it wasn't saved for: each copy has one for here, or none.
    const here = !!copy?.has_api_key && sameOrigin(copy.base_url, saved!.base_url)
    if (!saved!.has_api_key) return copy?.has_api_key && !here ? '' : undefined
    if (here) return undefined
    const value = env ? await hermes.value(main, env) : null
    // Never a copy without the key it needs: that agent is behind instead.
    if (!value) throw new Error('no key')
    return value
  }

  const behind: string[] = []
  for (const agent of others) {
    try {
      const copy = copyOf(await hermes.servers(agent.name), saved, before)
      const key = await keyFor(copy)
      // An agent thinking with it keeps its model, wherever it is now (Hermes keeps a copy of the address).
      const current = !!copy?.is_current
      const models = modelsOf(saved)
      const model = current && agent.model && models.includes(agent.model) ? agent.model : saved.model
      await hermes.saveServer(agent.name, {
        // Under its own id, which is how Hermes keys it, by the name Settings shows.
        id: copy?.id ?? saved.id,
        name: saved.name,
        base_url: saved.base_url,
        model,
        models,
        make_default: current,
        ...(key !== undefined && { api_key: key }),
      })
    } catch {
      behind.push(agent.name)
    }
  }
  return behind
}

/** Whatever of the main agent's provider keys and model servers these agents don't have. */
export async function catchUp(send: Send, agents: string[]) {
  const hermes = on(send)
  const { main, others } = await mainAndOthers(hermes)
  const [env, servers] = await Promise.all([hermes.env(main), hermes.servers(main)])
  const keys = Object.entries(env)
    .filter(([, row]) => row.is_set && row.category === 'provider')
    .map(([key]) => key)
  const known = new Set(others.map((a) => a.name))

  const behind: string[] = []
  for (const agent of agents) {
    if (!known.has(agent)) continue
    let missed = false
    try {
      const [own, theirs] = await Promise.all([hermes.env(agent), hermes.servers(agent)])
      for (const key of keys) {
        if (own[key]?.is_set) continue
        try {
          const value = await hermes.value(main, key)
          if (value) await hermes.setKey(agent, key, value)
        } catch {
          missed = true
        }
      }
      for (const e of servers) {
        if (copyOf(theirs, e)) continue
        try {
          const keyEnv = e.has_api_key ? keyEnvOf(e) : undefined
          const key = keyEnv ? await hermes.value(main, keyEnv) : null
          // Never a copy without the key it needs: left for next time.
          if (e.has_api_key && !key) throw new Error('no key')
          await hermes.saveServer(agent, {
            id: e.id,
            name: e.name,
            base_url: e.base_url,
            model: e.model,
            models: modelsOf(e),
            make_default: false,
            ...(key && { api_key: key }),
          })
        } catch {
          missed = true
        }
      }
    } catch {
      missed = true
    }
    if (missed) behind.push(agent)
  }
  return behind
}

/** What a request asks for, or null when it isn't one of the two. */
export function shareOf(body: unknown): Share | null {
  const b = body as { server?: unknown; before?: unknown; apiKey?: unknown; agents?: unknown } | null
  const text = (v: unknown, max: number) => typeof v === 'string' && v.length <= max
  if (text(b?.server, 256) && b!.server) {
    if (b!.before !== undefined && !text(b!.before, 2048)) return null
    if (b!.apiKey !== undefined && !text(b!.apiKey, 4096)) return null
    return { server: b!.server as string, before: b!.before as string | undefined, apiKey: b!.apiKey as string | undefined }
  }
  if (Array.isArray(b?.agents) && b.agents.length <= 256 && b.agents.every((a) => typeof a === 'string' && PROFILE.test(a))) {
    return { agents: b.agents as string[] }
  }
  return null
}

const reply = (res: http.ServerResponse, status: number, body: unknown) => (sendJson(res, status, body), true)

export async function handleServices(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  if (url.pathname !== '/murmur/services/share') return false
  if (req.method !== 'POST') return reply(res, 405, { error: 'method_not_allowed' })
  const share = shareOf(await readJson(req, 8192).catch(() => null))
  if (!share) return reply(res, 400, { error: 'bad_request' })
  const hermes = hermesFor(req, url)
  if (!hermes) return reply(res, 409, { error: 'hermes_gone' })
  try {
    return reply(res, 200, { behind: 'server' in share ? await shareServer(hermes.send, share) : await catchUp(hermes.send, share.agents) })
  } catch (e) {
    const gone = e instanceof Refused && e.status === 404
    return reply(res, gone ? 404 : 502, { error: gone ? 'not_found' : 'hermes_unavailable' })
  }
}
