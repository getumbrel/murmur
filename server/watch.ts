// What Murmur's server notices by itself, so notifications reach a phone
// whose tabs are closed: an agent finishing a reply or needing the person, a
// routine run finding something, a group's round ending. One watcher per
// Hermes, kept by notifications.ts while any device wants to be told.
//
// Chats: Hermes's live sessions (session.active_list), looked at every
//   couple of seconds while one is busy and whenever Hermes says chats
//   changed. Busy then idle is a finished reply, and so is a reply that came
//   and went between looks; waiting is a question, read from what Hermes is
//   still waiting on (session.events.since).
// Routines: each agent's newest runs (shared/routines.ts decides which landed).
//   One set up in a chat here reports there: the chat is noted when it's
//   made, and what each run finds is kept with it and told as that chat's
//   news. The notes are the agent's to keep (shared/routines.ts).
// Groups: each room's log; a round that was running and isn't has ended, and
//   while one runs, the OKs it waits on.
//
// What had already happened at the first look isn't news; what's still going
// then (a reply, a question waiting, a run, a round) is told as it would be.

import { createHash } from 'node:crypto'
import { sameApproval, terminalTurn, type Turn } from './terminal.ts'
import { changedProfiles, covered, type ActiveList, type WireEvent } from '../shared/chat-wire.ts'
import { liveAsk, oldestAsk, type LiveAsk, type LiveAgent } from '../shared/live.ts'
import { hexHue, hueFor } from '../shared/hues.ts'
import { agentName, titleCase, type NamedProfile } from '../shared/agents.ts'
import { guestName, isGuest, joinNames, lastLine, liveFromLog, TERMINAL, type RoomEvent } from '../shared/groups.ts'
import { askNote, askText, chatTag, groupAskNote, groupNote, groupTag, replyNote, runNote, type Note, type StoredMessage } from '../shared/notes.ts'
import { isOffer, readRoutineApproval } from '../shared/routine-approval.ts'
import {
  couldntRun,
  deliversElsewhere,
  failingOf,
  failureIn,
  findingIn,
  findingsOf,
  isRunBrief,
  look,
  madeIn,
  madeRoutine,
  noted,
  reportsTo,
  ROUTINE_NOTES,
  routineIdOf,
  routineNotes,
  runTitle,
  withFindings,
  withNote,
  type Finding,
  type Memory,
  type Reporting,
  type RoutineNote,
  type RunRow,
} from '../shared/routines.ts'
import { isQuiet } from '../shared/silence.ts'
import type { Hermes } from './hermes.ts'
import { openSocket, RpcError, type HermesEvent } from './socket.ts'

/**
 * Something to tell the person. An ask stays open (by `key`) until it's
 * answered (`going` when the agent went on working). A turn that ended with
 * nothing to tell is only for a Live Activity (notifications.ts).
 */
export type Moment =
  | { kind: 'note'; note: Note }
  | { kind: 'ask'; key: string; note: Note; ask?: LiveAsk }
  | { kind: 'answered'; tag: string; key: string; decision: string; going?: boolean }
  | { kind: 'ended'; tag: string }

// A saved reply can reach its readers even when the live selection
// needs another look. In that case only the end remains outstanding.
export type Delivery = 'sent' | 'stale' | 'retry' | 'retryEnd'
export type Tell = (moment: Moment, turn?: string) => Delivery | Promise<Delivery>

export type WatchDeps = {
  hermes?: string
  byProfile?: () => boolean
  call: <T>(method: string, params?: Record<string, unknown>) => Promise<T>
  /** A signed-in REST read; null when it didn't answer. */
  get: <T>(path: string) => Promise<T | null>
  // A local observer can simply collect the moments it accepts.
  tell: Tell | ((moment: Moment, turn?: string) => void)
  /** Only a successful look can settle a remembered destination. */
  observed?: (current: ReadonlyMap<string, LiveRow | undefined>, announced?: ReadonlySet<string>) => void
  changedChat?: (id: string) => void
  now?: () => number
  /** Waits between looks at a chat that just finished, while Hermes saves it. */
  pause?: (ms: number) => Promise<void>
}

type LiveRow = { profile?: string; source?: string | null; id: string; session_key: string; status: string; title?: string; turn_started_at?: number; message_count?: number }
type OpenRequest = { id: string; method: string; params?: Record<string, unknown> }
type Owner = { profile: string; source: string; title?: string }
type SessionRow = {
  id: string
  title?: string | null
  source?: string | null
  started_at?: number
  ended_at?: number | null
  end_reason?: string | null
  cron_job_id?: string | null
}
type MessageRow = StoredMessage & { id?: number; timestamp?: number; tool_name?: string | null }
type JobRow = Reporting & { id: string; name?: string; prompt?: string; deliver?: unknown; last_status?: unknown; last_error?: unknown; last_failure?: unknown; failure_streak?: unknown; last_run_at?: unknown; origin?: unknown }
type WireMember = {
  member_id: string
  profile: string
  handle: string
  display_name?: string
  /** Where Hermes runs the member's turns: a "peer" is on another Hermes. */
  target?: { kind?: string }
}
type WireRoom = { room_id: string; name?: string; members: WireMember[]; latest_seq?: number }
type PendingAction = { kind: string; task_id?: string; request_id?: string; member_id?: string; approval?: { request_id?: string } }

const BUSY = new Set(['working', 'waiting', 'starting'])
/** A group's behind-the-scenes chats, told as the group's. */
const GROUP_CHAT = 'bot_room'
/** A routine's runs, told as runs until the person replies in one. */
const RUN = 'cron'
/** How far a reply's time may trail the last look (clocks, and Hermes saving it). */
const SLACK_MS = 3000
/** Gateway replay has its own bounded tail. */
const LATEST = Number.MAX_SAFE_INTEGER
const q = encodeURIComponent

/** How often a note is written again on top of someone else's write (Murmur in a browser, Hermes Desktop). */
const TRIES = 3

/** Hermes hides a reply nobody asked for until it knows whether there's anything in it: this one it doesn't yet. */
const heldBack = (reply: MessageRow) =>
  !!(reply.display_metadata as { pending_silence_turn?: unknown } | null | undefined)?.pending_silence_turn

// Compare every runtime before asking what the newest one is doing.
// A tie or a missing start among competing turns is not a choice.
export function currentTurns(rows: LiveRow[]) {
  const candidates = new Map<string, LiveRow[]>()
  for (const row of rows) {
    if (row.title?.startsWith('Group: ')) continue
    const list = candidates.get(row.session_key) ?? []
    list.push(row)
    candidates.set(row.session_key, list)
  }
  const current = new Map<string, LiveRow | undefined>()
  for (const [key, list] of candidates) {
    list.sort((a, b) => (b.turn_started_at ?? 0) - (a.turn_started_at ?? 0))
    const uncertain = list.length > 1 && (list.some((r) => !Number.isFinite(r.turn_started_at)) ||
      list[0].turn_started_at === list[1].turn_started_at)
    current.set(key, uncertain ? undefined : list[0])
  }
  return current
}

export function createWatcher({ hermes = 'env', byProfile = () => false, call, get, tell, observed, changedChat, now = Date.now, pause = (ms) => new Promise((done) => setTimeout(done, ms)) }: WatchDeps) {
  // A short turn can be over by the next poll. Give a failed read
  // one more try here. Never repeat a write or an answer.
  function read<T>(method: 'profiles.list' | 'session.list' | 'session.events.since' | 'session.active_list', params?: Record<string, unknown>, started?: number) {
    return call<T>(method, params).catch((error) => {
      if (error instanceof RpcError) throw error
      if (started && !looked) missedStart ||= started
      return call<T>(method, params)
    })
  }

  // ── Agents ────────────────────────────────────────────────────────────────

  let profiles: { list: NamedProfile[]; at: number } | null = null

  async function agents(within = 60_000): Promise<NamedProfile[]> {
    if (profiles && now() - profiles.at < within) return profiles.list
    const { profiles: list } = await read<{ profiles: NamedProfile[] }>('profiles.list')
    if (!Array.isArray(list)) throw Error('Incomplete profiles')
    profiles = { list, at: now() }
    return list
  }

  /** An agent as Hermes lists it. One that isn't there may only just have been made: it's looked for again. */
  async function listed(id: string) {
    const named = (list: NamedProfile[]) => list.find((p) => p.name === id)
    return named(await agents()) ?? named(await agents(5_000).catch(() => []))
  }

  /** An agent's name; a group member Hermes no longer lists keeps the name it was given. */
  async function nameOf(profile: string, given?: string) {
    const found = await listed(profile)
    return found ? agentName(found) : given?.trim() || (profile === 'default' ? 'Hermes' : titleCase(profile))
  }

  /** An agent as a phone shows it: the name and the colour the person gave it. */
  async function agentOf(id: string): Promise<LiveAgent | undefined> {
    const profile = await listed(id)
    if (!profile) return
    const hue = (profile.ui_meta?.murmur as { hue?: unknown })?.hue
    const color = (profile.ui_meta?.['hermes-bots'] as { color?: unknown })?.color
    return {
      id, name: agentName(profile), seed: id,
      hue: typeof hue === 'number' ? hue : hexHue(color) ?? (profile.is_default ? 278 : hueFor(id)),
    }
  }

  const from = async <N extends Note | null>(id: string, note: N) => note && { ...note, agent: await agentOf(id) }

  // ── Notes on routines ─────────────────────────────────────────────────────
  // Kept by the agent, where the app keeps them too (src/state/routines.ts).

  type Kept = NamedProfile & { ui_meta_revisions?: Record<string, number> | null }

  /**
   * What's noted on an agent's routines right now, and the record's revision.
   * Nothing from a Hermes that didn't answer: a routine's runs are still told,
   * as their own.
   */
  async function notesOf(agent: string) {
    const list = await call<{ profiles: Kept[] }>('profiles.list').catch(() => null)
    const kept = list?.profiles.find((p) => p.name === agent)
    return { notes: routineNotes(kept?.ui_meta?.[ROUTINE_NOTES]), revision: kept?.ui_meta_revisions?.[ROUTINE_NOTES] ?? 0 }
  }

  /** An agent's routines as Hermes keeps them, with what's noted on each; null when Hermes didn't answer. */
  async function jobsOf(agent: string): Promise<JobRow[] | null> {
    const jobs = await get<JobRow[]>(`/api/cron/jobs?profile=${q(agent)}`)
    if (!Array.isArray(jobs)) return null
    const { notes } = await notesOf(agent)
    return jobs.map((job) => noted(job, notes))
  }

  /** Change what's noted on one routine, on top of whatever the agent holds by then. A Hermes that won't take it is left be. */
  async function note(agent: string, routineId: string, change: (note: RoutineNote) => RoutineNote) {
    for (let tries = 1; tries <= TRIES; tries++) {
      const { notes, revision } = await notesOf(agent)
      const res = await call<{ applied?: { ui_meta?: boolean } }>('profiles.configure', {
        name: agent,
        ui_meta: { [ROUTINE_NOTES]: withNote(notes, routineId, change) },
        ui_meta_expected_revisions: { [ROUTINE_NOTES]: revision },
      }).catch(() => null)
      if (res?.applied?.ui_meta !== false) return
    }
  }

  // A dashboard that runs the chats itself doesn't say whose one is. A gateway
  // names the agent, but we still need the source to tell routines and groups apart.
  let owners = new Map<string, Owner>()
  let refreshing: Promise<void> | undefined
  let ownersAt = 0

  async function ownerOf(key: string, fresh = false, row?: LiveRow): Promise<Owner | undefined> {
    const profile = row?.profile ?? [...live.values()].find(chat => chat.key === key)?.profile
    if (profile) {
      const known = owners.get(key)
      if (row?.source) {
        const owner = { profile, source: row.source, title: row.title }
        owners.set(key, owner)
        return owner
      }
      if (!fresh && known?.profile === profile) return known
      const list = await read<{ sessions: SessionRow[]; partial?: boolean }>('session.list', { profile, limit: 40, include_hidden: true })
      if (!Array.isArray(list.sessions) || list.partial) throw Error('Incomplete sessions')
      let found = list.sessions.find(s => s.id === key)
      if (!found) {
        const detail = await get<SessionRow>(`/api/sessions/${q(key)}?profile=${q(profile)}`).catch(() => null)
        if (detail?.id === key) found = detail
      }
      if (!found) return
      const owner = { profile, source: found.source ?? '', title: found.title ?? undefined }
      owners.set(key, owner)
      return owner
    }
    if (refreshing || fresh || (!owners.has(key) && now() - ownersAt > 5000)) {
      refreshing ??= refreshOwners().finally(() => { refreshing = undefined })
      await refreshing
    }
    if (owners.has(key)) return owners.get(key)
    // An older conversation can still be open outside the recent list.
    for (const p of await agents()) {
      const row = await get<SessionRow>(`/api/sessions/${q(key)}?profile=${q(p.name)}`).catch(() => null)
      if (row?.id === key) {
        const owner = { profile: p.name, source: row.source ?? '', title: row.title ?? undefined }
        owners.set(key, owner)
        return owner
      }
    }
  }

  async function refreshOwners() {
    const next = new Map<string, Owner>()
    for (const p of await agents()) {
      const res = await read<{ sessions: SessionRow[]; partial?: boolean }>('session.list', { profile: p.name, limit: 40, include_hidden: true })
      if (!Array.isArray(res.sessions) || res.partial) throw Error('Incomplete sessions')
      for (const s of res.sessions) next.set(s.id, { profile: p.name, source: s.source ?? '', title: s.title ?? undefined })
    }
    owners = next
    ownersAt = now()
  }

  // ── Chats ─────────────────────────────────────────────────────────────────

  type Live = { profile?: string; key: string; turn?: string; since?: number; title?: string; count: number; busy: boolean; ask?: string; decision?: string; detail?: string; offer?: string; told?: string; owed?: { note: Note; turn?: string; identity?: string }; baseline?: string | number; absent?: number; pending?: number }

  /** Live chats by their live id, as last seen: how many messages each held, whether it was busy, the ask it waits on, Hermes's offer under its reply, the reply last told. */
  const live = new Map<string, Live>()
  let looked = 0
  // A runtime missing from the first complete list after an outage
  // may return within the clock margin with its original answer.
  let missedStart = 0
  /** Chats Hermes said changed since the last look. */
  const changed = new Set<string>()
  let unnamed = false
  let named = new Set<string>()
  let whole = true
  let allDue = 0
  let busyDue = Infinity
  // Each agent's last good look is the cutoff for a reply between polls.
  const checked = new Map<string, number>()
  const missed = new Map<string, 'retry' | 'wait'>()

  // Give a missing agent one quick retry. After that even a chat last
  // seen working can wait for a change or the next look at everyone.
  function frequent() {
    const names = new Set<string | undefined>()
    for (const [name, when] of missed) if (when === 'retry') names.add(name)
    for (const chat of live.values()) {
      if (chat.profile && missed.has(chat.profile)) continue
      if (chat.busy || chat.pending !== undefined) names.add(chat.profile)
    }
    return names
  }

  /** What Hermes says as it goes: which chats changed, for a look at them even where nothing else shows it. */
  function heard(event: { type: string; payload?: unknown }) {
    if (event.type !== 'sessions.changed') return
    const names = changedProfiles(event.payload)
    if (!names) whole = true
    else for (const name of names) named.add(name)
    const changes = (event.payload as { changes?: { session_ids?: unknown }[] } | undefined)?.changes
    const ids = Array.isArray(changes) ? changes.flatMap((c) => Array.isArray(c?.session_ids) ? c.session_ids : []) : []
    if (!ids.length) unnamed = true
    for (const id of ids) if (typeof id === 'string') changed.add(id)
  }

  async function chats() {
    const unnamedChange = unnamed
    unnamed = false
    const announced = new Set<string>()
    const touched = new Set(changed)
    changed.clear()
    const started = now()
    const requested = named
    named = new Set()
    const poll = !requested.size || started >= busyDue
    if (poll) {
      for (const name of frequent()) {
        if (name) requested.add(name)
        else whole = true
      }
    }
    const scope = byProfile() && !whole && started < allDue && requested.size ? requested : undefined
    whole = false
    let list: ActiveList<LiveRow>
    try {
      list = await read('session.active_list', scope ? { profiles: [...scope] } : undefined, started)
      if (!Array.isArray(list.sessions)) throw Error('Incomplete active list')
    } catch (error) {
      if (!scope) whole = true
      else for (const name of scope) named.add(name)
      if (!looked) missedStart ||= started
      unnamed ||= unnamedChange
      for (const id of touched) changed.add(id)
      if (!scope) allDue = now() + 10_000
      if (poll) busyDue = frequent().size ? now() + 2000 : Infinity
      throw error
    }
    const current = currentTurns(scope ? list.sessions.filter(row => row.profile && scope.has(row.profile)) : list.sessions)
    for (const id of touched) changedChat?.(live.get(id)?.key ?? id)
    // A partial list can tell us what a chat is doing, but not that it's gone.
    for (const chat of live.values()) {
      if (!current.has(chat.key) && !covered(list, scope, chat.profile)) current.set(chat.key, undefined)
    }
    const previous = new Map(checked)
    const retrying = new Set(missed.keys())
    const before = looked
    if (scope) {
      for (const name of scope) {
        checked.set(name, started)
        missed.delete(name)
      }
    } else if (!list.partial || list.missing?.length) {
      checked.clear()
      missed.clear()
      looked = started
    }
    if (list.partial && !before) missedStart ||= started
    for (const name of list.missing ?? (list.partial && scope ? scope : [])) {
      checked.set(name, previous.get(name) ?? before)
      missed.set(name, retrying.has(name) ? 'wait' : 'retry')
    }
    for (const [id, chat] of live) {
      const row = current.get(chat.key)
      if (!row || row.id === id) continue
      live.delete(id)
      // Keep the question until we can compare the replacement's open
      // requests. The displaced runtime doesn't get to end this turn.
      if (!live.has(row.id)) live.set(row.id, { ...chat, since: undefined })
    }
    // A scheduler may still have been settling the answer. Keep the
    // saved words even when the next question has since replaced them.
    for (const chat of live.values()) if (chat.owed) await deliverReply(chat)
    const present = new Set<string>()
    for (const row of current.values()) {
      if (!row) continue
      present.add(row.id)
      const since = row.profile ? previous.get(row.profile) ?? before : before
      const retry = row.profile && retrying.has(row.profile)
      const count = row.message_count ?? 0
      const was = live.get(row.id)
      if (was?.owed) continue
      const chat: Live = was ?? { key: row.session_key, count, busy: false }
      live.set(row.id, chat)
      const grew = count > chat.count
      if (grew) chat.baseline = undefined
      const returned = chat.absent
      chat.absent = undefined
      // Compacting a long chat saves it afresh, under a new id.
      chat.key = row.session_key
      chat.profile = row.profile
      if (row.profile && row.source) owners.set(chat.key, { profile: row.profile, source: row.source, title: row.title })
      if (BUSY.has(row.status)) {
        if (!chat.busy || !chat.since || row.turn_started_at) chat.since = row.turn_started_at ? Math.round(row.turn_started_at * 1000) : now()
        chat.turn = JSON.stringify([row.id, chat.since])
        chat.title = row.title
        chat.busy = true
        if (typeof chat.baseline === 'number') chat.baseline = undefined
        chat.pending = undefined
        chat.count = count
        if (row.status === 'waiting') {
          const result = await asking(row, chat).catch(() => 'retry' as const)
          if (result === 'retry') current.set(chat.key, undefined)
          if (result === 'sent') announced.add(chat.key)
        } else await answered(chat, true)
      } else if (!was && !since && count) {
        // Only this first look can tell us what was already here. A
        // failed history read mustn't make the next poll another first.
        chat.baseline = missedStart || started
        await finished(chat, row.id).catch(() => {})
      } else if (chat.busy || chat.pending !== undefined || (since && (grew || ((!was || returned || unnamedChange || retry) && count) ||
        touched.has(row.id) || touched.has(row.session_key)))) {
        if (!was && missedStart && started - missedStart <= SLACK_MS) chat.baseline = missedStart
        if (!chat.busy) chat.pending ??= since
        await finish(chat)
        if (!chat.busy && chat.pending === undefined) chat.count = count
      }
    }
    // Hermes can let go of a turn before saving its last words.
    for (const [id, chat] of live) {
      if (chat.owed || present.has(id) || current.has(chat.key)) continue
      if (chat.busy || chat.pending !== undefined) await finish(chat)
      // A runtime can disappear for a poll while its replacement opens.
      if (!chat.busy && chat.pending === undefined) {
        chat.absent ??= started
        if (started - chat.absent >= SLACK_MS) live.delete(id)
      }
    }
    if (!scope) allDue = now() + 10_000
    if (!frequent().size) busyDue = Infinity
    else if (!scope || poll || busyDue === Infinity) busyDue = now() + 2000
    observed?.(current, announced)
  }

  // A press or a notification must check the current turn for itself.
  async function readTurns(key: string, profile?: string) {
    const owner = profile ?? [...live.values()].find(chat => chat.key === key)?.profile
    const params = owner && byProfile() ? { profile: owner } : undefined
    const { sessions, partial } = await read<ActiveList<LiveRow>>('session.active_list', params)
    if (!Array.isArray(sessions)) throw Error('Incomplete active list')
    const current = currentTurns(sessions)
    if (partial && !current.has(key)) throw Error('Incomplete active list')
    return current
  }

  /** Whether a chat is busy, so it's looked at often. */
  const busy = () => [...live.values()].some((chat) => chat.busy || chat.pending !== undefined)
  // A failed delivery can leave a deadline in the past. Changes still schedule their own look.
  const nextLook = () => Math.max(300, Math.min(allDue, busyDue) - now())
  const reconnect = () => { whole = true }

  /** A question settled; `going` when the chat's working again, so the person answered it. */
  async function answered(chat: Live, going = false) {
    if (!chat.ask) return
    const result = await tell({ kind: 'answered', tag: chatTag(chat.key), key: chat.ask, decision: chat.decision ?? chat.ask, ...(going && { going }) })
    if (result === 'retry') return result
    // A newer look can still see the question open. Drop the belief
    // that it closed, keeping its key for the next comparison.
    chat.detail = undefined
    if (result === 'stale') return result
    chat.ask = undefined
    chat.decision = undefined
  }

  async function firstRequest(row: LiveRow, chat: string) {
    const { id, turn_started_at } = row
    const pending = () => read<{ open_requests?: OpenRequest[]; gatewayEvents?: WireEvent[]; events?: WireEvent[] }>(
      'session.events.since', { session_id: id, last_seen: id === chat || turn_started_at !== undefined ? LATEST : 0 },
    )
    const res = await pending()
    if (!Array.isArray(res.open_requests)) throw Error('Incomplete requests')
    const requests = res.open_requests
    const source = { hermes, chat }
    let terminal = false
    let version: string | undefined
    try {
      if (requests.some((r) => r.method === 'approval')) {
        const status = () => get<{ version?: string }>('/api/status')
        version = (await status() ?? await status())?.version
      }
      if (id === chat && requests.length === 1 && requests[0].params?.gateway && res.gatewayEvents?.length) {
        const owner = await ownerOf(chat)
        if (owner && owner.source !== GROUP_CHAT) {
          const turn = await get<Turn>(`/api/sessions/${q(chat)}/messages?profile=${q(owner.profile)}&order=latest&limit=100`)
          terminal = terminalTurn(source, owner.profile, turn, res.gatewayEvents, requests[0].id, requests[0].params)
        }
      }
    } catch {
      // Keep the ordinary note even if the step or version couldn't be read.
    }
    // Two questions can share both the runtime and the turn. Read the
    // list last, using the same evidence to compare the whole decision.
    const choose = (res: Awaited<ReturnType<typeof pending>>) => {
      if (!Array.isArray(res.open_requests)) throw Error('Incomplete requests')
      const cards = res.open_requests.map((r) => ({ ...r, detail: liveAsk(r.id, r.method, r.params ?? {}, { ...source, version, terminal }) }))
      const selected = oldestAsk(cards, (r) => r.detail) ?? cards.find((r) => askText(r.method, r.params ?? {}))
      if (!selected) return
      const ask = selected.detail
      const card = ask?.key
      // A runtime can host successive turns. The dashboard records a
      // fresh turn id at each start. Gateway requests carry the turn's admission.
      const start = res.events?.findLast((e) => e.type === 'message.start' || e.type === 'message.complete')
      const turnId = start?.session_id === id && start.type === 'message.start'
        ? (start.payload as Record<string, unknown>)?.turn_id : undefined
      const admission = res.gatewayEvents?.findLast((e) => e.type === selected.method + '.request' &&
        (e.payload as Record<string, unknown>)?.prompt_id === selected.id)?.admission_id
      const turn = Number.isFinite(turn_started_at) ? ['time', turn_started_at]
        : typeof admission === 'string' && admission ? ['admission', admission]
        : typeof turnId === 'string' && turnId ? ['start', turnId] : undefined
      // The page matches its local card separately. Only the turn-bound key
      // travels with controls. Missing history still permits a plain question.
      const detail = !ask ? undefined : turn
        ? { ...ask, key: createHash('sha256').update(JSON.stringify([card, id, turn])).digest('base64url') }
        : { key: ask.key, words: ask.words }
      return { ...selected, card, detail, offer: selected.method === 'approval' && isOffer(readRoutineApproval({ ...selected.params })) }
    }
    const selected = choose(res)
    if (!selected) return
    return { ...selected, async stillOpen() {
      const list = await pending()
      if (terminal && list.open_requests?.length !== 1) return false
      const latest = choose(list)
      return !!latest && latest.id === selected.id && latest.method === selected.method &&
        latest.card === selected.card && latest.detail?.key === selected.detail?.key
    } }
  }

  /** The phone needs the same identity as the page, even for a wait kept after the turn ended. */
  async function identity(key: string) {
    const owner = await ownerOf(key)
    if (!owner || owner.source === GROUP_CHAT) return
    const agent = await agentOf(owner.profile)
    if (!agent) return
    const turn = [...live.values()].find((s) => s.key === key)
    return { agent, title: turn?.title || owner.title || '', since: turn?.since }
  }

  /** Read without announcing anything. A press and the page both need
   * the present selection, even before the next poll. */
  async function selection(key: string) {
    const current = await readTurns(key)
    const row = current.get(key)
    const owner = await ownerOf(key, true, row)
    if (owner?.source === GROUP_CHAT) return
    if (!row && current.has(key)) return
    if (!row || row.status === 'idle') return { state: 'gone' as const }
    if (!owner || !BUSY.has(row.status)) return
    if (row.status !== 'waiting') return { state: 'working' as const }
    const request = await firstRequest(row, key)
    // The pending list and status read can take longer than the question.
    const latest = (await readTurns(key, row.profile)).get(key)
    if (latest?.status !== 'waiting' || latest.id !== row.id || latest.turn_started_at !== row.turn_started_at) return
    if (!request) return { state: 'working' as const }
    // The reply is over, whatever comes of the offer under it.
    if (request.offer) return { state: 'gone' as const }
    if (!await request.stillOpen()) return
    return { state: 'asking' as const, ask: request.detail, card: request.card }
  }

  /** Re-read the oldest question on the live session. Neither transport may
   * fall back to answering whichever question is first when the answer lands. */
  async function answer(key: string, wanted: string, choice: 'once' | 'deny'): Promise<'accepted' | 'stale' | 'unreachable'> {
    const source = { hermes, chat: key }
    if (!/^[A-Za-z0-9_-]{43}$/.test(wanted)) return 'stale'
    const row = (await readTurns(key)).get(key)
    const owner = await ownerOf(key, true, row)
    if (!owner || owner.source === GROUP_CHAT) return 'stale'
    if (row?.status !== 'waiting') return 'stale'
    const session_id = row.id
    const request = await firstRequest(row, key)
    if (!request || request.method !== 'approval') return 'stale'
    const p = request.params ?? {}
    const ask = request.detail
    if (!ask?.answers?.includes(choice) || ask.key !== wanted || typeof p.request_id !== 'string' || !p.request_id.trim()) return 'stale'
    async function stillWaiting() {
      const winner = (await readTurns(key, row?.profile)).get(key)
      return winner?.status === 'waiting' && winner.id === session_id && winner.turn_started_at === row?.turn_started_at
    }
    if (p.gateway) {
      // Only a subscriber may respond. This socket belongs to one press.
      // Compare the replay, then read the pending step again after attaching.
      try {
        const replay = await call<{ session_id: string; prompts?: Record<string, unknown>[] }>('session.resume', {
          session_id, profile: owner.profile, omit_messages: true,
        })
        if (replay.session_id !== key || replay.prompts?.length !== 1 || !sameApproval(source, request.card!, replay.prompts[0])) return 'stale'
        const current = await firstRequest(row, key)
        if (current?.detail?.key !== wanted || !current.detail.answers?.includes(choice)) return 'stale'
        if (!(await stillWaiting()) || !(await current.stillOpen())) return 'stale'
        const result = await call<{ status: string; prompt_id: string }>('approval.respond', {
          session_id, prompt_id: p.request_id, execution_generation: p.execution_generation, choice,
        })
        return result.status === 'resolved' && result.prompt_id === p.request_id ? 'accepted' : 'stale'
      } finally {
        await call('session.close', { session_id }).catch(() => {})
      }
    }
    if (!(await stillWaiting())) return 'stale'
    if (!await request.stillOpen()) return 'stale'
    const result = await call<{ resolved: number }>('approval.respond', { session_id, request_id: p.request_id, choice })
    return result.resolved === 1 ? 'accepted' : 'stale'
  }

  async function asking(row: LiveRow, chat: Live) {
    const request = await firstRequest(row, chat.key)
    if (!request) return answered(chat)
    // Hermes offers to do again what the reply just did, before the reply has been told: that's the news.
    if (request.offer) {
      const result = request.id === chat.offer ? undefined : await finished(chat)
      if (result !== 'retry') chat.offer = request.id
      return result
    }
    const p = request.params ?? {}
    const detail = request.detail
    if (!await request.stillOpen()) return 'retry'
    const snapshot = JSON.stringify(detail)
    if (snapshot === chat.detail && request.id === chat.ask) return
    if (request.id !== chat.ask) {
      const result = await answered(chat)
      if (result) return result
    }
    const owner = await ownerOf(chat.key)
    if (!owner || owner.source === GROUP_CHAT) return 'retry'
    // Keep the original note's inputs. The extra fields on a gateway
    // approval belong to the private card alone.
    const ask = askText(request.method, p.gateway ? { command: p.command, description: p.description, choices: p.choices } : p)!
    const result = await tell({ kind: 'ask', key: request.id, ask: detail, note: await from(owner.profile, askNote(await nameOf(owner.profile), { id: chat.key, profile: owner.profile }, ask)) }, chat.turn)
    if (result === 'retry' || result === 'stale') return result
    chat.ask = request.id
    chat.decision = detail?.key
    chat.detail = snapshot
    return 'sent'
  }

  // Keep the original cutoff through a failed look. In particular a short
  // reply needn't grow the count or give us another change event.
  async function finish(chat: Live) {
    const result = await finished(chat).catch(() => 'retry' as const)
    if (result === 'retry') return
    chat.busy = false
    chat.pending = undefined
  }

  async function deliverReply(chat: Live) {
    const { note, turn, identity } = chat.owed!
    const result = await tell({ kind: 'note', note }, turn)
    if (result !== 'retry') {
      chat.owed = undefined
      chat.told = identity
      chat.baseline = undefined
    }
    return result
  }

  async function finished(chat: Live, initial?: string) {
    const since = chat.pending
    // Hermes may still be saving the reply (or the conversation itself).
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt && initial === undefined) await pause(1500)
      const owner = await ownerOf(chat.key, attempt > 0).catch(() => undefined)
      if (!owner) continue
      if (owner.source === GROUP_CHAT) return
      const res = await get<{ messages?: MessageRow[] }>(`/api/sessions/${q(chat.key)}/messages?profile=${q(owner.profile)}&order=latest&limit=20`).catch(() => null)
      if (!Array.isArray(res?.messages)) continue
      const { messages } = res
      const answer = messages.findLast((m) => m.role === 'assistant')
      // Replacing an answer can reuse its timestamp, or even its row.
      const identity = answer && createHash('sha256').update(JSON.stringify([
        answer.id, answer.timestamp, answer.content, answer.display_kind,
      ])).digest('hex')
      if (initial !== undefined && typeof chat.baseline === 'number') {
        // A later read can't move the inventory's count or time forward.
        // If a change intervened, leave the next look the original cutoff.
        if (messages.length > chat.count || (answer?.timestamp ?? 0) * 1000 > chat.baseline) {
          chat.pending = chat.baseline
          chat.baseline = undefined
        } else if (!unnamed && !changed.has(initial) && !changed.has(chat.key)) chat.baseline = identity
        return
      }
      if (owner.source === RUN && !repliedIn(messages)) return
      if (owner.source !== RUN) await settle(owner.profile, chat.key, messages)
      if (since && (answer?.timestamp ?? 0) * 1000 < since - SLACK_MS) return
      if (typeof chat.baseline === 'number' && (answer?.timestamp ?? 0) * 1000 <= chat.baseline) return
      const seen = identity && (identity === chat.told || identity === chat.baseline)
      if (seen && since) return
      const note = !seen && await from(owner.profile, replyNote(await nameOf(owner.profile), { id: chat.key, profile: owner.profile }, messages))
      // The agent had its last word and it isn't one for you: the turn's over all the same.
      const silent = !note && !seen && !!answer && answer === messages.at(-1) && !heldBack(answer)
      if (!note && !silent && attempt < 2) continue
      if (!note && !silent && since) return

      if (!note) {
        const current = await readTurns(chat.key)
        const row = current.get(chat.key)
        if (current.has(chat.key) && (!row || row.status !== 'idle')) return 'retry'
        if (await answered(chat)) return 'retry'
        const result = await tell({ kind: 'ended', tag: chatTag(chat.key) }, chat.turn)
        if (result !== 'retry') chat.told = identity
        return result
      }
      // Ask next can already be running by the time history arrives.
      // The sender chooses the live state separately from the saved reply.
      const settlement = await answered(chat)
      chat.owed = { note, turn: chat.turn, identity }
      const result = await deliverReply(chat)
      if (result === 'retry' || result === 'retryEnd' || settlement === 'retry') return 'retry'
      return
    }
    return 'retry'
  }

  /** A routine the agent set up in this chat (one Murmur may not have seen made) reports to it. */
  async function settle(agent: string, chatId: string, messages: MessageRow[]) {
    const made = messages.flatMap((m) => {
      const id = m.role === 'tool' ? madeRoutine(m.tool_name || 'cronjob', m.content) : undefined
      return id ? [id] : []
    })
    if (!made.length) return
    for (const job of (await jobsOf(agent)) ?? []) {
      if (made.includes(job.id) && !job.murmur_chat) await note(agent, job.id, (n) => (n.chat ? n : { ...n, chat: chatId }))
    }
  }

  // ── Routines ──────────────────────────────────────────────────────────────

  /**
   * The chat a routine was set up in, by Hermes's word, when Murmur saw nothing of it (you said yes
   * to it on another device, or in Hermes). It reports there from now on, if that's a chat you see:
   * not one behind a group, nor another routine's run.
   */
  async function setUpIn(agent: string, job: JobRow) {
    const chat = job.murmur_chat ? undefined : madeIn(job)
    if (!chat) return
    const row = await get<SessionRow>(`/api/sessions/${q(chat)}?profile=${q(agent)}`).catch(() => null)
    if (row?.id !== chat || row.source === GROUP_CHAT || row.source === RUN) return
    await note(agent, job.id, (n) => (n.chat ? n : { ...n, chat }))
    return chat
  }

  const memories = new Map<string, Memory>()

  async function runs() {
    for (const agent of await agents()) await runsOf(agent.name).catch(() => {})
  }

  async function runsOf(agent: string) {
    // Only Hermes's scheduler makes chats from "cron", so these are all runs.
    const res = await get<{ sessions?: SessionRow[] }>(`/api/sessions?profile=${q(agent)}&source=cron&order=recent&limit=20`)
    if (!Array.isArray(res?.sessions)) return
    const rows = res.sessions.map(
      (s): RunRow & { routineId?: string; endedAt?: number } => ({
        id: s.id,
        startedAt: s.started_at ?? 0,
        endedAt: s.ended_at ?? undefined,
        finished: Boolean(s.end_reason?.startsWith('cron_')),
        title: s.title ?? '',
        routineId: s.cron_job_id || routineIdOf(s.id),
      }),
    )
    const { memory, landed } = look(rows, memories.get(agent))
    memories.set(agent, memory)
    if (!landed.length) return
    const jobs = await jobsOf(agent)
    const revisit = (id: string) => {
      memory.done.delete(id)
      memory.going.add(id)
    }
    const found = new Map<JobRow, Finding[]>()
    for (const run of landed) {
      const routineId = run.routineId ?? (await get<SessionRow>(`/api/sessions/${q(run.id)}?profile=${q(agent)}`))?.cron_job_id
      const said = await get<{ messages?: MessageRow[] }>(`/api/sessions/${q(run.id)}/messages?profile=${q(agent)}&order=latest&limit=20`)
      // Hermes didn't answer: the next look tries this run again.
      if (!jobs || !Array.isArray(said?.messages)) {
        revisit(run.id)
        continue
      }
      const job = jobs.find((j) => j.id === routineId)
      if (job && deliversElsewhere(job.deliver)) continue
      const { messages } = said
      const chat = job && (reportsTo(job) ?? (await setUpIn(agent, job).catch(() => undefined)))
      const routine = (job?.name || job?.prompt || runTitle(run.title) || 'Routine').trim()
      // A run you've replied in is a conversation, told like any chat.
      if (repliedIn(messages)) continue
      if (failureIn(messages) !== undefined) {
        // Told once for each stretch of failed runs, when Hermes has counted this one on its routine.
        const failing = job && failingOf(job)
        const counted = Date.parse(String(job?.last_run_at ?? '')) >= run.startedAt * 1000
        if (job && !counted && now() - (run.endedAt ?? run.startedAt) * 1000 < 60_000) {
          revisit(run.id)
          continue
        }
        const note = failing?.times === 1 && counted && await from(agent, runNote({ agentId: agent, runId: run.id, routine, text: couldntRun(failing.why), chat: chat || undefined }))
        if (note && await tell({ kind: 'note', note }) === 'retry') revisit(run.id)
        continue
      }
      const text = chat ? findingIn(messages) : (messages.findLast((m) => m.role === 'assistant' && m.content?.trim())?.content ?? '').trim()
      // Nothing to report.
      if (!text || isQuiet(text)) continue
      if (job && chat) found.set(job, [...(found.get(job) ?? []), { run: run.id, at: (run.endedAt ?? run.startedAt) * 1000 }])
      const note = await from(agent, runNote({ agentId: agent, runId: run.id, routine, text, chat: chat || undefined }))
      if (note && await tell({ kind: 'note', note }) === 'retry') revisit(run.id)
    }
    // Kept with the routine, so the chat it reports to still has them when Hermes lists only its newest runs.
    for (const [job, list] of found) {
      const kept = withFindings(findingsOf(job), list)
      await note(agent, job.id, (n) => ({ ...n, findings: withFindings(n.findings ?? [], kept) }))
    }
  }

  // ── Groups ────────────────────────────────────────────────────────────────

  const rooms = new Map<string, { seq: number; live: boolean; asks: Set<string> }>()

  async function groups() {
    const { rooms: list } = await call<{ rooms: WireRoom[] }>('groups.list', { limit: 200 })
    if (!Array.isArray(list)) return
    const present = new Set(list.map((r) => r.room_id))
    for (const [id, room] of rooms) {
      if (present.has(id)) continue
      for (const key of room.asks) {
        if (await tell({ kind: 'answered', tag: groupTag(id), key, decision: key }) !== 'retry') room.asks.delete(key)
      }
      if (!room.asks.size) rooms.delete(id)
    }
    for (const room of list) await groupOf(room)
  }

  async function groupOf(room: WireRoom) {
    const seq = room.latest_seq ?? 0
    const known = rooms.get(room.room_id)
    if (known && known.seq === seq && !known.live) return
    const events = await tailOf(room.room_id, seq)
    const isLive = liveFromLog(events, now())
    const roster = await Promise.all(
      room.members.map(async (m) => ({
        id: m.member_id,
        handle: m.handle,
        name: isGuest(m) ? guestName(m) : await nameOf(m.profile, m.display_name),
      })),
    )
    // Whose it is: a guest is another Hermes's, and a deleted agent nobody's any more. (Naming them has just looked again for any it didn't know.)
    const yours = new Set((await agents()).map((p) => p.name))
    const members = room.members.filter((m) => !isGuest(m) && yours.has(m.profile)).map((m) => m.profile)
    const group = { id: room.room_id, name: room.name?.trim() || joinNames(roster.map((m) => m.name)), members }
    // While a round runs, the OKs it waits on.
    const asks = known?.asks ?? new Set<string>()
    const open = new Map<string, PendingAction>()
    if (isLive) {
      const state = await call<{ driver_status?: { pending_actions?: PendingAction[] } }>('groups.state', { room_id: room.room_id })
      for (const action of state.driver_status?.pending_actions ?? []) {
        if (action.kind !== 'approval') continue
        open.set(`group:${room.room_id}:${action.request_id ?? action.approval?.request_id ?? action.task_id}`, action)
      }
    }
    for (const key of asks) {
      if (open.has(key)) continue
      const result = await tell({ kind: 'answered', tag: groupTag(group.id), key, decision: key, ...(isLive && { going: true }) })
      if (result === 'retry') return
      asks.delete(key)
    }
    for (const [key, action] of open) {
      if (asks.has(key)) continue
      const who = roster.find((m) => m.id === action.member_id)?.name ?? 'An agent'
      const result = await tell({ kind: 'ask', key, note: groupAskNote(group, who) })
      if (result !== 'retry' && result !== 'stale') asks.add(key)
    }
    if (known?.live && !isLive) {
      const note = groupNote({ ...group, lastLine: lastLine(events, roster) })
      if (await tell(note ? { kind: 'note', note } : { kind: 'ended', tag: groupTag(group.id) }) === 'retry') return
    }
    rooms.set(room.room_id, { seq, live: isLive, asks })
  }

  /** A room's newest events: enough to say whether a round is running, reading further back while one runs long. */
  async function tailOf(roomId: string, seq: number) {
    const read = (limit: number) =>
      call<{ events?: RoomEvent[] }>('groups.log', { room_id: roomId, since_seq: Math.max(0, seq - limit), limit }).then((r) => r.events ?? [])
    const events = await read(16)
    const said = (e: RoomEvent) => e.kind === 'message.user' || TERMINAL.has(e.kind)
    return seq <= 16 || events.some(said) ? events : read(256)
  }

  /** Whether a round is running somewhere, so groups are looked at often. */
  const rounds = () => [...rooms.values()].some((r) => r.live)

  return { chats, busy, nextLook, reconnect, runs, groups, rounds, heard, identity, answer, selection }
}

/** The person said something in it, beyond the brief a routine's run starts with. */
const repliedIn = (messages: StoredMessage[]) => messages.some((m) => m.role === 'user' && m.content?.trim() && !isRunBrief(m.content))

// ── Running it ──────────────────────────────────────────────────────────────

/** A look that runs one at a time, again `every` ms after it ends, and sooner when asked. */
function loop(pass: () => Promise<void>, every: () => number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let due = Infinity
  let running = false
  let again = false
  let stopped = false

  async function run() {
    timer = undefined
    due = Infinity
    if (running) return void (again = true)
    running = true
    try {
      await pass()
    } catch {
      // Hermes is away or restarting: the next look tries again.
    } finally {
      running = false
    }
    if (again) {
      again = false
      return soon(0)
    }
    soon(every())
  }

  function soon(ms: number) {
    if (stopped || Date.now() + ms >= due) return
    clearTimeout(timer)
    due = Date.now() + ms
    timer = setTimeout(run, ms)
    timer.unref?.()
  }

  return { soon, stop: () => ((stopped = true), clearTimeout(timer)) }
}

/** Watches one Hermes until stopped, telling `tell` what the person should hear. */
export function watchHermes(hermes: Hermes, tell: Tell, changedChat?: (id: string) => void, observed?: WatchDeps['observed']) {
  const loops: ReturnType<typeof loop>[] = []
  const socket = openSocket(hermes, {
    onOpen: () => {
      watcher.reconnect()
      loops.forEach((l) => l.soon(0))
    },
    onEvent: (event: HermesEvent) => {
      watcher.heard(event)
      if (event.type === 'sessions.changed') {
        chats.soon(300)
        groups.soon(700)
        // Chats change all the time; a run that lands can wait a few seconds.
        runs.soon(10_000)
      }
      if (event.type === 'cron.changed') runs.soon(1500)
    },
  })
  const watcher = createWatcher({
    hermes: hermes.target.id,
    call: socket.call,
    byProfile: () => socket.model === 'gateway',
    changedChat, observed,
    get: (path) => hermes.read(path, 10_000),
    tell,
  })
  const chats = loop(watcher.chats, watcher.nextLook)
  const groups = loop(watcher.groups, () => (watcher.rounds() ? 3000 : 20_000))
  const runs = loop(watcher.runs, () => 60_000)
  loops.push(chats, groups, runs)
  return {
    identity: watcher.identity,
    selection: watcher.selection,
    async answer(...args: Parameters<typeof watcher.answer>) {
      const result = await answerOnce(hermes, ...args)
      chats.soon(0)
      return result
    },
    stop() {
      for (const l of loops) l.stop()
      socket.close()
    },
  }
}

/** An answer can come after Murmur restarted, with no watcher left.
 * Open only long enough to check and answer it. */
export async function answerOnce(hermes: Hermes, ...args: Parameters<ReturnType<typeof createWatcher>['answer']>) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(args[1])) return 'stale'
  return withWatcher(hermes, (watcher) => watcher.answer(...args))
}

export function selectionOnce(hermes: Hermes, chat: string) {
  return withWatcher(hermes, (watcher) => watcher.selection(chat))
}

async function withWatcher<T>(hermes: Hermes, read: (watcher: ReturnType<typeof createWatcher>) => Promise<T>) {
  let socket!: ReturnType<typeof openSocket>
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(reject, 10_000)
      socket = openSocket(hermes, { onOpen: resolve })
    })
    return await read(createWatcher({
      hermes: hermes.target.id, call: socket.call, byProfile: () => socket.model === 'gateway',
      get: (path) => hermes.read(path, 10_000), tell: () => {},
    }))
  } finally {
    clearTimeout(timer)
    socket?.close()
  }
}
