// Older Hermes releases speak a smaller protocol (0.19 has no profiles.* or
// groups.* methods). Murmur keeps working on them: agent lists fall back to the
// REST API, and features that need newer methods simply stay hidden.

import { chatModel, isOpen, rpc, wireOf } from './gateway'
import { api, on, within } from './rest'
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
      const listed = (await rpc<{ profiles: P[] }>('profiles.list', params, undefined, hermes)).profiles
      return named(await withLastMoves(await withModels(listed, hermes), hermes))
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

type ListedChat = { id?: string; resolved_id?: string; last_active?: number; message_count?: number; preview?: string }

/** Each listed chat's last move as its own row says it (by Hermes and chat), and what the list said of the chat then. */
const moves = new Map<string, { said: string; at: Promise<number | undefined> }>()
const MOVES_KEPT = 200
const MOVES_MS = 3_000

/** When this chat last moved, by its own row: asked once each time the list says something new of it. */
function lastMove(hermes: string | null, profile: string, chat: ListedChat): Promise<number | undefined> {
  const id = chat.resolved_id || chat.id
  if (!id) return Promise.resolve(undefined)
  const key = `${hermes}\n${id}`
  const said = `${chat.message_count}|${chat.last_active}|${chat.preview}`
  const kept = moves.get(key)
  if (kept?.said === said) return kept.at
  const at: Promise<number | undefined> = api
    .get<ListedChat>(
      `/api/sessions/${encodeURIComponent(id)}?profile=${encodeURIComponent(profile)}`,
      within(MOVES_MS, hermes),
    )
    .then(
      (row) => (typeof row.last_active === 'number' ? row.last_active : undefined),
      () => {
        // Asked again next time.
        if (moves.get(key)?.at === at) moves.delete(key)
        return undefined
      },
    )
  moves.delete(key)
  moves.set(key, { said, at })
  if (moves.size > MOVES_KEPT) moves.delete(moves.keys().next().value!)
  return at
}

/**
 * A gateway Hermes (1.0 on) lists an agent's newest chat as last moving when its turn began: the time
 * it keeps for that is touched only now and then while a turn runs, not when the reply lands. The
 * chat's own row counts its messages too, so a reply that came in after you looked still reads as new.
 */
async function withLastMoves<P extends ListedProfile>(profiles: P[], hermes: string | null) {
  if (chatModel(hermes) !== 'gateway') return profiles
  const later = (chat: ListedChat, at: number | undefined) =>
    at !== undefined && at > (chat.last_active ?? 0) ? { ...chat, last_active: at } : chat
  return Promise.all(
    profiles.map(async (p) => {
      const last = p.last_session as ListedChat | null | undefined
      const main = p.canonical_session as ListedChat | null | undefined
      if (!last && !main) return p
      const [lastAt, mainAt] = await Promise.all([
        last ? lastMove(hermes, p.name, last) : undefined,
        main ? lastMove(hermes, p.name, main) : undefined,
      ])
      return {
        ...p,
        ...(last && { last_session: later(last, lastAt) }),
        ...(main && { canonical_session: later(main, mainAt) }),
      }
    }),
  )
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
