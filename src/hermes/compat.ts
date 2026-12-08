// Older Hermes releases speak a smaller protocol (0.19 has no profiles.* or
// groups.* methods). Murmur keeps working on them: agent lists fall back to the
// REST API, and features that need newer methods simply stay hidden.

import { chatModel, isOpen, rpc, wireOf } from './gateway'
import { api, on } from './rest'
import { agentIdOn, firstHermes, hermesIds, hermesOf } from './instance'

/** JSON-RPC "method not found": this Hermes predates the feature. */
export function isMissingMethod(error: unknown) {
  return (error as { code?: number } | null)?.code === -32601
}

/** Don't hammer Hermes for features it doesn't have; retry anything else once. */
export const retryUnlessMissing = (failures: number, error: unknown) => !isMissingMethod(error) && failures < 1

type ListedProfile = { name: string; is_default: boolean; [key: string]: unknown }

/** The Hermes that only have REST (older than profiles.list). */
const restOnly = new Set<string | null>()

/**
 * Every agent (profile) of one Hermes (the first, unless said). Each one's
 * `name` is the agent's id: Hermes's own name for it on the first Hermes,
 * with the Hermes's id in front on any other (instance.ts), so passing it
 * back as a `profile` reaches the right Hermes. Newer Hermes answers
 * profiles.list with presentation metadata and each agent's latest chats;
 * older ones only have REST, which has neither, so agents there use their
 * default look.
 */
export async function listProfiles<P extends ListedProfile = ListedProfile>(
  params: { include_sessions?: boolean } = {},
  hermes: string | null = firstHermes(),
) {
  const named = (profiles: P[]) => profiles.map((p) => ({ ...p, name: agentIdOn(hermes, p.name) }))
  if (!restOnly.has(hermes)) {
    try {
      return named(await withModels((await rpc<{ profiles: P[] }>('profiles.list', params, undefined, hermes)).profiles, hermes))
    } catch (error) {
      if (!isMissingMethod(error)) throw error
      restOnly.add(hermes)
    }
  }
  return named((await api.get<{ profiles: P[] }>('/api/profiles', on(hermes))).profiles)
}

/**
 * Sets the thinking level an agent's new chats start at, which Hermes keeps in the agent's settings.
 * A gateway Hermes (1.0 on) takes it only said in one of the agent's chats, so there Murmur puts it
 * in the settings itself, where Hermes would.
 */
export async function setThinkingDefault(agentId: string, effort: string) {
  if (!(await wireOf(hermesOf(agentId)))) {
    await rpc('config.set', { profile: agentId, key: 'reasoning', value: effort, scope: 'global' })
    return
  }
  await api.put(`/api/config?profile=${encodeURIComponent(agentId)}`, { config: { agent: { reasoning_effort: effort } } })
}

/**
 * A gateway Hermes (1.0 on) lists its other agents without what they think with: on its socket, one
 * agent doesn't read another's settings. Its dashboard's list still says, so that fills them in.
 */
async function withModels<P extends ListedProfile>(profiles: P[], hermes: string | null) {
  if (chatModel(hermes) !== 'gateway' || profiles.every((p) => p.is_default || p.model)) return profiles
  const listed = await api.get<{ profiles: ListedProfile[] }>('/api/profiles', on(hermes)).then(
    (res) => new Map(res.profiles.map((p) => [p.name, p])),
    () => new Map<string, ListedProfile>(),
  )
  return profiles.map((p) => {
    const known = listed.get(p.name)
    return p.model || !known?.model ? p : { ...p, model: known.model, provider: known.provider }
  })
}

/** Every agent of every Hermes, by id. With several, one that's away or doesn't answer is left out, not waited for. */
export async function listEveryProfile<P extends ListedProfile = ListedProfile>(params: { include_sessions?: boolean } = {}) {
  const all = hermesIds().length ? [...hermesIds()] : [null]
  const ids = all.length > 1 ? all.filter(isOpen) : all
  const lists = await Promise.all(ids.map((hermes) => listProfiles<P>(params, hermes).catch(() => [] as P[])))
  return lists.flat()
}

/** Every agent's id on one Hermes (the first, unless said). */
export const listProfileNames = async (hermes: string | null = firstHermes()) =>
  (await listProfiles({}, hermes)).map((p) => p.name)
