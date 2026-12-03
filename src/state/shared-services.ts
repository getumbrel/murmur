// What's connected in Settings › Models is the server's, not its main agent's:
// every agent on a Hermes can think with every service there (DESIGN.md, One
// Murmur). Hermes keeps API keys (.env) and model servers (config.yaml's
// providers) per agent, though, and copies them into an agent only once, when
// it's made: the main agent's .env whole, and just the model server its first
// model is on. A key connected after that never reached the others (whose
// model list still offered its models, since Hermes counts the main agent's
// key for every agent but lets only the main agent use it), and neither did a
// second model server. So Murmur hands every change on to the others itself:
//
// - Connecting a key or a model server gives it to every agent on that Hermes,
//   and moving one, or changing its key, does the same to theirs.
// - Disconnecting takes it from the others before the main agent, so if one
//   can't let go it's still listed, to try again; each agent thinking with it
//   moves on, as the main agent does (models.ts `disconnect`).
// - Agents made before this, or since in another app, catch up with the main
//   agent's in the background. That only ever adds: what an agent has of its
//   own stays.
//
// Handing on a model server or catching up can take the main agent's key,
// which the app is never shown, so Murmur's server does those (server/
// services.ts). A key typed just now, and all taking away, are done here.
//
// Sign-ins (ChatGPT and the rest) need none of it: an agent without one of its
// own reads the main agent's (profiles.create's share_auth).

import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { listProfiles } from '@/hermes/compat'
import { agentIdOn, byHermes, isMain, profileOf, scoped } from '@/hermes/instance'
import { api, HermesError, hermesHeaders } from '@/hermes/rest'
import { rememberedSet, upkeep } from '@/lib/upkeep'

type Endpoint = { id: string; name: string; base_url: string; is_current?: boolean }
/** An agent as profiles.list has it: `name` is its id here. */
type Agent = { name: string; is_default: boolean; provider?: string | null }

const q = (agent: string) => `profile=${encodeURIComponent(agent)}`
const serversOf = async (agent: string) => (await api.get<{ endpoints: Endpoint[] }>(`/api/providers/custom-endpoints?${q(agent)}`)).endpoints

/** Every agent on a Hermes but its main one. */
const othersOn = async (hermes: string | null) => (await listProfiles<Agent>({}, hermes)).filter((a) => !a.is_default)

// Agents known to have every service their main agent had, remembered across reloads for a day.
const synced = rememberedSet(scoped('murmur:shared-services'))

/** Told which agents were just caught up, so the models shown for them are read again (useSharedServicesSync). */
let caughtUp: (ids: string[]) => void = () => {}

/** Missing from an agent: a 404, which is what's wanted when taking it away. */
const gone = (e: unknown) => {
  if (!(e instanceof HermesError && e.status === 404)) throw e
}

/** An agent's own copy of a model server: kept under the same id, or at the same address. */
const copyOf = (servers: Endpoint[], e: { id: string; base_url?: string }) =>
  servers.find((s) => s.id === e.id) ?? servers.find((s) => !!e.base_url && s.base_url === e.base_url)

/** Asks Murmur's server to hand the main agent's services on (server/services.ts). Returns the agents (ids) left behind. */
async function handOn(hermes: string | null, share: { server: string; before?: string; apiKey?: string } | { agents: string[] }) {
  const res = await fetch('/murmur/services/share', {
    method: 'POST',
    headers: hermesHeaders({ 'content-type': 'application/json' }, hermes),
    body: JSON.stringify(share),
  })
  if (!res.ok) throw new Error(`Murmur said ${res.status}`)
  const { behind } = (await res.json()) as { behind?: string[] }
  return (behind ?? []).map((profile) => agentIdOn(hermes, profile))
}

// ── Connecting ──────────────────────────────────────────────────────────────

/**
 * Gives every other agent on a Hermes a key the main agent was just given.
 * Never fails: the main agent has it either way, and an agent that didn't get
 * it is looked at again on the next catch-up (all of them, if Hermes couldn't
 * even list them).
 */
export async function shareKey(hermes: string | null, env: string, value: string) {
  let others: Agent[]
  try {
    others = await othersOn(hermes)
  } catch {
    return synced.clear()
  }
  for (const agent of others) await api.put(`/api/env?${q(agent.name)}`, { key: env, value }).catch(() => synced.delete(agent.name))
}

/**
 * Makes every other agent's copy of the main agent's model server `id` match
 * it, as it is now: added where it's missing, moved where it was at `before`.
 * `key` is a key typed with it ('' for none); left out, each copy keeps its
 * own. Never fails, like shareKey.
 */
export async function shareServer(hermes: string | null, id: string, { key, before }: { key?: string; before?: string } = {}) {
  try {
    for (const agent of await handOn(hermes, { server: id, before, apiKey: key })) synced.delete(agent)
  } catch {
    synced.clear()
  }
}

// ── Disconnecting ───────────────────────────────────────────────────────────

/** What Settings disconnects, as models.ts names it. */
export type Taken = { kind: 'oauth'; id: string } | { kind: 'key'; env: string } | { kind: 'endpoint'; id: string; baseUrl?: string }

/** Whether an agent thinks with a service, by its provider: Hermes spells a model server by its id, or as custom:<its name>. */
export const thinksWith = (provider: string | null | undefined, slug: string, name?: string) => {
  const p = String(provider ?? '').toLowerCase()
  return p === slug.toLowerCase() || (!!name && p === `custom:${name.toLowerCase()}`)
}

/**
 * Takes a service from every agent on a Hermes but its main one. Throws if one
 * can't let go (a sign-in is let go of where it can be: most agents read the
 * main agent's). Returns the agents that were thinking with it, each with its
 * own name for it, to move on once the main agent's is gone too.
 */
export async function takeFromOthers(hermes: string | null, taken: Taken, slug: string): Promise<{ id: string; slug: string }[]> {
  const others = await othersOn(hermes)
  const using: { id: string; slug: string }[] = []
  for (const agent of others) {
    if (taken.kind === 'oauth') {
      // Its own, if it has one. (Hermes says 409 when there's nothing of its own to end.)
      await api.delete(`/api/providers/oauth/${taken.id}?${q(agent.name)}`).catch(() => {})
      if (thinksWith(agent.provider, slug)) using.push({ id: agent.name, slug })
    }
    if (taken.kind === 'key') {
      await api.delete(`/api/env?${q(agent.name)}`, { key: taken.env }).catch(gone)
      if (thinksWith(agent.provider, slug)) using.push({ id: agent.name, slug })
    }
    if (taken.kind === 'endpoint') {
      const copy = copyOf(await serversOf(agent.name), { id: taken.id, base_url: taken.baseUrl })
      if (!copy) continue
      await api.delete(`/api/providers/custom-endpoints/${encodeURIComponent(copy.id)}?${q(agent.name)}`).catch(gone)
      if (copy.is_current || thinksWith(agent.provider, copy.id, copy.name)) using.push({ id: agent.name, slug: copy.id })
    }
  }
  return using
}

// ── Catching up ─────────────────────────────────────────────────────────────

/** Every agent on these Hermes catches up with its own main agent. */
async function catchUp(all: readonly string[]) {
  for (const [hermes, ids] of byHermes(all)) {
    const missing = ids.filter((id) => !isMain(id) && !synced.has(id))
    if (!missing.length) continue
    try {
      const behind = new Set(await handOn(hermes, { agents: missing.map(profileOf) }))
      // The rest are looked at again on a later load.
      for (const id of missing) if (!behind.has(id)) synced.add(id)
      // A new agent's model list was likely read before this was done.
      caughtUp(missing)
    } catch {
      // Hermes is away or busy: next time.
    }
  }
}

/** Gives a new agent every service on its Hermes. Call after creating an agent. */
export const shareServicesWith = (agentId: string) => catchUp([agentId])

/**
 * Brings agents made before this, or in another app, up to date with the
 * services their main agent has. Mount once. Quiet: idle-time, one request
 * per Hermes, and nothing once every agent is known to be in step.
 */
export function useSharedServicesSync(agentIds: readonly string[] | undefined) {
  const qc = useQueryClient()
  useEffect(() => {
    caughtUp = (ids) => ids.forEach((id) => void qc.invalidateQueries({ queryKey: ['model-options', id] }))
  }, [qc])
  const key = agentIds?.join('\n') ?? ''
  useEffect(() => {
    const ids = key ? key.split('\n') : []
    if (ids.some((id) => !isMain(id) && !synced.has(id))) void upkeep(() => catchUp(ids)).catch(() => {})
  }, [key])
}
