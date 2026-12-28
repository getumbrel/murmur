// Group chats. Each group is a Hermes "hosted room": Hermes runs the
// conversation itself, one agent at a time, so it carries on while the phone
// sleeps. Rooms send no live events, so the room's log is polled (quickly while
// someone is talking, slowly otherwise, never in a hidden tab). For words as
// they're written, we also listen in on each member's own behind-the-scenes
// chat for the room ("Group: <room id>"), and that chat is where the steps
// behind their words are read (state/group-steps.ts). The log stays the source
// of truth.

import { titleCase } from '@shared/agents.ts'
import { samePlace } from '@shared/projects.ts'
import { create } from 'zustand'
import { useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { gateway, openSoon, rpc, untilThere, type GatewayEvent, type ServerRequest } from '@/hermes/gateway'
import { freeHue, hueFor } from '@shared/hues.ts'
import { agentsKey, saysGone, toAgent, useAgents, type Agent, type Profile, type Roster } from '@/state/agents'
import { forgetFrames } from '@/state/browser-frames'
import { onForgetKeptFor, stillOn } from '@/state/kept'
import { carries } from '@/state/carry'
import { keptByHome } from '@/hermes/kept'
import { friendlyError, resumeHolding } from '@/state/chats'
import { forgetCopies, joinSteps, readTurns, type CopyTurn } from '@/state/group-steps'
import { toolLabel } from '@/features/chat/tool-labels'
import type { ApprovalChoice, ChatItem, Speaker } from '@/features/chat/types'
import { mentionedIds, mentionRanges, toHandles, toNames } from '@shared/mentions.ts'
import { keeping } from '@shared/routine-approval.ts'
import {
  foldChats,
  guestName,
  isGuest,
  joinNames,
  lastLine,
  liveFromLog,
  memberOf,
  plain,
  teamKey,
  TERMINAL,
  visibleText,
  withFileNames,
  wordsOf,
  type RoomEvent,
} from '@shared/groups.ts'
import { finalWords } from '@shared/silence.ts'
import { agentIdOn, firstHermes, hermesIds, hermesOf, homeOf, noteHome, profileOf, sameHermes } from '@/hermes/instance'
import { listProfileNames, listProfiles } from '@/hermes/compat'
import { approvalText } from '@/features/chat/approval-text'
import { isPhoto } from '@/features/media/upload'
import type { UserAttachment } from '@/features/chat/types'
import { leavesNamesOut, photoBudget, uploadError, uploadToGroup, type RoomFile } from '@/state/group-files'

// ── Wire shapes (groups.* JSON-RPC) ─────────────────────────────────────────

/**
 * `profile` is the agent's id here (hermes/instance.ts): `homed` makes it so as a room arrives.
 * A guest's (`target.kind` "peer") is what its own Hermes calls it, and names no agent here.
 */
type WireMember = {
  member_id: string
  profile: string
  handle: string
  display_name?: string
  target?: { kind?: string; installation_id?: string }
}
type WireRoom = {
  room_id: string
  name: string
  members: WireMember[]
  created_at: number
  updated_at: number
  latest_seq?: number
}
type PendingAction = {
  kind: string
  task_id: string
  execution_generation?: number
  request_id?: string
  member_id?: string
  approval?: { command?: string; description?: string; request_id?: string; pattern_key?: string; jobs?: unknown; file_diff?: unknown }
}
/** A member's turn under way. */
type MemberActivity = { member_id?: string; status?: string }
type DriverStatus = {
  working?: boolean
  blocked?: boolean
  pending_actions?: PendingAction[]
  member_activity?: MemberActivity[]
}
type StateResult = { room: WireRoom; driver_status?: DriverStatus }
type LogResult = { events: RoomEvent[]; cursor?: number; latest_seq?: number; has_more?: boolean }

// ── Public shapes ───────────────────────────────────────────────────────────

/** `id` is its seat in this one room; `key` who it is anywhere (see `memberKey`), which is what its face, voice and browser go by. */
type Seated = Speaker & { key: string; handle: string; role: string }
/** One of your agents: `profile` is its id. */
type Yours = Seated & { guest?: false; profile: string }
/** Joined from another server: none of your agents, so there's nothing of it to open here. */
type Guest = Seated & { guest: true }
export type GroupMember = Yours | Guest

export type Group = {
  id: string
  name: string
  members: GroupMember[]
  /** Still named in the history, no longer here to talk to. */
  former?: GroupMember[]
  createdAt: number
  updatedAt: number
}

/** What the person sees happening right now. */
export type GroupActivity = {
  member: GroupMember
  phase: 'thinking' | 'working' | 'replying' | 'waiting'
  /** For `working`: "Searching the web". */
  label?: string
}

export type GroupSummary = {
  id: string
  name: string
  memberIds: string[]
  originalMemberIds?: string[]
  memberHues: number[]
  memberNames: string[]
  lastActivityAt: number
  /** A round is running. */
  live: boolean
  /** "Atlas: Sounds good" / "You: …" — empty for a brand-new group. */
  lastLine: string
  /** Someone said something since you last looked. */
  unread: boolean
  createdAt: number
  /** What this chat is about: how it opened. Empty until something's said. */
  title: string
}

/**
 * A group as you know it: the same agents under the same name, and every chat
 * you've had with them. Each chat is a Hermes room of its own, since that's
 * where each agent's memory of a conversation lives.
 */
export type GroupTeam = {
  /** The first chat's id: the group's own, however many chats follow. */
  id: string
  name: string
  memberIds: string[]
  memberHues: number[]
  memberNames: string[]
  /** Newest first. */
  chats: GroupSummary[]
}

/** Chats with the same agents under the same name, gathered into their group. Most recent group first. */
export const foldGroups = (chats: GroupSummary[]): GroupTeam[] =>
  foldChats(chats).map((all) => {
    const first = all.reduce((a, b) => (b.createdAt < a.createdAt ? b : a))
    const { id, name, memberIds, memberHues, memberNames } = first
    return { id, name, memberIds, memberHues, memberNames, chats: all }
  })

const MIN_MEMBERS = 2
const MAX_MEMBERS = 6
const THREAD = 'main'
const HISTORY = 400
const FAST = 800
const SLOW = 5000

// ── Members ─────────────────────────────────────────────────────────────────

/** Hermes's handle for an agent: its profile name, and "hermes" for the main one. */
export const handleFor = (agentId: string) => {
  const profile = profileOf(agentId)
  return profile === 'default' ? 'hermes' : profile
}

/** A room as Murmur holds it: its members named as agents are here, whichever Hermes it came from. */
const homed = (room: WireRoom, hermes: string | null): WireRoom =>
  hermes === firstHermes()
    ? room
    : { ...room, members: room.members.map((m) => (isGuest(m) ? m : { ...m, profile: agentIdOn(hermes, m.profile) })) }

/**
 * Who a member is from chat to chat: the agent of yours it is, or for a guest,
 * its server and its own name there (a "/" no agent of yours can have).
 */
const memberKey = (m: WireMember) =>
  isGuest(m) ? `${m.target?.installation_id || m.member_id}/${m.profile}` : m.profile

/** The Hermes a room is on. */
const hermesOfRoom = (id: string) => homeOf(id) ?? firstHermes()
const several = () => hermesIds().length > 1

function toMember(m: WireMember, agents?: Agent[]): GroupMember {
  const key = memberKey(m)
  if (isGuest(m)) {
    // Its own Hermes may call it `default` too, but it isn't yours: it keeps the name the room gave it.
    return { id: m.member_id, key, handle: m.handle, name: guestName(m), hue: hueFor(key), role: '', guest: true }
  }
  const agent = agents?.find((a) => a.id === m.profile)
  const profile = profileOf(m.profile)
  return {
    id: m.member_id,
    key,
    profile: m.profile,
    handle: m.handle,
    name: agent?.name ?? (m.display_name?.trim() || (profile === 'default' ? 'Hermes' : titleCase(profile))),
    hue: agent?.hue ?? (profile === 'default' ? 278 : hueFor(profile)),
    role: agent?.role ?? '',
  }
}

function gone(m: WireMember) {
  const roster = qc?.getQueryState<Agent[]>(agentsKey)
  return !isGuest(m) && roster && saysGone({ ...roster, isSuccess: roster.status === 'success' }, m.profile)
}

export function toGroup(room: WireRoom, agents?: Agent[], roster?: Roster): Group {
  const all = ownHues(room.members.map((m) => toMember(m, agents)))
  const former = all.filter((m) => !m.guest && roster && saysGone(roster, m.profile))
  const members = former.length ? all.filter((m) => !former.includes(m)) : all
  return {
    id: room.room_id,
    name: room.name?.trim() || joinNames(all.map((m) => m.name)),
    members,
    ...(former.length && { former }),
    createdAt: room.created_at * 1000,
    updatedAt: room.updated_at * 1000,
  }
}

/** Each guest takes a colour no one else in the group wears, so it can't be taken for one of yours. */
function ownHues(members: GroupMember[]) {
  const worn = new Set(members.filter((m) => !m.guest).map((m) => m.hue))
  return members.map((m) => {
    if (!m.guest) return m
    const hue = freeHue(m.hue, worn)
    worn.add(hue)
    return hue === m.hue ? m : { ...m, hue }
  })
}

// ── Query client hook-up ────────────────────────────────────────────────────
// Plain functions (create, rename, delete) refresh the lists through the
// app's query client, which the hooks below hand us on first use.

let qc: QueryClient | undefined
const LIST = ['groups'] as const
const SUMMARIES = ['group-summaries'] as const

function bind(client: QueryClient) {
  if (qc === client) return
  qc = client
  wire()
}

const refreshLists = () => {
  void qc?.invalidateQueries({ queryKey: LIST })
  void qc?.invalidateQueries({ queryKey: SUMMARIES })
}

// ── Lists ───────────────────────────────────────────────────────────────────

async function roomsOn(hermes: string | null) {
  const valid = stillOn(hermes)
  const res = await rpc<{ rooms: WireRoom[] }>('groups.list', { limit: 200 }, undefined, hermes)
  if (!valid()) throw new Error('The server changed.')
  for (const room of res.rooms) noteHome(room.room_id, hermes)
  return res.rooms.map((room) => homed(room, hermes))
}

/** How long a list waits on a Hermes that isn't answering before going on without it. */
const AWAY_MS = 3500

function sameServers() {
  const ids = hermesIds()
  const checks = ids.map(stillOn)
  return () => ids === hermesIds() && checks.every(valid => valid())
}

async function fetchRooms() {
  const valid = sameServers()
  let rooms: WireRoom[]
  if (!several()) rooms = await roomsOn(firstHermes())
  else {
    // A Hermes that's away keeps the groups it was last known to have: nothing leaves the list.
    const before = qc?.getQueryData<WireRoom[]>(LIST)
    const each = await Promise.all(
      hermesIds().map(async (hermes) => {
        try {
          if (!(await openSoon(hermes, AWAY_MS))) throw new Error('away')
          return await roomsOn(hermes)
        } catch {
          return before?.filter((r) => homeOf(r.room_id) === hermes) ?? []
        }
      }),
    )
    rooms = each.flat()
  }
  if (!valid()) throw new Error('The server changed.')
  // In development, probe scripts' leftover test rooms are hidden; they're not
  // anyone's conversation. Production builds never hide a group, so a person's
  // own room with that name can't vanish (same rule as agents.ts).
  if (!import.meta.env.DEV) return rooms
  return rooms.filter((r) => !r.room_id.startsWith('murmur-test-room'))
}

/** With several Hermes, a group opened before the list is in (a link straight to it) isn't known to be anyone's yet. */
async function placed(id: string) {
  if (!several() || homeOf(id)) return
  await qc?.fetchQuery({ queryKey: LIST, queryFn: fetchRooms, staleTime: 5_000 }).catch(() => {})
}

const canHost = async (hermes: string | null) =>
  (await rpc<{ driver?: boolean }>('groups.capabilities', {}, undefined, hermes)).driver === true

/** The Hermes that can host group chats (gate "New group" on there being one). A group's agents all live on one. */
export function useGroupHosts(): (string | null)[] {
  const ids = hermesIds()
  const q = useQuery({
    queryKey: ['group-capabilities', ids.join('.')],
    queryFn: async () => {
      if (!several()) return (await canHost(firstHermes())) ? [firstHermes()] : []
      const each = await Promise.all(
        ids.map(async (hermes) => ((await openSoon(hermes, AWAY_MS)) && (await canHost(hermes).catch(() => false)) ? hermes : undefined)),
      )
      return each.filter((h): h is string => h !== undefined)
    },
    // One that was away when asked gets asked again.
    staleTime: several() ? 60_000 : Infinity,
    retry: 1,
  })
  return q.data ?? NO_HOSTS
}
const NO_HOSTS: (string | null)[] = []


// ── Create, rename, delete ──────────────────────────────────────────────────

const roomId = (prefix = 'murmur-') => `${prefix}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

/** Start a group with 2–6 agents (`prefix`: what its id says about where it belongs). Resolves to the new group's id. */
export async function createGroup({ name, memberIds, prefix }: { name?: string; memberIds: string[]; prefix?: string }) {
  const ids = [...new Set(memberIds)]
  if (ids.length < MIN_MEMBERS || ids.length > MAX_MEMBERS) {
    throw new Error(`Pick ${MIN_MEMBERS} to ${MAX_MEMBERS} agents.`)
  }
  // Hermes runs a group itself, so its agents all live on one.
  const hermes = hermesOf(ids[0])
  if (!ids.every((id) => sameHermes(id, ids[0]))) throw new Error('A group’s agents have to be on the same server.')
  const agents = (await listProfiles<Profile>({}, hermes)).map((p) => toAgent(p))
  const members = ids.map((id) => {
    const agent = agents.find((a) => a.id === id)
    if (!agent) throw new Error('One of those agents no longer exists.')
    // Hermes knows each by its own name for it; `profile` is put back to that on the way out (hermes/route.ts).
    return { member_id: profileOf(id), profile: id, handle: handleFor(id), display_name: agent.name }
  })
  const id = roomId(prefix)
  noteHome(id, hermes)
  await rpc(
    'groups.create',
    {
      room_id: id,
      name: (name?.trim() || joinNames(members.map((m) => m.display_name))).slice(0, 200),
      members,
    },
    undefined,
    hermes,
  )
  markSeen(id, 0)
  refreshLists()
  return id
}

/** The same agents, by whatever ids each room gave them. */
const sameTeam = (a: WireRoom, b: WireRoom) =>
  teamKey(a.name, a.members.map(memberKey)) === teamKey(b.name, b.members.map(memberKey))

const spoken = (events: RoomEvent[]) => events.some((e) => e.kind === 'message.user' || e.kind === 'message.member')

/** Why a new chat with a group can't start from here, in words to show the person. */
export class NewChatProblem extends Error {}

/**
 * A new chat with a group: the same agents under the same name, starting clean.
 * Hermes keeps one memory per agent per room, so a clean start is a room of its
 * own. Resolves to the chat to open: a blank one if the group already has one
 * (this one included), so tapping twice doesn't leave empties behind.
 */
export async function newGroupChat(id: string) {
  const rooms = await fetchRooms()
  const from = rooms.find((r) => r.room_id === id)
  if (!from) throw new Error('This group no longer exists.')
  for (const room of [from, ...rooms.filter((r) => r !== from && sameTeam(r, from))]) {
    // The tail is the whole log only while the log is that short.
    if ((room.latest_seq ?? 0) <= 16 && !spoken(await fetchTail(room))) return room.room_id
  }
  // An agent from another server joins a chat only when its own server lets it in, which Murmur can't ask.
  const visitors = from.members.filter(isGuest)
  if (visitors.length) {
    const names = joinNames(visitors.map(guestName))
    const where = new Set(visitors.map((m) => m.target?.installation_id)).size > 1 ? 'other servers' : 'another server'
    throw new NewChatProblem(`A new chat can’t include ${names}, who joined from ${where}.`)
  }
  const hermes = hermesOfRoom(id)
  const present = new Set(await listProfileNames(hermes))
  const missing = from.members.find((m) => !present.has(m.profile))
  if (missing) throw new NewChatProblem(`${displayName(missing)} isn’t here anymore. Start a new group to choose who’s in it.`)
  const next = roomId(samePlace(id))
  noteHome(next, hermes)
  await rpc(
    'groups.create',
    {
      room_id: next,
      name: from.name,
      members: from.members.map((m) => ({
        member_id: m.member_id,
        profile: m.profile,
        handle: m.handle,
        ...(m.display_name && { display_name: m.display_name }),
      })),
    },
    undefined,
    hermes,
  )
  markSeen(next, 0)
  refreshLists()
  return next
}

/** Rename a group: every chat with it, so they stay together. */
export async function renameGroup(id: string, name: string) {
  const next = name.trim().slice(0, 200)
  if (!next) return
  const rooms = await fetchRooms()
  const from = rooms.find((r) => r.room_id === id)
  const ids = from ? rooms.filter((r) => sameTeam(r, from)).map((r) => r.room_id) : [id]
  await Promise.all(
    ids.map(async (room, i) => {
      const res = await rpc<{ room: WireRoom }>('groups.rename', {
        room_id: room,
        event_id: `rn-${Date.now().toString(36)}-${i}`,
        name: next,
      })
      patch(room, (l) => ({ room: l.room ? { ...l.room, name: res.room?.name ?? next } : l.room }))
    }),
  )
  refreshLists()
  void poll(id)
}

/** Delete a group for good, and tidy away each agent's copy of it. */
export async function deleteGroup(id: string) {
  const members = seats(id)
  await rpc('groups.disband', { room_id: id })
  stopWatching(id)
  useGroupLive.setState((s) => {
    const rooms = { ...s.rooms }
    delete rooms[id]
    return { rooms }
  })
  qc?.setQueryData<WireRoom[]>(LIST, (rooms) => rooms?.filter((r) => r.room_id !== id))
  refreshLists()
  // A guest's copy is on its own Hermes.
  void Promise.all(members.filter((m) => !isGuest(m)).map((m) => forgetMemberCopy(id, m.profile))).catch(() => {})
  // The pictures of its agents' browsers go with it.
  void forgetFrames(id)
  forgetSteps(id)
}

async function forgetMemberCopy(room: string, profile: string) {
  type Row = { id: string; title?: string }
  const title = `Group: ${room}`
  const res = await rpc<{ sessions: Row[] }>('session.list', { profile, title, include_hidden: true, limit: 5 })
  const rows = res.sessions.filter((s) => s.title === title)
  if (!rows.length) return
  for (const [runtime, who] of runtimes) if (who.room === room) runtimes.delete(runtime)
  // Hermes keeps them loaded; let go of them first, or it won't delete them.
  const live = await rpc<{ sessions: { id: string; session_key?: string }[] }>(
    'session.active_list',
    {},
    undefined,
    hermesOf(profile),
  )
  for (const row of rows) {
    for (const s of live.sessions.filter((s) => s.session_key === row.id)) {
      await rpc('session.close', { session_id: s.id }).catch(() => {})
    }
    await rpc('session.delete', { session_id: row.id, profile }).catch(() => {})
  }
}

// ── Unread ──────────────────────────────────────────────────────────────────

// Kept with the Hermes each group is on, as it was when the app used one at a time.
const seenMarks = keptByHome<number>('murmur:group-seen')
const seenMap = () => seenMarks.all()

function markSeen(id: string, seq: number) {
  if ((seenMap()[id] ?? -1) >= seq) return
  seenMarks.set(id, seq)
}

// ── Live state ──────────────────────────────────────────────────────────────

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

/** A member's turn, as it streams in from their copy of the room. */
type Stream = {
  id: string
  member: string
  text: string
  tools: ToolItem[]
  startedAt: number
  /** Log position the turn began after (unknown until the next poll lands). */
  after: number | null
  done: boolean
  /** The room's task it runs, when its agent's copy of the room said so: its message will name it too. */
  task?: string
}

type Approval = {
  id: string
  requestId: string
  member: string
  command?: string
  description?: string
  /** "mcp_elicitation" for a connected tool's request, which reads differently. */
  patternKey?: string
  /** A saved card about to be entered on a site: which card, and where. */
  payment?: unknown
  /** The routines on a card for several, by Hermes's numbers, and which of them you kept. */
  jobs?: unknown
  kept?: number[]
  /** What changes in a file it asks to edit. */
  fileDiff?: unknown
  /** Log position it arrived at, for placing it once the turn is over. */
  after: number
  status: 'pending' | 'approved' | 'denied'
  choice?: ApprovalChoice
  /** Stopped since: a yes that hasn't got there isn't meant any more. */
  stopped?: boolean
}

type Outgoing = {
  /** A retry still belongs to the address where the message was written. */
  hermes: string | null
  valid: () => boolean
  id: string
  eventId: string
  /** As typed ("@Atlas"). */
  text: string
  /** As sent ("@atlas"), to recognise it in the log before Hermes confirms. */
  wire: string
  /** Photos and files going with it, each kept by the group once it's up (`sent`, in the same order). */
  files?: File[]
  sent?: (RoomFile | undefined)[]
  /** Whether it has to say what they're called. Asked once, so a retry goes in the same words. */
  unnamed?: Promise<boolean>
  at: number
  stored?: string
  /** Why it didn't go, when Hermes said: otherwise it was the connection. */
  failed?: boolean | string
}

type Live = {
  room?: WireRoom
  events: RoomEvent[]
  cursor: number
  loaded: boolean
  missing: boolean
  driver: DriverStatus | null
  outgoing: Outgoing[]
  streams: Record<string, Stream>
  approvals: Approval[]
  /** Log event id → the id it was first shown under, so nothing re-mounts. */
  aliases: Record<string, string>
  /** Steps seen live, kept beside the message once the log takes over. */
  trail: Record<string, ToolItem[]>
  /** Each turn's steps as its agent's copy of the room keeps them, by the room's task it ran. */
  steps: Record<string, ToolItem[]>
  /** When Stop was pressed, until Hermes confirms the round is over. */
  stopping?: number
  /** Its first look is in and its agents' steps are still being read: it shows once they are. */
  opening?: boolean
}

export const useGroupLive = create<{ rooms: Record<string, Live> }>(() => ({ rooms: {} }))

const blank = (): Live => ({
  events: [],
  cursor: 0,
  loaded: false,
  missing: false,
  driver: null,
  outgoing: [],
  streams: {},
  approvals: [],
  aliases: {},
  trail: {},
  steps: {},
})

const get = (id: string) => useGroupLive.getState().rooms[id]

function patch(id: string, fn: (l: Live) => Partial<Live> | void) {
  useGroupLive.setState((s) => {
    const live = s.rooms[id]
    if (!live) return s
    const next = fn(live)
    return next ? { rooms: { ...s.rooms, [id]: { ...live, ...next } } } : s
  })
}

let n = 0
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${(n++).toString(36)}`

// ── Polling ─────────────────────────────────────────────────────────────────

const watchers = new Map<string, number>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const polling = new Map<string, Promise<void>>()
const again = new Set<string>()
const fastUntil = new Map<string, number>()

function watch(id: string) {
  watchers.set(id, (watchers.get(id) ?? 0) + 1)
  if (!get(id)) useGroupLive.setState((s) => ({ rooms: { ...s.rooms, [id]: blank() } }))
  void poll(id)
  return () => {
    const left = (watchers.get(id) ?? 1) - 1
    if (left > 0) watchers.set(id, left)
    else stopWatching(id)
  }
}

/**
 * Start loading a group before it opens (on press), so its conversation is
 * usually there by the time the screen is. One look; watching starts on open.
 */
export function prefetchGroup(id: string) {
  const live = get(id)
  if (live?.loaded || polling.has(id)) return
  if (!live) useGroupLive.setState((s) => ({ rooms: { ...s.rooms, [id]: blank() } }))
  void poll(id)
}

function stopWatching(id: string) {
  watchers.delete(id)
  clearTimeout(timers.get(id))
  timers.delete(id)
}

function isBusy(l: Live | undefined) {
  if (!l) return false
  return Boolean(
    l.driver?.working || l.outgoing.some((o) => !o.failed) || Object.values(l.streams).some((s) => !s.done),
  )
}

function schedule(id: string) {
  clearTimeout(timers.get(id))
  if (!watchers.has(id) || document.visibilityState === 'hidden') return
  const fast = isBusy(get(id)) || Date.now() < (fastUntil.get(id) ?? 0)
  timers.set(
    id,
    setTimeout(() => void poll(id), fast ? FAST : SLOW),
  )
}

/** Fetch the room's state and any new log entries. Calls made mid-poll queue one more. */
function poll(id: string): Promise<void> {
  const running = polling.get(id)
  if (running) {
    again.add(id)
    return running
  }
  const task = (async () => {
    const startedAt = Date.now()
    try {
      if (!get(id)) return
      await placed(id)
      const live = get(id)
      if (!live) return
      const valid = stillOn(hermesOfRoom(id))
      // State and log together: one round trip per look. (If a round ends
      // between the two, the quick follow-up look below catches its tail.)
      const latest = qc?.getQueryData<WireRoom[]>(LIST)?.find((r) => r.room_id === id)?.latest_seq
      const since = live.loaded ? live.cursor : Math.max(0, (latest ?? 0) - HISTORY)
      let [state, first] = await Promise.all([
        rpc<StateResult>('groups.state', { room_id: id }),
        rpc<LogResult>('groups.log', { room_id: id, since_seq: since, limit: 500 }),
      ])
      if (!valid()) return
      // State can answer after the log. If it says the round is over while we
      // still expect words, the log we hold may predate them: read it again.
      if (!state.driver_status?.working && isBusy(live)) {
        first = await rpc<LogResult>('groups.log', { room_id: id, since_seq: since, limit: 500 })
      }
      const events: RoomEvent[] = [...first.events]
      let cursor = first.cursor ?? first.events.at(-1)?.seq ?? since
      for (let page = 0, more = first.has_more; more && page < 3; page++) {
        if (!valid()) return
        const log = await rpc<LogResult>('groups.log', { room_id: id, since_seq: cursor, limit: 500 })
        events.push(...log.events)
        cursor = log.cursor ?? log.events.at(-1)?.seq ?? cursor
        more = log.has_more
      }
      if (!valid()) return
      // Long history and nothing cached: keep only the most recent stretch.
      if (!live.loaded && events.length > HISTORY) events.splice(0, events.length - HISTORY)
      const wasWorking = Boolean(live.driver?.working)
      apply(id, state, events, cursor, startedAt)
      const now = get(id)
      if (now?.driver?.working) void listenIn(id)
      const reading = followSteps(id)
      // A group opens with its agents' steps in place, not a moment after their words.
      if (!live.loaded)
        void Promise.race([reading, new Promise((r) => setTimeout(r, OPEN_WAIT))]).then(() =>
          patch(id, () => ({ opening: false })),
        )
      // A round just ended: one more quick look for its last words.
      if (wasWorking && !now?.driver?.working) fastUntil.set(id, Date.now() + 1500)
      if (events.length || wasWorking !== Boolean(now?.driver?.working)) {
        void qc?.invalidateQueries({ queryKey: SUMMARIES })
      }
    } catch (e) {
      if (await isGone(id, e)) {
        patch(id, () => ({ missing: true, loaded: true }))
        stopWatching(id)
      }
    } finally {
      polling.delete(id)
      if (again.delete(id)) void poll(id)
      else schedule(id)
    }
  })()
  polling.set(id, task)
  return task
}

/** A room that couldn't be read is gone when Hermes says so (4112, or "not found"), or no longer lists it:
 *  its gateway answers a disbanded room's reads with invalid_params. A list that fails says nothing. */
async function isGone(id: string, error: unknown) {
  // Not known to be on any Hermes, and one of them hasn't been asked: it may be there.
  if (several() && !homeOf(id) && hermesIds().some((h) => gateway.stateOf(h) !== 'open')) return false
  if ((error as { code?: number }).code === 4112 || /not found/i.test(String((error as Error).message))) return true
  const listed = await rpc<{ rooms: WireRoom[] }>('groups.list', { limit: 200 }, undefined, hermesOfRoom(id)).catch(
    () => undefined,
  )
  return !!listed && !listed.rooms.some((r) => r.room_id === id)
}

const ENDS_TURN = new Set(['message.member', 'turn.settled', 'turn.failed', 'turn.cancelled'])

function apply(id: string, state: StateResult, fresh: RoomEvent[], cursor: number, startedAt: number) {
  patch(id, (l) => {
    const known = l.events.at(-1)?.seq ?? 0
    const added = fresh.filter((e) => e.seq > known)
    const events = added.length ? [...l.events, ...added] : l.events
    const end = Math.max(cursor, events.at(-1)?.seq ?? 0)
    const driver = state.driver_status ?? null
    const aliases = { ...l.aliases }
    const trail = { ...l.trail }

    // Sent messages that have landed in the log (even before Hermes confirmed the send).
    const logged = new Set(events.map((e) => e.event_id))
    const claimed = new Set(Object.keys(l.aliases))
    const outgoing = l.outgoing.filter((o) => {
      if (o.stored) return !logged.has(o.stored)
      const match = added.find(
        (e) =>
          e.kind === 'message.user' && !claimed.has(e.event_id) && e.payload.text === o.wire && sameFiles(e, o),
      )
      if (!match) return true
      aliases[match.event_id] = o.id
      claimed.add(match.event_id)
      return false
    })

    // Streams whose turn the log now records hand over to it: by the task
    // both name, where the agent's copy said which, or else by who spoke next.
    const streams: Record<string, Stream> = {}
    for (const [k, s] of Object.entries(l.streams)) {
      const ended = s.task
        ? events.find((e) => ENDS_TURN.has(e.kind) && e.payload.task_id === s.task)
        : s.after !== null && added.find((e) => e.seq > s.after! && ENDS_TURN.has(e.kind) && memberOf(e) === s.member)
      if (ended) {
        if (ended.kind === 'message.member') {
          aliases[ended.event_id] = `${s.id}-a`
          if (s.tools.length) trail[ended.event_id] = s.tools.map(settle)
        }
        continue
      }
      // Nothing is running and this turn predates our look: it's over. (A finished
      // reply waits for the log to take over, so it never blinks out.)
      const waiting = s.done && visibleText(s.text) && Date.now() - s.startedAt < 120_000
      if (!driver?.working && s.startedAt < startedAt && !waiting) continue
      streams[k] = s.after === null && s.startedAt < startedAt ? { ...s, after: end } : s
    }

    // Permission requests: Hermes lists the open ones; keep what we answered.
    const open = (driver?.pending_actions ?? []).filter((a) => a.kind === 'approval')
    const openIds = new Set(open.map(requestIdOf))
    const approvals = l.approvals.filter(
      (a) => a.status !== 'pending' || openIds.has(a.requestId) || held.has(a.requestId),
    )
    for (const a of open) {
      const requestId = requestIdOf(a)
      if (!approvals.some((x) => x.requestId === requestId)) {
        approvals.push({
          id: `ap-${requestId}`,
          requestId,
          member: a.member_id ?? '',
          command: a.approval?.command,
          description: a.approval?.description,
          patternKey: a.approval?.pattern_key,
          jobs: a.approval?.jobs,
          fileDiff: a.approval?.file_diff,
          after: end,
          status: 'pending',
        })
      }
    }

    // A turn that's over has taken all the steps it's going to.
    let steps = l.steps
    for (const e of added) {
      const task = ENDS_TURN.has(e.kind) ? String(e.payload.task_id ?? '') : ''
      if (steps[task]?.some((t) => t.status === 'running')) steps = { ...steps, [task]: steps[task].map(settle) }
    }

    return {
      room: homed(state.room, hermesOfRoom(id)),
      driver,
      events,
      cursor: end,
      steps,
      loaded: true,
      ...(!l.loaded && { opening: true }),
      missing: false,
      outgoing,
      streams,
      approvals,
      aliases,
      trail,
      // Hermes has wound down (or never answered): stopping is over.
      stopping: driver?.working && l.stopping && Date.now() - l.stopping < 15_000 ? l.stopping : undefined,
    }
  })
  const live = get(id)
  if (live) markSeenIfVisible(id, live)
}

const requestIdOf = (a: PendingAction) => String(a.request_id ?? a.approval?.request_id ?? a.task_id)
const settle = (t: ToolItem): ToolItem =>
  t.status === 'running' ? { ...t, status: 'done', endedAt: t.endedAt ?? Date.now() } : t

function markSeenIfVisible(id: string, live: Live) {
  if (watchers.has(id) && document.visibilityState === 'visible') markSeen(id, live.cursor)
}

// ── Listening in on members' turns ──────────────────────────────────────────
// Once an agent has spoken in a room, its copy of the room is an ordinary
// Hermes chat; attaching to it streams that agent's words as they're written.

/** Hermes's live id for a member's copy → which room and member it is. */
const runtimes = new Map<string, { room: string; member: string }>()
const listening = new Map<string, number>()
/** Permission requests that reached this connection directly, by request id. */
const held = new Map<string, ServerRequest>()

async function listenIn(id: string) {
  const room = get(id)?.room
  if (!room) return
  const attached = new Set([...runtimes.values()].filter((r) => r.room === id).map((r) => r.member))
  await Promise.all(
    room.members
      // A guest's copy of the room is on its own Hermes: its words come by the log.
      .filter((m) => !isGuest(m) && !gone(m) && !attached.has(m.member_id))
      .map(async (m) => {
        const key = `${id}/${m.member_id}`
        if (Date.now() - (listening.get(key) ?? 0) < 1500) return
        listening.set(key, Date.now())
        try {
          const title = `Group: ${id}`
          type Row = { id: string; resolved_id?: string; title?: string; source?: string }
          const list = await rpc<{ sessions: Row[] }>('session.list', {
            profile: m.profile,
            title,
            include_hidden: true,
            limit: 5,
          })
          const row = list.sessions.find((s) => s.title === title)
          if (!row) return
          type Resume = { session_id: string; running?: boolean; inflight?: { assistant?: string } }
          // Permission requests it re-delivers wait until we know whose they are.
          const { res, held: waiting } = await resumeHolding(() =>
            rpc<Resume>('session.resume', {
              session_id: row.resolved_id || row.id,
              profile: m.profile,
              omit_messages: true,
              // Resuming rebuilds the agent with this as its surface; keep the
              // room's own, or Hermes would fall back to its terminal's.
              ...(row.source ? { source: row.source } : {}),
            }, undefined, hermesOf(m.profile)),
            hermesOf(m.profile),
          )
          runtimes.set(res.session_id, { room: id, member: m.member_id })
          waiting.forEach(onServerRequest)
          // Arrived mid-sentence: show what's been said so far.
          const partial = res.running ? res.inflight?.assistant?.trim() : ''
          if (partial) updateStream(id, m.member_id, (s) => ({ text: s.text || partial }))
        } catch {
          // Not there yet, or gone; the log still tells the story.
        }
      }),
  )
}

function updateStream(id: string, member: string, fn: (s: Stream) => Partial<Stream>) {
  patch(id, (l) => {
    const current = l.streams[member] ?? {
      id: uid(`live-${member}`),
      member,
      text: '',
      tools: [],
      startedAt: Date.now(),
      after: null,
      done: false,
    }
    return { streams: { ...l.streams, [member]: { ...current, ...fn(current) } } }
  })
}

type P = Record<string, unknown>

function onEvent(ev: GatewayEvent) {
  const runtime = (ev as { session_id?: string }).session_id ?? ''
  if (ev.type === 'session.reclaimed') {
    runtimes.delete(String((ev as { payload?: P }).payload?.session_id ?? ''))
    return
  }
  if (ev.type === 'approval.cancelled') return cancelApprovals(((ev as { payload?: P }).payload ?? {}) as P)
  const who = runtimes.get(runtime)
  if (!who) return
  const { room, member } = who
  const payload = ((ev as { payload?: P }).payload ?? {}) as P
  const text = typeof payload.text === 'string' ? payload.text : ''

  switch (ev.type) {
    case 'message.start':
      // A fresh turn. A finished one still waiting on the log steps aside.
      patch(room, (l) => {
        const prev = l.streams[member]
        if (!prev || !prev.done) return
        const streams = { ...l.streams, [`${member}#${prev.id}`]: prev }
        delete streams[member]
        return { streams }
      })
      updateStream(room, member, () => ({}))
      void poll(room)
      return
    case 'message.delta':
      return updateStream(room, member, (s) => ({ text: s.text ? s.text + text : text.trimStart(), done: false }))
    case 'tool.start': {
      const name = String(payload.name ?? 'tool')
      const label = toolLabel(name, payload.args, typeof payload.context === 'string' ? payload.context : undefined)
      return updateStream(room, member, (s) => ({
        tools: [
          ...s.tools,
          {
            kind: 'tool',
            id: `tool-${String(payload.tool_id ?? uid('x'))}`,
            name,
            label: label.label,
            detail: label.detail,
            app: label.app,
            page: label.page,
            status: 'running',
            startedAt: Date.now(),
          },
        ],
      }))
    }
    case 'tool.complete': {
      const key = `tool-${String(payload.tool_id ?? '')}`
      const result = payload.result as P | undefined
      const failed = Boolean(result && (result.status === 'blocked' || result.exit_code === -1 || result.error))
      return updateStream(room, member, (s) => ({
        tools: s.tools.map((t) =>
          t.id === key ? { ...t, status: failed ? 'error' : 'done', endedAt: Date.now() } : t,
        ),
      }))
    }
    case 'request.cancel': {
      // Hermes withdrew a permission request (timed out, or answered elsewhere).
      const srq = String(payload.id ?? '')
      const entry = [...held].find(([, req]) => req.id === srq)
      if (!entry) return
      held.delete(entry[0])
      return patch(room, (l) => ({
        approvals: l.approvals.filter((a) => a.requestId !== entry[0] || a.status !== 'pending'),
      }))
    }
    case 'message.complete':
      updateStream(room, member, (s) => ({
        text: finalWords(s.text, text),
        tools: s.tools.map(settle),
        done: true,
      }))
      fastUntil.set(room, Date.now() + 3000)
      void poll(room)
      return
  }
}

/**
 * Hermes dropped waiting approvals (a turn stopped, or a member's copy of the
 * room let go) and treated them as a no. Named by their own ids,
 * which is how rooms keep them; none named means all of that member's.
 */
function cancelApprovals(payload: P) {
  const named = Array.isArray(payload.request_ids) ? payload.request_ids.map(String) : []
  const who = runtimes.get(String(payload.session_id ?? ''))
  if (!named.length && !who) return
  for (const id of named) held.delete(id)
  const dropped = (a: Approval) =>
    a.status === 'pending' && (named.length ? named.includes(a.requestId) : a.member === who!.member)
  for (const room of who ? [who.room] : [...watchers.keys()]) {
    if (!get(room)?.approvals.some(dropped)) continue
    if (!named.length) for (const a of get(room)!.approvals) if (dropped(a)) held.delete(a.requestId)
    patch(room, (l) => ({ approvals: l.approvals.filter((a) => !dropped(a)) }))
  }
}

/** A request you've answered, unless you've pressed Stop since. */
const meant = (room: string, requestId: string) =>
  get(room)?.approvals.find((a) => a.requestId === requestId && a.choice && !a.stopped)
/** What an agent's copy of the room is told. A yes to several routines says which ones. */
const answerOf = ({ choice, kept }: Approval) => ({ choice, ...(kept && { include: keeping(kept) }) })

/** Permission requests from an agent's copy of a room land here, not in a chat. */
function onServerRequest(req: ServerRequest) {
  if (req.method !== 'approval') return false
  const params = req.params as P
  const who = runtimes.get(String(params.session_id ?? ''))
  if (!who) return false
  const requestId = String(params.request_id ?? req.id)
  // Answered here, and asked again: the answer didn't get there. It goes again.
  const answered = meant(who.room, requestId)
  if (answered) {
    req.respond(answerOf(answered))
    return true
  }
  held.set(requestId, req)
  patch(who.room, (l) => {
    if (l.approvals.some((a) => a.requestId === requestId)) return
    return {
      approvals: [
        ...l.approvals,
        {
          id: `ap-${requestId}`,
          requestId,
          member: who.member,
          command: typeof params.command === 'string' ? params.command : undefined,
          description: typeof params.description === 'string' ? params.description : undefined,
          patternKey: typeof params.pattern_key === 'string' ? params.pattern_key : undefined,
          payment: params.payment,
          jobs: params.jobs,
          fileDiff: params.file_diff,
          after: l.cursor,
          status: 'pending',
        },
      ],
    }
  })
  return true
}

// ── Steps, from each agent's copy of the room ───────────────────────────────

/** How often a working agent's copy is read for its steps: about as often as the log. */
const STEPS_EVERY = 700
/** Reads that fail this many times running are given up on, so a copy that can't be read isn't asked for ever. */
const GIVE_UP = 3
/** The longest a group waits to open for its agents' steps: past that, its words show and the steps follow. */
const OPEN_WAIT = 1500

// Per room and member ("<room>/<member>").
/** How far through the log their turns have been read whole. */
const readTo = new Map<string, number>()
/** The turn they were last seen on: a long one's start may be further back than a quick read goes. */
const onTurn = new Map<string, string>()
const reading = new Set<string>()
const readAt = new Map<string, number>()
const failures = new Map<string, number>()

/**
 * Reads each member's steps from their copy of the room: the turn they're on,
 * while they work on it, and the whole of each turn once their words are in.
 * Settles once the reads it starts are shown.
 */
function followSteps(id: string): Promise<unknown> {
  const live = get(id)
  if (!live?.room || !live.loaded) return Promise.resolve()
  const reads: Promise<void>[] = []
  const working = new Set(
    (live.driver?.member_activity ?? []).filter((a) => a.status === 'running').map((a) => a.member_id),
  )
  for (const m of live.room.members) {
    // A guest works on its own Hermes, and its steps stay there.
    if (isGuest(m) || gone(m)) continue
    const key = `${id}/${m.member_id}`
    if (reading.has(key)) continue
    // Their turns that are over (said, or failed) and haven't been read whole.
    const over = live.events.filter(
      (e) =>
        (e.kind === 'message.member' || e.kind === 'turn.failed') &&
        memberOf(e) === m.member_id &&
        e.seq > (readTo.get(key) ?? 0),
    )
    const wanted = [...new Set(over.map((e) => String(e.payload.task_id ?? '')).filter(Boolean))]
    const now = working.has(m.member_id) && Date.now() - (readAt.get(key) ?? 0) >= STEPS_EVERY
    if (!wanted.length && !now) continue
    const to = over.at(-1)?.seq
    const done = () => to !== undefined && readTo.set(key, Math.max(readTo.get(key) ?? 0, to))
    reading.add(key)
    readAt.set(key, Date.now())
    const looked = readTurns(
      id,
      m.profile,
      wanted.length ? { wanted } : { before: onTurn.get(key), page: 30, most: 300 },
    )
      .then((turns) => {
        failures.delete(key)
        done()
        if (!turns?.length) return
        onTurn.set(key, turns.at(-1)!.task)
        showSteps(id, m.member_id, turns, working.has(m.member_id))
      })
      .catch(() => {
        const n = (failures.get(key) ?? 0) + 1
        failures.set(key, n)
        if (n >= GIVE_UP) {
          failures.delete(key)
          done()
        }
      })
      .finally(() => reading.delete(key))
    reads.push(looked)
  }
  return Promise.all(reads)
}

/** The same steps as before, give or take new objects: kept as they were, so nothing redraws. */
const sameSteps = (a: ToolItem[] | undefined, b: ToolItem[]) =>
  a?.length === b.length &&
  a.every((t, i) => t.id === b[i].id && t.status === b[i].status && t.label === b[i].label && t.took === b[i].took)

function showSteps(id: string, member: string, turns: CopyTurn[], working: boolean) {
  patch(id, (l) => {
    const over = (task: string) => l.events.some((e) => ENDS_TURN.has(e.kind) && e.payload.task_id === task)
    let steps = l.steps
    for (const t of turns) {
      const all = t.whole ? t.steps : joinSteps(steps[t.task], t.steps)
      const now = over(t.task) ? all.map(settle) : all
      if (!sameSteps(steps[t.task], now)) steps = { ...steps, [t.task]: now }
    }
    // The turn they're on, while they're on it: there as it goes, the way a reply being written is.
    const on = turns.at(-1)!
    let streams = l.streams
    if (working && !over(on.task) && steps[on.task]?.length) {
      const was = streams[member]
      streams = { ...streams }
      // Theirs from a turn before this one (not in the log yet) steps aside.
      if (was?.task && was.task !== on.task) {
        streams[`${member}#${was.id}`] = { ...was, done: true }
        delete streams[member]
      }
      const s = streams[member]
      const tools = joinSteps(s?.tools, steps[on.task])
      if (s?.task === on.task && sameSteps(s.tools, tools)) streams = l.streams
      else
        streams[member] = s
          ? { ...s, task: on.task, tools }
          : {
              id: uid(`live-${member}`),
              member,
              text: '',
              tools,
              startedAt: Date.now(),
              after: null,
              done: false,
              task: on.task,
            }
    }
    if (steps === l.steps && streams === l.streams) return
    return { steps, streams }
  })
}

/** A room is gone: so is what was known of its copies. */
function forgetSteps(id: string) {
  forgetCopies(id)
  for (const map of [readTo, onTurn, readAt, failures])
    for (const key of map.keys()) if (key.startsWith(`${id}/`)) map.delete(key)
}

let wired = false
let summaryTimer: ReturnType<typeof setTimeout> | undefined

function wire() {
  if (wired) return
  wired = true
  gateway.onEvent(onEvent)
  gateway.onRequest(onServerRequest)
  // Room turns ripple out as "chats changed"; refresh the roster lines gently.
  gateway.onEvent((ev) => {
    if (ev.type !== 'sessions.changed') return
    clearTimeout(summaryTimer)
    summaryTimer = setTimeout(() => qc?.invalidateQueries({ queryKey: SUMMARIES }), 700)
  })
  // A new connection has no attachments; listen in again and catch up.
  // Words written while we were away are lost to the stream, so half-heard
  // turns step aside: listening in again picks up a reply still going, and the
  // log (read fresh, right away) tells the rest.
  gateway.onState((state, hermes) => {
    if (state !== 'open') return
    // Only that Hermes's groups: the others' sockets never dropped.
    const here = (room: string) => !several() || hermesOfRoom(room) === hermes
    for (const [runtime, who] of runtimes) if (here(who.room)) runtimes.delete(runtime)
    listening.clear()
    for (const id of watchers.keys()) {
      if (!here(id)) continue
      patch(id, (l) => ({ streams: Object.fromEntries(Object.entries(l.streams).filter(([, s]) => s.done)) }))
      fastUntil.set(id, Date.now() + 3000)
      void poll(id)
    }
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    for (const id of watchers.keys()) void poll(id)
  })
}

// ── Actions ─────────────────────────────────────────────────────────────────

function seats(id: string) {
  return get(id)?.room?.members ?? qc?.getQueryData<WireRoom[]>(LIST)?.find((r) => r.room_id === id)?.members ?? []
}

function wireMembers(id: string) {
  return seats(id).map((m) => ({ id: m.member_id, name: displayName(m), handle: m.handle, gone: gone(m) }))
}

/** Hermes keeps old seats for the conversation. An unaddressed message would call them too. */
function addressed(id: string, text: string) {
  const all = wireMembers(id)
  const here = all.filter((m) => !m.gone)
  if (here.length === all.length) return toHandles(text, here)
  if (!here.length) throw Object.assign(new Error('empty'), { said: 'No agents are left in this group.' })
  const everyone = here.map((m) => '@' + m.handle).join(' ')
  const mentions = mentionRanges(text, all)
  if (!mentions.length) return (everyone + ' ' + text).trim()
  for (const { start, end, member } of mentions.reverse()) {
    if (member?.gone) throw Object.assign(new Error('gone'), { said: `${member.name} is no longer in this group.` })
    text = text.slice(0, start) + (member ? '@' + member.handle : everyone) + text.slice(end)
  }
  return text
}

/** Names as the person knows them (agents may have been renamed since). */
function displayName(m: WireMember) {
  const agents = qc?.getQueryData<Agent[]>(['agents'])
  return toMember(m, agents).name
}

/** Say something to the group, with any photos and files. "@Name" asks just them. */
export async function sendToGroup(id: string, text: string, files: File[] = []) {
  const body = text.trim()
  if (!body && !files.length) return
  const eventId = `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  const hermes = hermesOfRoom(id)
  const out: Outgoing = {
    hermes,
    valid: stillOn(hermes),
    id: `out-${eventId}`,
    eventId,
    text: body,
    wire: body,
    ...(files.length ? { files, sent: [], unnamed: leavesNamesOut(hermes) } : {}),
    at: Date.now(),
  }
  patch(id, (l) => ({ outgoing: [...l.outgoing, out], stopping: undefined }))
  fastUntil.set(id, Date.now() + 6000)
  await deliver(id, out)
}

// Signing in again takes the page away (carry.ts): what was on its way to a group goes once it's back.
carries<Omit<Outgoing, 'valid' | 'unnamed'> & { group: string }>('group-messages', {
  take: () =>
    Object.entries(useGroupLive.getState().rooms).flatMap(([group, live]) =>
      live.outgoing.flatMap(({ valid, unnamed: _, ...out }) => (out.stored || !valid() ? [] : [{ ...out, group }])),
    ),
  bring: async (messages) => {
    // Whose it is, and who's in it, for a group that isn't on screen.
    await qc?.ensureQueryData({ queryKey: LIST, queryFn: fetchRooms }).catch(() => {})
    for (const { group, ...message } of messages) {
      const { hermes } = message
      const out: Outgoing = { ...message, valid: stillOn(hermes), ...(message.files && { unnamed: leavesNamesOut(hermes) }) }
      if (!get(group)) useGroupLive.setState((s) => ({ rooms: { ...s.rooms, [group]: blank() } }))
      // (One Hermes turned down says so still. One the connection failed gets the try it was waiting for.)
      const again = typeof out.failed !== 'string'
      patch(group, (l) => ({ outgoing: [...l.outgoing, again ? { ...out, failed: false } : out] }))
      if (again) void deliver(group, out)
    }
  },
})

/** Each photo or file up to the group, then the words that name them. Run again, it sends only what didn't get there. */
async function deliver(id: string, out: Outgoing) {
  const pending = () => get(id)?.outgoing.find(o => o.id === out.id)
  const valid = () => out.valid() && !!pending()
  if (!valid()) return
  try {
    const files = out.files ?? []
    const budget = photoBudget(files)
    for (const [i, file] of files.entries()) {
      if (pending()?.sent?.[i]) continue
      const taken = await uploadToGroup(id, `${out.eventId}-${i}`, file, budget, out.hermes, valid).catch((error) => {
        throw Object.assign(new Error('upload'), { said: uploadError(error, file.name) })
      })
      if (!valid()) return
      // What you sent shows from here from now on, never fetched back from Hermes.
      keepFile(taken, file)
      patch(id, (l) => ({
        outgoing: l.outgoing.map((o) => (o.id === out.id ? { ...o, sent: Object.assign([...(o.sent ?? [])], { [i]: taken }) } : o)),
      }))
    }
    const unnamed = await out.unnamed
    const sent = pending()?.sent?.filter((f) => !!f) ?? []
    if (!valid() || sent.length !== files.length) return
    // Check just before sending, including after an upload or a retry.
    const words = addressed(id, out.text)
    const wire = unnamed ? withFileNames(words, sent) : words
    if (wire !== out.wire) patch(id, (l) => ({ outgoing: l.outgoing.map((o) => o.id === out.id ? { ...o, wire } : o) }))
    const res = await rpc<{ event?: { event_id?: string } }>('groups.send', {
      room_id: id,
      event_id: out.eventId,
      payload: { text: wire, thread_id: THREAD, ...(sent.length ? { attachments: sent } : {}) },
    }, undefined, out.hermes, valid)
    if (!valid()) return
    const stored = res.event?.event_id
    patch(id, (l) => {
      // A quick poll may already have brought it in.
      if (!l.outgoing.some((o) => o.id === out.id)) return
      return {
        outgoing: l.events.some((e) => e.event_id === stored)
          ? l.outgoing.filter((o) => o.id !== out.id)
          : l.outgoing.map((o) => (o.id === out.id ? { ...o, stored, failed: false } : o)),
        aliases: stored ? { ...l.aliases, [stored]: out.id } : l.aliases,
      }
    })
  } catch (error) {
    if (!valid()) return
    const said = (error as { said?: string }).said
    patch(id, (l) => ({ outgoing: l.outgoing.map((o) => (o.id === out.id ? { ...o, failed: said ?? true } : o)) }))
  }
  void poll(id)
}

/** Stop whoever is talking, and everyone queued after them. */
export async function stopGroup(id: string) {
  patch(id, (l) => ({
    stopping: Date.now(),
    streams: Object.fromEntries(
      Object.entries(l.streams).map(([k, s]) => [k, { ...s, done: true, tools: s.tools.map(settle) }]),
    ),
    approvals: l.approvals.map((a) => (a.choice ? { ...a, stopped: true } : a)),
  }))
  await untilThere(hermesOfRoom(id), () => rpc('groups.stop', { room_id: id })).catch(() => {})
  fastUntil.set(id, Date.now() + 3000)
  void poll(id)
}

/** Answer an agent's permission request. Rooms only offer "this once" or "no". Resolves false when it still waits. */
export async function approveInGroup(id: string, requestId: string, choice: ApprovalChoice, kept?: number[]) {
  const answer = choice === 'deny' ? 'deny' : 'once'
  // A yes to several routines says which ones, and only the agent's own copy of the room takes that.
  if (kept && !held.has(requestId)) await listenIn(id)
  const asked = held.get(requestId)
  // (Where the dashboard has the chats it can't be reached: the group itself is in Hermes's gateway.)
  if (kept && !asked) return false
  patch(id, (l) => ({
    approvals: l.approvals.map((a) =>
      a.requestId === requestId ? { ...a, status: answer === 'deny' ? 'denied' : 'approved', choice: answer, kept } : a,
    ),
  }))
  const action = get(id)?.driver?.pending_actions?.find((a) => a.kind === 'approval' && requestIdOf(a) === requestId)
  if (action && !kept) {
    await untilThere(hermesOfRoom(id), async () =>
      meant(id, requestId) && rpc('groups.approve', {
        room_id: id,
        member_id: action.member_id,
        task_id: action.task_id,
        execution_generation: action.execution_generation,
        choice: answer,
        request_id: action.request_id ?? action.approval?.request_id,
      }),
    ).catch(() => {})
  }
  const answered = meant(id, requestId)
  if (answered) asked?.respond(answerOf(answered))
  held.delete(requestId)
  void poll(id)
  return true
}

/** Try again: a message that didn't send, or a turn Hermes couldn't finish. */
export async function retryGroup(id: string) {
  const live = get(id)
  if (!live) return
  const failed = live.outgoing.filter((o) => o.failed)
  for (const out of failed) {
    patch(id, (l) => ({ outgoing: l.outgoing.map((o) => (o.id === out.id ? { ...o, failed: false } : o)) }))
    await deliver(id, out)
  }
  const deferred = putAside(live)
  if (deferred) {
    // Hermes can refuse to pick a put-aside turn back up (after a restart,
    // say); then ask again, in the same words.
    const ok = await rpc('groups.retry', { room_id: id, task_id: deferred.task }).then(
      () => true,
      () => false,
    )
    if (!ok) return sendToGroup(id, toNames(deferred.text, wireMembers(id)))
  }
  fastUntil.set(id, Date.now() + 4000)
  void poll(id)
}

/** The latest message's turn that Hermes put aside, if it's still waiting for a retry. */
function putAside(live: Live) {
  const asked = live.events.findLastIndex((e) => e.kind === 'message.user')
  const ev = live.events.findLast((e, i) => i > asked && e.kind === 'turn.deferred')
  const task = ev && String(ev.payload.task_id ?? '')
  if (!ev || !live.driver?.pending_actions?.some((a) => a.kind === 'retry' && a.task_id === task)) return
  return { task: task!, member: memberOf(ev), text: asked < 0 ? '' : wordsOf(live.events[asked]) }
}

// ── Photos and files ────────────────────────────────────────────────────────

/** Each picture's preview, made once. */
const previews = new WeakMap<File, string>()
const previewOf = (file: File) => {
  let url = previews.get(file)
  if (!url) previews.set(file, (url = URL.createObjectURL(file)))
  return url
}

/** Pictures you sent, by what the group calls them: shown from memory while the page is open. */
const shown = new Map<string, string>()

/** A photo just taken by the group: the one you sent stays the one shown. */
function keepFile(taken: RoomFile, file: File) {
  if (taken.kind === 'image') shown.set(taken.attachment_id, previewOf(file))
}

/** A message on its way: its photos from here, its files as cards until they're up. */
function goingOut(file: File, sent: RoomFile | undefined): UserAttachment {
  // Once Hermes has it, it's what Hermes took it as (a "photo" that isn't one goes as a file).
  return (sent ? sent.kind === 'image' : isPhoto(file))
    ? { kind: 'image', name: sent?.name ?? (file.name || 'Image'), url: previewOf(file) }
    : { kind: 'file', name: sent?.name ?? (file.name || 'File'), size: sent?.size ?? file.size, sending: !sent }
}

/** A sent message's photos and files, read from the group (the same list each time the log is drawn). */
const logged = new Map<string, UserAttachment[]>()
function filesOf(room: string, ev: RoomEvent): UserAttachment[] | undefined {
  const list = ev.payload.attachments
  if (!Array.isArray(list) || !list.length) return undefined
  const k = `${room}|${ev.event_id}`
  let made = logged.get(k)
  if (!made) {
    made = (list as RoomFile[]).map((f) => {
      const ref = { room, event: ev.event_id, attachment: f.attachment_id }
      return f.kind === 'image'
        ? { kind: 'image', name: f.name, url: shown.get(f.attachment_id), room: ref }
        : { kind: 'file', name: f.name, size: f.size, room: ref }
    })
    logged.set(k, made)
  }
  return made
}

/** Whether the log's message carries the same files as one on its way (none, for words alone). */
function sameFiles(e: RoomEvent, o: Outgoing) {
  const named = Array.isArray(e.payload.attachments) ? (e.payload.attachments as RoomFile[]) : []
  return named.map((f) => f.attachment_id).join() === (o.sent ?? []).flatMap((f) => (f ? [f.attachment_id] : [])).join()
}

// ── From the log to the screen ──────────────────────────────────────────────

const SETTLES = new Set(['turn.settled', 'turn.failed', 'turn.cancelled'])

/**
 * Who Hermes will hand the floor to next, when we can tell from the log alone:
 * whoever was asked (everyone, if nobody was named), then whoever another
 * agent pulled in, in roster order.
 */
function predictNext(
  events: RoomEvent[],
  members: GroupMember[],
  pendingText?: string,
  /** Turns we watched finish that the log hasn't caught up with. */
  finished: string[] = [],
): string | undefined {
  let tail: RoomEvent[]
  let text: string
  if (pendingText !== undefined) {
    tail = []
    finished = []
    text = pendingText
  } else {
    const at = events.findLastIndex((e) => e.kind === 'message.user')
    if (at < 0) return
    tail = events.slice(at + 1)
    text = String(events[at].payload.text ?? '')
  }
  if (tail.some((e) => TERMINAL.has(e.kind))) return
  const roster = members.map((m) => ({ id: m.id, name: m.name, handle: m.handle }))
  const asked = mentionedIds(text, roster)
  let responders = new Set(asked.length ? asked : roster.map((m) => m.id))
  const unlogged = new Set(finished)
  for (let round = 0; round < 4; round++) {
    const settled = new Set(
      tail.filter((e) => SETTLES.has(e.kind) && Number(e.payload.round_index ?? 0) === round).map(memberOf),
    )
    // A finished turn belongs to the earliest round that still expects them.
    for (const m of responders) {
      if (!settled.has(m) && unlogged.delete(m)) settled.add(m)
    }
    const order = [...roster.slice(round % roster.length), ...roster.slice(0, round % roster.length)]
    const next = order.find((m) => responders.has(m.id) && !settled.has(m.id))
    if (next) return next.id
    // Next round: whoever this round's speakers pulled in.
    const spoken = tail.filter((e) => e.kind === 'message.member' && Number(e.payload.round_index ?? 0) === round)
    responders = new Set(
      spoken.flatMap((e) => mentionedIds(String(e.payload.text ?? ''), roster).filter((m) => m !== memberOf(e))),
    )
    if (!responders.size) return
  }
}

type View = {
  items: ChatItem[]
  working: boolean
  /** Stop was pressed; the round is winding down. */
  stopping: boolean
  active?: GroupActivity
}

// Faces stay the same objects from render to render, so a settled turn
// compares equal and only the one being written re-renders.
const faces = new WeakMap<GroupMember, Speaker>()
const strangers = new Map<string, GroupMember>()

function castOf(members: GroupMember[], former: GroupMember[] = []) {
  // Older messages still name everyone. Only the current members get a turn.
  const history = [...members, ...former]
  const byId = new Map(history.map((m) => [m.id, m]))
  const roster = history.map((m) => ({ id: m.id, name: m.name, handle: m.handle }))
  const speaker = (id: string): GroupMember => {
    let m = byId.get(id) ?? strangers.get(id)
    if (!m) strangers.set(id, (m = { id, key: id, profile: id, handle: id, name: titleCase(id), hue: hueFor(id), role: '' }))
    return m
  }
  const say = (m: GroupMember): Speaker => {
    let s = faces.get(m)
    if (!s) faces.set(m, (s = { id: m.key, name: m.name, hue: m.hue }))
    return s
  }
  const approvalItem = (a: Approval): ChatItem => {
    const who = speaker(a.member)
    const text = approvalText({
      who: who.name,
      command: a.command,
      description: a.description,
      patternKeys: a.patternKey ? [a.patternKey] : [],
      payment: a.payment,
      jobs: a.jobs,
      fileDiff: a.fileDiff,
    })
    return {
      kind: 'approval',
      id: a.id,
      requestId: a.requestId,
      ...text,
      // A room answers for one turn at a time: no "always".
      choices: ['once', 'deny'],
      status: a.status,
      choice: a.choice,
      kept: a.kept,
      speaker: say(who),
    }
  }
  return { members, roster, speaker, say, approvalItem }
}
type Cast = ReturnType<typeof castOf>

/** Finished turns the log already shows (the safety net for a missed handover). */
const loggedReplies = (events: RoomEvent[]) =>
  new Set(
    events
      .filter((e) => e.kind === 'message.member')
      .map((e) => `${memberOf(e)}\u0000${String(e.payload.text ?? '').trim()}`),
  )

/** Turns being written, or written and not yet in the log, oldest first. */
const liveStreams = (streams: Record<string, Stream>, logged: Set<string>) =>
  Object.values(streams)
    .filter(
      (s) => !s.done || ((visibleText(s.text) || s.tools.length) && !logged.has(`${s.member}\u0000${s.text.trim()}`)),
    )
    .sort((a, b) => a.startedAt - b.startedAt)

/** The log as a conversation. Changes only when the log does, never per word. */
function presentLog(
  room: string,
  { events, aliases, trail, steps, approvals }: Pick<Live, 'events' | 'aliases' | 'trail' | 'steps' | 'approvals'>,
  cast: Cast,
  /** Members with a turn on screen: their requests sit with it instead. */
  speaking: string,
): ChatItem[] {
  const { roster, speaker, say, approvalItem } = cast
  const streaming = new Set(speaking.split(','))
  const key = (eventId: string) => aliases[eventId] ?? eventId
  // A turn's steps: as its agent's copy keeps them, or else as they were seen live.
  const stepsOf = (ev: RoomEvent) => {
    const kept = steps[String(ev.payload.task_id ?? '')]
    return kept?.length ? kept : (trail[ev.event_id] ?? [])
  }
  // An answered request sits with the reply it was part of; otherwise where it arrived.
  const withReply = new Map<string, Approval[]>()
  const placed: Approval[] = []
  for (const a of approvals.filter((a) => !streaming.has(a.member)).sort((a, b) => a.after - b.after)) {
    const reply = events.find((e) => e.kind === 'message.member' && e.seq > a.after && memberOf(e) === a.member)
    if (reply) withReply.set(reply.event_id, [...(withReply.get(reply.event_id) ?? []), a])
    else placed.push(a)
  }

  const items: ChatItem[] = []
  let p = 0
  for (const ev of events) {
    while (p < placed.length && placed[p].after < ev.seq) items.push(approvalItem(placed[p++]))
    const at = ev.created_at * 1000
    switch (ev.kind) {
      case 'message.user': {
        const attachments = filesOf(room, ev)
        items.push({
          kind: 'user',
          id: key(ev.event_id),
          text: toNames(wordsOf(ev), roster),
          ...(attachments && { attachments }),
          at,
        })
        break
      }
      case 'message.member': {
        const who = speaker(memberOf(ev))
        for (const t of stepsOf(ev)) items.push({ ...t, speaker: say(who) })
        for (const a of withReply.get(ev.event_id) ?? []) items.push(approvalItem(a))
        const text = visibleText(String(ev.payload.text ?? ''))
        if (text)
          items.push({
            kind: 'assistant',
            id: key(ev.event_id),
            text: toNames(text, roster),
            streaming: false,
            at,
            speaker: say(who),
          })
        break
      }
      case 'turn.failed': {
        const who = speaker(memberOf(ev))
        const raw = String(ev.payload.error ?? '')
        const late = ev.payload.reason_code === 'turn_deadline_exceeded'
        // An empty line opens the member's section so the note sits under their name.
        items.push({ kind: 'assistant', id: `${ev.event_id}-who`, text: '', streaming: false, at, speaker: say(who) })
        // What they got done before it went wrong.
        for (const t of stepsOf(ev)) items.push({ ...t, speaker: say(who) })
        items.push({
          kind: 'error',
          id: ev.event_id,
          message: late
            ? `${who.name} took too long to reply.`
            : `${who.name} couldn’t reply. ${raw ? friendlyError(raw) : ''}`.trim(),
        })
        break
      }
      case 'room.stop_requested':
        items.push({ kind: 'notice', id: ev.event_id, text: 'Stopped' })
        break
      case 'room.renamed':
        items.push({ kind: 'notice', id: ev.event_id, text: `Group renamed “${String(ev.payload.name ?? '')}”` })
        break
    }
  }
  while (p < placed.length) items.push(approvalItem(placed[p++]))
  return items
}

/** The log's conversation plus what's happening now: sends, turns being written, who's next. */
function present(live: Live, cast: Cast, streams: Stream[], history: ChatItem[]): View {
  const { members, roster, speaker, say, approvalItem } = cast
  const items = [...history]

  for (const o of live.outgoing) {
    const attachments = o.files?.map((file, i) => goingOut(file, o.sent?.[i]))
    items.push({ kind: 'user', id: o.id, text: o.text, ...(attachments && { attachments }), at: o.at, pending: !o.stored })
    if (o.failed)
      items.push({
        kind: 'error',
        id: `${o.id}-err`,
        message: typeof o.failed === 'string' ? o.failed : 'Couldn’t send that. Check your connection and try again.',
        retryable: true,
      })
  }

  let active: GroupActivity | undefined
  for (const s of streams) {
    const who = speaker(s.member)
    const text = visibleText(s.text, !s.done)
    for (const t of s.tools) items.push({ ...t, speaker: say(who) })
    if (text)
      items.push({
        kind: 'assistant',
        id: `${s.id}-a`,
        text: toNames(text, roster),
        streaming: !s.done,
        at: s.startedAt,
        speaker: say(who),
      })
    else if (!s.tools.length)
      items.push({
        kind: 'thinking',
        id: `${s.id}-t`,
        text: '',
        streaming: true,
        startedAt: s.startedAt,
        speaker: say(who),
      })
    for (const a of live.approvals.filter((a) => a.member === s.member)) items.push(approvalItem(a))
    if (!s.done) {
      const running = s.tools.findLast((t) => t.status === 'running')
      active = running
        ? { member: who, phase: 'working', label: running.label }
        : { member: who, phase: text ? 'replying' : 'thinking' }
    }
  }

  const pendingOut = live.outgoing.find((o) => !o.failed)
  const working = Boolean(live.driver?.working || pendingOut || streams.some((s) => !s.done))

  // A turn Hermes put aside (it hit a snag) waits for a retry: offer one.
  // A turn Hermes put aside (it hit a snag) waits for a retry: offer one.
  const deferred = working ? undefined : putAside(live)
  if (deferred)
    items.push({
      kind: 'error',
      id: `retry-${deferred.task}`,
      message: `${speaker(deferred.member).name} couldn’t reply just now.`,
      retryable: true,
    })
  // Stop answers at once: nobody has the floor, nobody is up next.
  const stopping = Boolean(live.stopping) && !pendingOut
  if (stopping) return { items, working, stopping, active: undefined }

  const waiting = live.approvals.find((a) => a.status === 'pending')
  if (waiting) active = { member: speaker(waiting.member), phase: 'waiting' }

  // Between turns, or before we can hear anyone: say who's up next if we know.
  if (!active && working) {
    const pendingText = pendingOut?.wire
    const next = predictNext(
      live.events,
      members,
      pendingText,
      streams.filter((s) => s.done).map((s) => s.member),
    )
    if (next) {
      const who = speaker(next)
      active = { member: who, phase: 'thinking' }
      items.push({
        kind: 'thinking',
        id: `next-${next}`,
        text: '',
        streaming: true,
        // Since the floor last changed hands (steady, so the row stays put).
        startedAt: pendingOut?.at ?? (live.events.at(-1)?.created_at ?? 0) * 1000,
        speaker: say(who),
      })
    }
  }

  return { items, working, stopping, active }
}

/** Items equal to last time's are last time's, so memoised rows skip re-rendering. */
function keep(prev: ChatItem[], next: ChatItem[]) {
  if (!prev.length) return next
  const before = new Map(prev.map((i) => [i.id, i]))
  return next.map((item) => {
    const old = before.get(item.id)
    if (!old || old.kind !== item.kind) return item
    const a = old as Record<string, unknown>
    const b = item as Record<string, unknown>
    const keys = Object.keys(b)
    return keys.length === Object.keys(a).length && keys.every((k) => a[k] === b[k]) ? old : item
  })
}

// ── Hooks ───────────────────────────────────────────────────────────────────

export type GroupView = {
  group?: Group
  items: ChatItem[]
  /** First load finished. */
  loaded: boolean
  /** The group was deleted (or never existed). */
  missing: boolean
  /** A round is running: someone is (or is about to be) talking. */
  working: boolean
  /** Who has the floor, and what they're doing. */
  active?: GroupActivity
  /** Stop was pressed and the round is winding down. */
  stopping: boolean
}

const QUIET: View = { items: [], working: false, stopping: false }
const NONE: RoomEvent[] = []

/** One group, live. Polls while mounted; streams replies when it can. */
export function useGroup(id: string): GroupView {
  bind(useQueryClient())
  useEffect(() => watch(id), [id])
  const live = useGroupLive((s) => s.rooms[id])
  const people = useAgents()
  const agents = people.data
  const listed = useQuery({ queryKey: LIST, queryFn: fetchRooms, staleTime: 5_000 }).data?.find((r) => r.room_id === id)
  const room = live?.room ?? listed
  // Faces wait for the agents, so nobody shows up in a stand-in colour first.
  const ready = Boolean(agents) || people.isError

  const group = useMemo(() => (room && ready ? toGroup(room, agents, people) : undefined), [room, agents, ready, people.isSuccess, people.dataUpdatedAt])
  const cast = useMemo(() => castOf(group?.members ?? [], group?.former), [group])

  // Streamed words change `streams` alone; everything the log says is worked
  // out again only when the log (or a permission request) moves.
  const events = live?.events ?? NONE
  const logged = useMemo(() => loggedReplies(events), [events])
  const streams = useMemo(() => (live ? liveStreams(live.streams, logged) : []), [live?.streams, logged])
  const speaking = [...new Set(streams.map((s) => s.member))].join()
  const { aliases, trail, steps, approvals } = live ?? {}
  const history = useMemo(
    () =>
      aliases && trail && steps && approvals
        ? presentLog(id, { events, aliases, trail, steps, approvals }, cast, speaking)
        : [],
    [id, events, aliases, trail, steps, approvals, cast, speaking],
  )
  const view = useMemo(() => (live ? present(live, cast, streams, history) : QUIET), [live, cast, streams, history])
  const kept = useRef<ChatItem[]>([])
  const items = useMemo(() => (kept.current = keep(kept.current, view.items)), [view.items])

  return {
    group,
    items,
    // A group the list says is brand new needs no wait to show its welcome.
    loaded:
      ready && ((Boolean(live?.loaded) && !live?.opening) || (listed?.latest_seq === 0 && !live?.outgoing.length)),
    missing: Boolean(live?.missing),
    working: view.working,
    stopping: view.stopping,
    active: view.active,
  }
}

// ── Roster summaries ────────────────────────────────────────────────────────

const tails = new Map<string, { seq: number; events: RoomEvent[] }>()

async function fetchTail(room: WireRoom) {
  const seq = room.latest_seq ?? 0
  const cached = tails.get(room.room_id)
  if (cached?.seq === seq) return cached.events
  const valid = stillOn(hermesOfRoom(room.room_id))
  const res = await rpc<LogResult>('groups.log', {
    room_id: room.room_id,
    since_seq: Math.max(0, seq - 16),
    limit: 16,
  }).catch(() => null)
  if (!valid()) throw new Error('The server changed.')
  if (!res) return cached?.events ?? []
  tails.set(room.room_id, { seq, events: res.events })
  return res.events
}

/** How each chat opened; it never changes, so it's read once. */
const heads = new Map<string, string>()
const opening = (events: RoomEvent[]) =>
  events.filter((e) => e.kind === 'message.user').map(wordsOf).find((words) => words.trim()) ?? ''

async function fetchHead(room: WireRoom, tail: RoomEvent[]) {
  const valid = stillOn(hermesOfRoom(room.room_id))
  const known = heads.get(room.room_id)
  if (known) return known
  // A short log's tail is all of it.
  const whole = (tail[0]?.seq ?? 1) <= 1
  const events = whole
    ? tail
    : ((await rpc<LogResult>('groups.log', { room_id: room.room_id, since_seq: 0, limit: 16 }).catch(() => null))
        ?.events ?? [])
  if (!valid()) throw new Error('The server changed.')
  const text = opening(events)
  if (text) heads.set(room.room_id, text)
  return text
}

onForgetKeptFor(server => {
  const rooms = { ...useGroupLive.getState().rooms }
  for (const id of new Set([...Object.keys(rooms), ...heads.keys(), ...tails.keys()])) {
    if (hermesOfRoom(id) !== server) continue
    stopWatching(id)
    again.delete(id)
    heads.delete(id)
    tails.delete(id)
    forgetSteps(id)
    delete rooms[id]
  }
  useGroupLive.setState({ rooms })
})

/** A chat as the lists show it. */
export function summarize(
  room: WireRoom,
  events: RoomEvent[],
  agents: Agent[] | undefined,
  working?: boolean,
  head = '',
  roster?: Roster,
): GroupSummary {
  const group = toGroup(room, agents, roster)
  const history = [...group.members, ...(group.former ?? [])]
  const seen = seenMap()[room.room_id]
  const lastMember = events.findLast((e) => e.kind === 'message.member')
  const said = events.findLast((e) => e.kind !== 'room.renamed')
  const renamed = events.some((e) => e.kind === 'room.renamed')
  return {
    id: group.id,
    name: group.name,
    // A guest by its server too, so it's never taken for an agent of yours, or another server's, with the same name.
    memberIds: group.members.map((m) => m.key),
    // Two groups with the same name stay separate even if the same people are left in them.
    ...(group.former && { originalMemberIds: room.members.map(memberKey) }),
    memberHues: group.members.map((m) => m.hue),
    memberNames: group.members.map((m) => m.name),
    // When something was last said or done. A new name isn't that (Hermes stamps the room
    // with it), or renaming a group would shuffle its chats.
    lastActivityAt: said ? said.created_at * 1000 : renamed ? group.createdAt : group.updatedAt,
    live: working ?? liveFromLog(events),
    lastLine: lastLine(events, history),
    unread: Boolean(lastMember && lastMember.seq > (seen ?? 0) && !watchers.has(room.room_id)),
    createdAt: group.createdAt,
    title: plain(toNames(head || opening(events), history)).slice(0, 80),
  }
}

/**
 * Every group as a roster row: name, faces, last line, whether a round is
 * running, and unread. Most recent first.
 */
export function useGroupSummaries() {
  bind(useQueryClient())
  const people = useAgents()
  const agents = people.data
  const q = useQuery({
    queryKey: SUMMARIES,
    queryFn: async () => {
      const valid = sameServers()
      const rooms = await fetchRooms()
      if (!valid()) throw new Error('The server changed.')
      qc?.setQueryData(LIST, rooms)
      return Promise.all(
        rooms.map(async (room) => {
          const events = await fetchTail(room)
          return { room, events, head: await fetchHead(room, events) }
        }),
      )
    },
    staleTime: 2_000,
    refetchInterval: (query) => (query.state.data?.some((r) => liveFromLog(r.events)) ? 3_000 : 20_000),
  })
  // The open group knows better than the tail of its log. (Re-render on its
  // progress, not on every streamed word.)
  const pulse = useGroupLive((s) =>
    Object.entries(s.rooms)
      .map(([id, l]) => `${id}:${l.cursor}:${l.room?.name}:${isBusy(l) ? 1 : 0}`)
      .join('|'),
  )
  const data = useMemo(
    () =>
      q.data
        ?.map(({ room, events, head }) => {
          const live = useGroupLive.getState().rooms[room.room_id]
          const own = live?.loaded && !live.missing ? live : undefined
          return summarize(
            own?.room ?? room,
            own ? own.events.slice(-16) : events,
            agents,
            own ? isBusy(own) : undefined,
            head || (own ? opening(own.events) : ''),
            people,
          )
        })
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q.data, pulse, agents, people.dataUpdatedAt, people.isSuccess],
  )
  // (Only what's read of it: taking the whole query would draw every screen that lists groups again each time it asks.)
  return { data, isPending: q.isPending, dataUpdatedAt: q.dataUpdatedAt }
}

/** Every chat with the group this one belongs to, newest first (just this one until the list arrives). */
export function useGroupChats(id: string): GroupSummary[] {
  const { data } = useGroupSummaries()
  return useMemo(() => foldGroups(data ?? []).find((t) => t.chats.some((c) => c.id === id))?.chats ?? [], [data, id])
}
