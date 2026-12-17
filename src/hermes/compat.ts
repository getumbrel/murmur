// Older Hermes releases speak a smaller protocol (0.19 has no profiles.* or
// groups.* methods). Murmur keeps working on them: agent lists fall back to the
// REST API, and features that need newer methods simply stay hidden.

import { chatModel, isOpen, rpc, wireOf, type GatewayEvent } from './gateway'
import { api, on } from './rest'
import { rosterDetails, type RosterDetails } from './roster'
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
  details?: RosterDetails,
) {
  const named = (profiles: P[]) => profiles.map((p) => ({ ...p, name: agentIdOn(hermes, p.name) }))
  if (!restOnly.has(hermes)) {
    try {
      const listed = (await rpc<{ profiles: P[] }>('profiles.list', params, undefined, hermes)).profiles
      return named(await withLastMoves(await withModels(listed, hermes), hermes, details ?? rosterDetails(hermes)))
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

type ListedChat = { id?: string; resolved_id?: string; last_active?: number; message_count?: number; preview?: string; pinned?: boolean | number }

type Move = { at?: number; pinned?: boolean }
type CachedMove = { hermes: string | null; profile: string; id: string; said: string; read: Promise<Move> }
const moves = new Map<string, CachedMove>()

/** Filing can change without a new word or a new time. */
export function forgetMoves(hermes: string | null, payload?: GatewayEvent<'sessions.changed'>['payload']) {
  for (const [key, row] of moves) {
    if (row.hermes !== hermes) continue
    if (!payload?.full_refresh) {
      if (payload?.changes?.length) {
        if (!payload.changes.some(c => c.profile === row.profile && (c.full_refresh ||
          !c.session_ids?.length || c.session_ids.includes(row.id) || c.deleted_ids?.includes(row.id)))) continue
      } else if (payload?.profiles?.length && !payload.profiles.includes(row.profile)) continue
    }
    moves.delete(key)
  }
}

/** The hidden main chat's own row can be the only place Hermes says it's pinned.
 * Keep that answer with its time until Hermes says the chat changed. */
function lastMove(hermes: string | null, profile: string, chat: ListedChat, details: RosterDetails): Promise<Move> | undefined {
  const id = chat.resolved_id || chat.id
  if (!id) return
  const key = JSON.stringify([hermes, profile, id])
  const said = `${chat.message_count}|${chat.last_active}|${chat.preview}|${chat.pinned}`
  const kept = moves.get(key)
  if (kept?.said === said) return kept.read
  const read: Promise<Move> = details(profile, id, 'move').then(
    ({ row }) => ({
      at: typeof row.last_active === 'number' ? row.last_active : undefined,
      pinned: row.pinned == null ? undefined : !!row.pinned,
    }),
    () => {
      if (moves.get(key)?.read === read) moves.delete(key)
      return {}
    },
  )
  moves.set(key, { hermes, profile, id, said, read })
  return read
}

/** On newer releases the roster can give the start of a turn instead of the reply's time. */
async function withLastMoves<P extends ListedProfile>(profiles: P[], hermes: string | null, details: RosterDetails) {
  // Keep only the chats this roster can ask for again. A fixed queue evicts
  // the next chat we'll need on every pass through a long list.
  if (profiles.some(p => p.last_session || p.canonical_session)) {
    const listed = new Set<string>()
    for (const p of profiles) {
      for (const chat of [p.last_session, p.canonical_session] as ListedChat[]) {
        if (chat) listed.add(JSON.stringify([hermes, p.name, chat.resolved_id || chat.id]))
      }
    }
    for (const [key, row] of moves) if (row.hermes === hermes && !listed.has(key)) moves.delete(key)
  }
  const gateway = chatModel(hermes) === 'gateway'
  const later = (chat: ListedChat, move?: Move) =>
    gateway && move?.at !== undefined && move.at > (chat.last_active ?? 0) ? { ...chat, last_active: move.at } : chat
  return Promise.all(
    profiles.map(async (p) => {
      const last = p.last_session as ListedChat | null | undefined
      const main = p.canonical_session as ListedChat | null | undefined
      if (!last && !main) return p
      const [lastRow, mainRow] = await Promise.all([
        gateway && last ? lastMove(hermes, p.name, last, details) : undefined,
        main && (gateway || (main.pinned == null && main.message_count !== 0)) ? lastMove(hermes, p.name, main, details) : undefined,
      ])
      const pin = main?.pinned ?? mainRow?.pinned
      return {
        ...p,
        ...(last && { last_session: later(last, lastRow) }),
        ...(main && { canonical_session: { ...later(main, mainRow), ...(pin != null && { pinned: !!pin }) } }),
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
