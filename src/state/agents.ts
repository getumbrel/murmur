// Agents are Hermes profiles. The main profile ("default") is the person's
// first agent and is called Hermes unless they rename it.
//
// What Murmur adds on top lives where Hermes Desktop's Bot Mode keeps it, so
// both apps see the same agent: the name and colour in the profile's
// ui_meta['hermes-bots'] ({title, color}), the exact hue in ui_meta.murmur,
// the role in the profile description, the personality in SOUL.md.

import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api } from '@/hermes/rest'
import { useEffect, useMemo } from 'react'
import { gateway, openSoon, rpc, type GatewayEvent } from '@/hermes/gateway'
import { ensureAgentTimezone, madeHere } from '@/state/timezone'
import { forgetInheritedMail } from '@/state/mail'
import { hideDesktopToolsets } from '@/state/toolsets'
import { ensureUmbrelContext } from '@/state/umbrel-context'
import { ensureUmbrelMcp } from '@/state/umbrel-mcp'
import { shareServicesWith } from '@/state/shared-services'
import { hexHue, hueFor } from '@/lib/hues'
import { personalityPrompt, type Personality } from '@/features/agents/agent-editor'
import { parseUserMessage, splitQuotes } from '@/features/media/parse'
import type { Speaker } from '@/features/chat/types'
import { agentIdOn, firstHermes, hermesIds, hermesOf, profileOf } from '@/hermes/instance'
import { everyHermes, keepOn, keptByAgent, keptOn } from '@/hermes/kept'
import { forgetMoves, listProfiles } from '@/hermes/compat'
import { isQuietExcerpt, isRunBrief, resultLine, runTitle } from '@shared/routines.ts'
import { agentName, botTitle } from '@shared/agents.ts'
import { chatOfRoutine, fetchRunResult, knowRun, runOf } from '@/state/routines'
import { withReply } from '@/features/home/newest'
import type { Part } from '@/features/home/windows'
import { onChatMoment, refreshActivity } from '@/state/status'
import { rosterDetails, type RosterDetails } from '@/hermes/roster'
import { askRead, readOrder, readsFor } from '@/state/seen'
import { tellTabs } from './tabs'
import { forgetSaid } from '@/state/said'
import { agentListed, agentRemoved, collectChats, deletedChats, forgetKeptAgent, onForgetKeptFor, rosterRevision, serverGeneration, stillOn } from '@/state/kept'
import { forgetChats } from '@/state/chats'
import { forgetAgentPlaces } from '@/lib/restore'
import { atAddress } from './connection'

type LastSession = {
  id: string
  pinned?: boolean
  resolved_id?: string
  title?: string
  preview?: string
  started_at?: number
  last_active?: number
  message_count?: number
  source?: string
  /** One of a routine's runs (Murmur's note, from `runOf`), and that routine. */
  run?: boolean
  routineId?: string
  /** The chat that run's routine reports to, where what it found is. */
  reportsTo?: string
}

export type Profile = {
  name: string
  is_default: boolean
  model?: string | null
  provider?: string | null
  description?: string
  display_name?: string
  /** REST only: ui_meta['hermes-bots'].title. */
  bot_title?: string
  role?: string | null
  /** profiles.list only. */
  ui_meta?: Record<string, unknown> | null
  /**
   * profiles.list only: how many times each ui_meta record has been written,
   * so a write can refuse to land on one that changed since it was read. A
   * Hermes too old to check leaves it out.
   */
  ui_meta_revisions?: Record<string, number> | null
  last_session?: LastSession | null
  /** profiles.list only: the agent's hidden "Bot Chat" (Hermes Desktop's main chat). */
  canonical_session?: LastSession | null
}

export type Agent = {
  /**
   * Its Hermes profile's name on the first Hermes ("default", "atlas"); on any
   * other, that Hermes's id too ("k3f9~atlas"). `hermesOf(id)` is where it lives.
   */
  id: string
  name: string
  hue: number
  role: string
  /** Its Hermes's main agent. With several Hermes there are several; the first Hermes's leads the roster. */
  isDefault: boolean
  model?: string
  provider?: string
  /**
   * The newest chat, for the roster (the main chat counts, though Hermes hides
   * it). A routine's run counts only when it had something to say.
   */
  lastChat?: {
    id: string
    title: string
    at: number
    main?: boolean
    /** What a routine found, on a line of its own. */
    routine?: boolean
    routineId?: string
    /** What a routine found, in the chat it reports to (`id`). */
    reported?: boolean
  }
  /** When the main chat last moved (Hermes hides it from the lists that say so). */
  mainChatAt?: number
  mainChatId?: string
  mainChatPinned?: boolean
  /** Bot Mode's presentation record, kept so edits merge instead of clobbering. */
  botMeta?: Record<string, unknown>
  /** The template it was made from (ui_meta.murmur.template), for its chat starters. */
  template?: string
  /** Murmur's own record (ui_meta.murmur), kept so edits merge instead of clobbering. */
  murmurMeta?: Record<string, unknown>
  /** The main agent's sections and their order (ui_meta['murmur-sections'], src/state/sections.ts). */
  sectionsMeta?: unknown
  /** The main agent's pinned models (ui_meta['murmur-pinned-models'], src/features/model/pins.ts). */
  pinsMeta?: unknown
  /** Each ui_meta record's revision (Profile.ui_meta_revisions); none on an older Hermes. */
  metaRevisions?: Record<string, number>
}

// ── Hues ────────────────────────────────────────────────────────────────────

const hues = keptByAgent<number>('murmur:hues')

const storedHues = () => hues.all()

export const rememberHue = (id: string, hue: number) => hues.set(id, hue)

// What Murmur means to write to a new agent's ui_meta, kept until Hermes has
// it. Profiles can't carry ui_meta at birth, so a list read mid-create (or
// after the tab closed mid-create) would otherwise show a slug and a stranger's
// colour. The next list read finishes the job.
const looks = keptByAgent<Record<string, unknown>>('murmur:pending-look')

const pendingLooks = () => looks.all()

const setPendingLook = (id: string, meta?: Record<string, unknown>) => looks.set(id, meta)

/** The orb's own colour (oklch 0.66 0.17 h) as hex, for Bot Mode's `color`. */
export function hueHex(hue: number): string {
  const h = (hue * Math.PI) / 180
  const L = 0.66, A = 0.17 * Math.cos(h), B = 0.17 * Math.sin(h)
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  return `#${rgb
    .map((c) => {
      const v = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
      return Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')
    })
    .join('')}`
}

// ── Reading ─────────────────────────────────────────────────────────────────

const record = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/**
 * One line a person would write: no `@file:` paths, `MEDIA:` tags or injected
 * context. Hermes titles chats from the expanded prompt, so titles need it too.
 */
const VOICE_NOTE = '[Note: this message is a delegation'

export function readable(raw: string | null | undefined, { files = true } = {}) {
  // Hermes names a chat started on a call after the note it adds for the model, when it can't reach
  // the model to name it properly. That's nobody's title: the chat goes by your words instead.
  // Nor is a routine's brief to the agent, which opens a run carried on in a chat of its own.
  if (!raw || raw.startsWith(VOICE_NOTE) || isRunBrief(raw)) return ''
  const { text: whole, attachments } = parseUserMessage(raw)
  // A message that answers parts of a reply goes by what was written under them (or the first passage, sent by itself).
  const { quotes, text: under } = splitQuotes(whole)
  const text = under || quotes[0] || ''
  const line = text
    .replace(/MEDIA:\s*(`[^`\n]+`|"[^"\n]+"|\S+)/g, (_, path: string) => fileName(path))
    .split('\n')
    .find((l) => l.trim())
  return line?.trim() || (files && attachments[0]?.name) || ''
}

const fileName = (path: string) => path.replace(/^[`"']|[`"']$/g, '').split(/[\\/]/).pop() || path

/** An agent from a profile as `listProfiles` gives it: its `name` is the agent's id. */
export function toAgent(p: Profile, hues = storedHues(), pending = pendingLooks()): Agent {
  const meta = { ...pending[p.name], ...p.ui_meta }
  const bots = record(meta['hermes-bots'])
  const murmur = record(meta.murmur)
  // What Hermes calls it: its name and default colour come from that, wherever it lives.
  const plain = profileOf(p.name)
  const title = botTitle({ ...p, name: plain, ui_meta: meta })
  const name = agentName({ ...p, name: plain, ui_meta: meta })
  // Bot Mode writes "Title — description"; the role is what follows.
  const description = text(p.description)
  const role = title && description.startsWith(`${title} — `) ? description.slice(title.length + 3) : description
  return {
    id: p.name,
    name,
    hue: (typeof murmur?.hue === 'number' ? murmur.hue : undefined) ?? hexHue(bots?.color) ?? hues[p.name] ?? (p.is_default ? 278 : hueFor(plain)),
    role,
    isDefault: p.is_default,
    model: p.model ?? undefined,
    provider: p.provider ?? undefined,
    lastChat: newestChat(p),
    mainChatId: p.canonical_session && (p.canonical_session.message_count ?? 1) > 0
      ? p.canonical_session.resolved_id || p.canonical_session.id : undefined,
    mainChatAt: p.canonical_session?.id ? activeAt(p.canonical_session) || undefined : undefined,
    mainChatPinned: p.canonical_session?.pinned,
    botMeta: bots,
    template: text(murmur?.template) || undefined,
    murmurMeta: murmur,
    sectionsMeta: meta['murmur-sections'],
    pinsMeta: meta['murmur-pinned-models'],
    metaRevisions: record(p.ui_meta_revisions) as Record<string, number> | undefined,
  }
}

const activeAt = (s: LastSession) => (s.last_active || s.started_at || 0) * 1000

/** Hermes's newest listed chat, or the hidden main chat if that moved more recently. */
function newestChat(p: Profile): Agent['lastChat'] {
  const last = p.last_session?.id && !quietRun(p.last_session) ? p.last_session : undefined
  const main = p.canonical_session?.id && (p.canonical_session.message_count ?? 1) > 0 ? p.canonical_session : undefined
  if (main && (!last || activeAt(main) >= activeAt(last))) {
    // Its title is always "Bot Chat"; what was last said reads better.
    return { id: main.resolved_id || main.id, title: readable(main.preview) || MAIN_CHAT, at: activeAt(main), main: true }
  }
  if (!last) return undefined
  if (last.run) {
    // What the routine found, under its name: in the chat it reports to, or on its own.
    const name = runTitle(last.title ?? '') || 'Routine'
    const title = [name, resultLine(last.preview ?? '', name)].filter(Boolean).join(' · ')
    if (last.reportsTo) return { id: last.reportsTo, title, at: activeAt(last), reported: true }
    return { id: last.id, title, at: activeAt(last), routine: true, routineId: last.routineId }
  }
  return { id: last.id, title: readable(last.title, { files: false }) || readable(last.preview) || 'New chat', at: activeAt(last) }
}

/**
 * A routine's run that had nothing to report, or is still going: its latest
 * words are then Hermes's brief, which opens "[IMPORTANT: …" (cut short here).
 */
const quietRun = (s: LastSession) =>
  !!s.run && (!s.preview || s.preview.startsWith('[IMPORTANT:') || isRunBrief(s.preview) || isQuietExcerpt(s.preview))

/**
 * Whether Hermes's newest chat is one of a routine's runs (asked once per
 * chat). A run with nothing to say gives way to the newest chat that did say
 * something: a conversation, or a run with a result. Each run is read once.
 * So does a chat nothing's been said in yet: the Hermes Agent dashboard's Chat
 * page starts one each time it's opened, and one Murmur just started is still
 * on its way (it's in its own chat screen till then).
 */
export async function placeLastChats<P extends Profile>(profiles: P[], details?: RosterDetails): Promise<P[]> {
  return Promise.all(
    profiles.map(async (p) => {
      if (!p.last_session?.id) return p
      const blank = p.last_session.message_count === 0
      const last = blank ? p.last_session : { ...p.last_session, run: Boolean(await runOf(p.name, p.last_session.id, details).catch(() => null)) }
      if (!blank && !quietRun(last)) return { ...p, last_session: await reported(p.name, last, details) }
      try {
        const res = await api.get<{ sessions?: LastSession[] }>(
          `/api/sessions?profile=${encodeURIComponent(p.name)}&limit=8&order=recent&min_messages=1`,
        )
        for (const row of res.sessions ?? []) {
          // Only Hermes's scheduler makes chats from "cron".
          if (row.source !== 'cron') return { ...p, last_session: row }
          const said = await runSaid(p.name, row)
          if (said) return { ...p, last_session: await reported(p.name, { ...row, run: true, preview: said }, details) }
        }
        return { ...p, last_session: null }
      } catch {
        return { ...p, last_session: last }
      }
    }),
  )
}

/** A run whose routine reports to a chat stands for that chat. */
async function reported(profile: string, s: LastSession, details?: RosterDetails): Promise<LastSession> {
  if (!s.run) return s
  const run = await runOf(profile, s.id, details).catch(() => null)
  const chat = await chatOfRoutine(profile, run?.routineId).catch(() => undefined)
  return { ...s, routineId: run?.routineId, ...(chat && { reportsTo: chat }) }
}

const runWords = new Map<string, Promise<string>>()

/** What a run had to say: '' when nothing to report, or nothing yet. A run that moves is read again. */
function runSaid(profile: string, run: LastSession) {
  const key = `${serverGeneration(hermesOf(profile))}:${profile}:${run.id}@${run.last_active ?? 0}`
  let out = runWords.get(key)
  if (!out) {
    out = fetchRunResult(profile, run.id).then((r) => (r.quiet ? '' : r.text))
    out.catch(() => runWords.delete(key))
    runWords.set(key, out)
  }
  return out
}

export const speakerOf = (a: Agent): Speaker => ({ id: a.id, name: a.name, hue: a.hue })

// In development, builders' throwaway agents (murmur-test…) are hidden, except
// the ones whose names start with the prefix in localStorage['murmur:test-prefix'].
// Production builds never hide anyone, so a person's own "Murmur Test…" agent
// (slug murmur-test-…) can't vanish the moment it's made.
const TEST_PREFIX = 'murmur-test'
function devPrefix(): string {
  if (!import.meta.env.DEV) return ''
  try {
    return localStorage.getItem('murmur:test-prefix') ?? ''
  } catch {
    return ''
  }
}

export const agentsKey = ['agents'] as const

const place = (a: Agent) => Math.max(0, hermesIds().indexOf(hermesOf(a.id) ?? ''))

/**
 * The roster's order: main agents first (the first Hermes's leading, so "the
 * main agent" is always the first in the list), then everyone else alphabetically.
 */
const byRank = (a: Agent, b: Agent) =>
  Number(b.isDefault) - Number(a.isDefault) || (a.isDefault ? place(a) - place(b) : 0) || a.name.localeCompare(b.name) || place(a) - place(b)

/** The main agent: the first Hermes's (the one whose records hold what Murmur keeps for the whole roster). */
export const mainAgent = (agents: Agent[] | undefined) => agents?.find((a) => a.isDefault && hermesOf(a.id) === firstHermes())

/** The main agent of the Hermes `agentId` lives on. */
export const mainAgentFor = (agents: Agent[] | undefined, agentId: string) =>
  agents?.find((a) => a.isDefault && hermesOf(a.id) === hermesOf(agentId))

/** Agents still being made here, as they'll look: they join the roster when their creator says so. */
const hatching = new Map<string, Agent>()

// The roster as it last stood, so a cold open (a tapped notification, above all)
// shows it at once and catches up behind it. Reading it afresh means a look at
// every agent's newest chat, and at routines' quiet runs, before anything's drawn.
//
// It's in the cache from the start, so a change made before Hermes answers
// still lands (state/records.ts), but it has no time (dataUpdatedAt 0) till
// Hermes answers or a change here gives it one. Till then nothing says an
// agent's gone on its word, as it may be older than the agent, and nothing
// that writes to each agent acts on it, as it may name one that's gone
// (asTheyAre). Kept with the version that wrote it, as an Agent from an older
// Murmur may lack what this one needs. Signing out forgets it
// (state/connection.ts): it has names and chat titles in it.
const ROSTER_KEY = 'murmur:roster'

type Kept = { version: string; agents: Agent[] }
/** The Murmur keeping it (vite.config.ts; the contract suite builds without one). */
const VERSION = typeof __MURMUR_VERSION__ === 'string' ? __MURMUR_VERSION__ : ''

/** One Hermes's agents as last kept. Each Hermes keeps its own, under its plain profile names. */
function savedRoster(hermes: string | null) {
  const kept = keptOn<Kept>(ROSTER_KEY, hermes)
  if (kept?.version === VERSION && Array.isArray(kept.agents) && kept.agents.length) return kept
}

function keptOf(hermes: string | null): Agent[] | undefined {
  return savedRoster(hermes)?.agents.map((a) => {
    const id = agentIdOn(hermes, a.id)
    return { ...a, id, lastChat: a.lastChat && deletedChats(id)?.has(a.lastChat.id) ? undefined : a.lastChat }
  })
}

function keptRoster() {
  const all = everyHermes().flatMap((hermes) => keptOf(hermes) ?? [])
  return all.length ? all.sort(byRank) : undefined
}

function keepRoster(hermes: string | null, agents: Agent[]) {
  keepOn(ROSTER_KEY, hermes, { version: VERSION, agents: agents.map((a) => ({ ...a, id: profileOf(a.id) })) } satisfies Kept)
  return agents
}

/** Home and search can both start with the last chat in the saved roster. */
export function changeKeptName(agent: string, id: string, title?: string) {
  const hermes = hermesOf(agent)
  const kept = savedRoster(hermes)
  const profile = profileOf(agent)
  const owner = kept?.agents.find((a) => a.id === profile)
  if (owner?.lastChat?.id !== id) return
  owner.lastChat = title === undefined ? undefined : { ...owner.lastChat, title }
  keepOn(ROSTER_KEY, hermes, kept)
}

/** Forget one Hermes's kept agents (its agent was deleted here and mustn't come back from the kept list). */
const onHermes = (hermes: string | null) => (a: Agent) => hermesOf(a.id) === hermes

/** How long a Hermes gets to answer before the roster goes on without it (its agents as last kept). */
const AWAY_MS = 3500

/** One Hermes's agents, as it has them now. */
async function readRoster(hermes: string | null): Promise<Agent[]> {
  const valid = stillOn(hermes)
  const revision = rosterRevision(hermes)
  const details = rosterDetails(hermes, valid, readOrder)
  const listed = await listProfiles<Profile & { [key: string]: unknown }>({ include_sessions: true }, hermes, details)
  const profiles = await placeLastChats(listed, details)
  const hues = storedHues()
  const pending = pendingLooks()
  const prefix = devPrefix()
  for (const p of profiles) if (pending[p.name] && !hatching.has(p.name)) void finishLook(p, pending[p.name])
  const shown = profiles
    .filter((p) => !import.meta.env.DEV || !profileOf(p.name).startsWith(TEST_PREFIX) || (prefix && profileOf(p.name).startsWith(prefix)))
    .filter((p) => !hatching.has(p.name))
  const agents = shown.map((p) => toAgent(p, hues, pending))
  // A newest chat that looks new here may have been read on another device since.
  await askRead(
    agents.flatMap((a, i) => {
      const main = shown[i].canonical_session
      return [
        ...(a.lastChat ? [{ id: a.lastChat.id, at: a.lastChat.at, agent: a.id }] : []),
        ...(main?.id && a.mainChatAt ? [{ id: main.resolved_id || main.id, at: a.mainChatAt, agent: a.id }] : []),
      ]
    }),
    details,
  )
  if (!valid() || rosterRevision(hermes) !== revision) throw new Error('Roster changed')
  for (const agent of agents) {
    agentListed(agent.id, revision)
    if (agent.lastChat && deletedChats(agent.id)?.has(agent.lastChat.id)) agent.lastChat = undefined
  }
  return keepRoster(hermes, agents)
}

// A Hermes that couldn't be read keeps its place in the roster with the
// agents it last had, and is read again the moment it's back (useFreshAgents).
const unread = new Set<string | null>()

export const rosterQuery = {
  queryKey: agentsKey,
  initialData: keptRoster,
  // Stale from the start: shown now, and asked for now. Timeless till Hermes answers (above).
  initialDataUpdatedAt: 0,
  queryFn: async ({ client }: { client: QueryClient }) => {
    const all = everyHermes()
    // One Hermes: its answer, however long it takes, as it always was.
    if (all.length === 1) {
      const agents = await readRoster(all[0])
      unread.delete(all[0])
      return agents.sort(byRank)
    }
    // Several: each in its own time. One that's away doesn't hold up the rest.
    const before = client.getQueryData<Agent[]>(agentsKey)
    let failure: unknown
    const parts = await Promise.all(
      all.map(async (hermes) => {
        try {
          if (!(await openSoon(hermes, AWAY_MS))) throw new Error('Not connected to Hermes')
          const agents = await readRoster(hermes)
          unread.delete(hermes)
          return agents
        } catch (error) {
          failure = error
          unread.add(hermes)
          return before?.filter(onHermes(hermes)) ?? keptOf(hermes) ?? []
        }
      }),
    )
    // None of them answered: that's "can't reach Hermes", as with one.
    if (all.every((id) => unread.has(id)) && failure) throw failure
    return parts.flat().sort(byRank)
  },
  staleTime: 30_000,
}

export function useAgents() {
  return useQuery(rosterQuery)
}

export type Roster = { isSuccess: boolean; dataUpdatedAt: number; data: Agent[] | undefined }

/**
 * The roster once Hermes has answered, for anything that writes to each agent: undefined while it's only
 * the kept one. Of several Hermes, only the agents of those that answered.
 */
export const asTheyAre = (roster: Roster) => {
  if (!roster.isSuccess || roster.dataUpdatedAt <= 0) return undefined
  return unread.size ? roster.data?.filter((a) => !unread.has(hermesOf(a.id))) : roster.data
}

/** Whether Hermes has said `agentId` isn't among its agents (the kept roster can't: see above; nor can a Hermes that didn't answer). */
export const saysGone = (roster: Roster, agentId: string) =>
  agentRemoved(agentId) ||
  (roster.isSuccess && roster.dataUpdatedAt > 0 && !unread.has(hermesOf(agentId)) && !roster.data?.some((a) => a.id === agentId))

export function useAgentsAsTheyAre() {
  const roster = useAgents()
  return useMemo(() => asTheyAre(roster), [roster.data, roster.dataUpdatedAt, roster.isSuccess])
}

/** For an agent's pages: it's been deleted, Hermes says. */
export function useAgentGone(agentId: string) {
  return saysGone(useAgents(), agentId)
}

export function useAgent(id: string | undefined) {
  const { data } = useAgents()
  return data?.find((a) => a.id === id)
}

export function useInvalidateAgents() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: agentsKey })
}

onForgetKeptFor(server => forgetMoves(server))

let rosterClient: QueryClient | undefined

/** Latest chats move as they happen: Hermes says when any chat list changes. Mount once. */
export function useFreshAgents() {
  const qc = useQueryClient()
  useEffect(() => {
    rosterClient = qc
    let timer: ReturnType<typeof setTimeout> | undefined
    // Listen once for the whole roster. A read started before this reply cannot put the old chat back.
    const finished = onChatMoment(({ kind, chat }) => {
      if (kind !== 'finished') return
      void qc.cancelQueries({ queryKey: agentsKey, exact: true })
      qc.setQueryData<Agent[]>(agentsKey, (list) => list && withReply(list, chat))
      void qc.invalidateQueries({ queryKey: agentsKey })
    })
    const off = gateway.onEvent((ev) => {
      if (ev.type !== 'sessions.changed') return
      forgetMoves(ev.hermes ?? firstHermes(), (ev as GatewayEvent<'sessions.changed'>).payload)
      clearTimeout(timer)
      // After hearing who's mid-turn, so the roster holds a busy agent in place (state/status.ts).
      timer = setTimeout(() => refreshActivity(ev).then(() => qc.invalidateQueries({ queryKey: agentsKey })), 700)
    })
    // A Hermes the roster went on without is read the moment it's back.
    const offState = gateway.onState((state, hermes) => {
      if (state === 'open' && unread.has(hermes)) void qc.invalidateQueries({ queryKey: agentsKey })
    })
    return () => {
      finished()
      off()
      offState()
      rosterClient = undefined
      clearTimeout(timer)
    }
  }, [qc])
}

// ── Personality (SOUL.md) ───────────────────────────────────────────────────

const PRESETS: Personality[] = ['warm', 'concise', 'playful', 'thoughtful', 'direct']

/** The SOUL Murmur writes: who the agent is, what it's for, how it talks. */
export function composeSoul(name: string, role: string, personality: Personality, custom = '') {
  const focus = role.replace(/[.\s]+$/, '')
  const intro = `You are ${name}.${focus ? ` You help with ${/^[A-Z][a-z]/.test(focus) ? focus[0].toLowerCase() + focus.slice(1) : focus}.` : ''}`
  return [`# ${name}`, intro, personalityPrompt(personality, custom)].filter(Boolean).join('\n\n') + '\n'
}

/** Recover the editor's personality from a SOUL (ours, or anyone else's as custom). */
export function readSoul(soul: string): { personality: Personality; custom: string } {
  const preset = PRESETS.find((p) => soul.includes(personalityPrompt(p)))
  if (preset) return { personality: preset, custom: '' }
  // Drop the header Murmur writes; anything else is the person's own words.
  const body = soul.replace(/^# [^\n]*\n\nYou are [^\n]*\n\n/, '').trim()
  return { personality: 'custom', custom: body }
}

export async function fetchSoul(id: string) {
  const res = await api.get<{ content?: string }>(`/api/profiles/${encodeURIComponent(id)}/soul`)
  return res.content ?? ''
}

// ── Creating, editing, deleting ─────────────────────────────────────────────

const RESERVED = new Set(['hermes', 'default', 'test', 'tmp', 'root', 'sudo'])

/** A profile name from a display name: "Zoë's Helper" → "zoes-helper". */
export function slugFor(name: string, taken: Iterable<string>) {
  const used = new Set(taken)
  const base =
    devPrefix() +
    (name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'agent')
  let slug = base
  for (let n = 2; RESERVED.has(slug) || used.has(slug); n++) slug = `${base}-${n}`
  return slug
}

export type AgentInput = {
  name: string
  hue: number
  role: string
  /** Full SOUL.md; omitted on edits that didn't touch the personality. */
  soul?: string
  /** The template it starts from (see features/templates); kept on edits. */
  template?: string
}

const look = (input: AgentInput, botMeta?: Record<string, unknown>, murmurMeta?: Record<string, unknown>) => ({
  murmur: { ...murmurMeta, hue: input.hue, ...(input.template ? { template: input.template } : {}) },
  'hermes-bots': { imageKind: 'shape', created: Date.now(), ...botMeta, title: input.name, color: hueHex(input.hue) },
})

/** Write a look that didn't make it (the tab closed mid-create), once. */
const finishing = new Set<string>()
async function finishLook(p: Profile, meta: Record<string, unknown>) {
  if (finishing.has(p.name)) return
  if (record(p.ui_meta?.murmur)) return setPendingLook(p.name)
  finishing.add(p.name)
  try {
    // Only the records Hermes lacks: one it has was written since, on top of this look
    // (the agent filed on a section, say), and is newer than it.
    const missing = Object.fromEntries(Object.entries(meta).filter(([key]) => !record(p.ui_meta?.[key])))
    await rpc('profiles.configure', { name: p.name, ui_meta: missing })
    setPendingLook(p.name)
  } catch {
    // Try again on the next read.
  } finally {
    finishing.delete(p.name)
  }
}

/**
 * Create an agent and return its id. It shares the main agent's model accounts.
 * It stays out of the roster until `revealAgent(qc, id)`, so its arrival can be
 * staged; call that even if the caller doesn't stage anything.
 */
export async function createAgent(input: AgentInput, hermes: string | null = firstHermes()) {
  const profiles = await listProfiles<Profile>({}, hermes)
  // Its name on that Hermes, and so its id here.
  const id = agentIdOn(hermes, slugFor(input.name, profiles.map((p) => profileOf(p.name))))
  const meta = look(input)
  // Its look is known before Hermes knows the agent, so no read ever shows a slug.
  rememberHue(id, input.hue)
  setPendingLook(id, meta)
  // As Hermes will list it: Hermes starts a new agent on the main agent's model.
  const { model, provider } = profiles.find((p) => p.is_default) ?? {}
  hatching.set(id, toAgent({ name: id, is_default: false, description: input.role, ui_meta: meta, model, provider }))
  madeHere(id)
  try {
    // The socket twin of POST /api/profiles: unlike REST it also carries over
    // API keys, so the new agent can think straight away. From 1.0, Hermes
    // fetches its default plugins for the agent first, for up to two minutes:
    // an answer that's later still may have made it.
    await rpc('profiles.create', { name: id, description: input.role, soul: input.soul, share_auth: true }, 180_000, hermes).catch(
      async (e) => {
        if (!(await listProfiles<Profile>({}, hermes).catch(() => [])).some((p) => p.name === id)) throw e
      },
    )
  } catch (e) {
    hatching.delete(id)
    setPendingLook(id)
    throw e
  }
  // Set before Hermes's scheduler first reads it, so no restart is needed. It
  // can take Hermes a while and the agent doesn't need it to talk: no waiting.
  void ensureAgentTimezone(id, { restart: false }).catch(() => {})
  // Its chats from Murmur shouldn't reach for tools only Hermes Desktop can show.
  void hideDesktopToolsets(id).catch(() => {})
  // On an Umbrel, what the main agent knows about running there (Umbrel's Hermes only gives it to the main agent).
  void ensureUmbrelContext(id).catch(() => {})
  void ensureUmbrelMcp(id).catch(() => {})
  // Hermes copies the main agent's .env into a new agent, its email password included: not this agent's to keep.
  void forgetInheritedMail(id).catch(() => {})
  // Its keys came with that copy, but only the model server its first model is on: every other one too.
  void shareServicesWith(id).catch(() => {})
  await rpc('profiles.configure', { name: id, ui_meta: meta }).then(
    () => setPendingLook(id),
    () => {}, // Left pending: the next read retries it.
  )
  return id
}

/**
 * Let a just-made agent into the roster (see createAgent). It's there at once,
 * as Murmur made it: reading every agent from Hermes again can take seconds.
 * Then Hermes is read again, quietly, to settle it as Hermes has it.
 */
export async function revealAgent(qc: QueryClient, id: string) {
  const agent = hatching.get(id)
  if (!agent) return
  hatching.delete(id)
  agentListed(id)
  // A read already on its way began without it, and would take it out again.
  await qc.cancelQueries({ queryKey: agentsKey })
  qc.setQueryData<Agent[]>(agentsKey, (list) => list && [...list.filter((a) => a.id !== id), agent].sort(byRank))
  void qc.invalidateQueries({ queryKey: agentsKey })
}

export async function updateAgent(agent: Agent, input: AgentInput) {
  rememberHue(agent.id, input.hue)
  // The look goes on top of what the agent holds when it's saved, not when the editor opened:
  // Hermes Desktop, or Murmur on another device, may have filed it on a section since.
  await writeMeta(agent.id, agent, (now) => look(input, now.botMeta, now.murmurMeta), {
    rest: { description: input.role, ...(input.soul !== undefined ? { soul: input.soul } : {}) },
  })
}

/** An agent as Hermes holds it now (without its chats, which take longer to read). */
export async function readAgent(id: string) {
  const p = (await listProfiles<Profile>({ include_sessions: false }, hermesOf(id))).find((x) => x.name === id)
  return p && toAgent(p)
}

type Configured = {
  applied?: { ui_meta?: boolean; ui_meta_revisions?: Record<string, number>; ui_meta_conflicts?: Record<string, unknown> }
}

const TRIES = 3

/**
 * Write some of an agent's ui_meta records, as `make` builds them from the
 * agent. Each is a change to what's there, not a copy of what was last seen:
 * Hermes takes the write only if nobody else (Hermes Desktop, Murmur on another
 * device) has written those records since `agent` was read, and when somebody
 * has, the agent is read again (through `fresh`, which can fold it into what
 * the caller keeps) and `make` runs on top of theirs. An older Hermes keeps no
 * revisions and takes the write as it comes. `rest` (a description, a soul)
 * goes with the first try. Returns the records' new revisions.
 */
export async function writeMeta(
  id: string,
  agent: Agent | undefined,
  make: (agent: Agent) => Record<string, unknown>,
  {
    rest = {},
    fresh = (a) => a,
  }: { rest?: Record<string, unknown>; fresh?: (agent: Agent) => Agent | undefined } = {},
): Promise<Record<string, number> | undefined> {
  for (let tries = 1; agent; tries++) {
    const records = make(agent)
    const revisions = agent.metaRevisions
    const res = await rpc<Configured>('profiles.configure', {
      name: id,
      ...(tries === 1 && rest),
      ui_meta: records,
      ...(revisions && {
        ui_meta_expected_revisions: Object.fromEntries(Object.keys(records).map((key) => [key, revisions[key] ?? 0])),
      }),
    })
    if (res.applied?.ui_meta !== false) return res.applied?.ui_meta_revisions
    if (!res.applied.ui_meta_conflicts || tries === TRIES) throw new Error('Hermes didn’t save the change.')
    const now = await readAgent(id)
    agent = now && fresh(now)
  }
}

/** Remove an agent with its chats and memory. The main agent can't be deleted. */
export async function deleteAgent(agent: Agent, qc = rosterClient) {
  if (agent.isDefault) throw new Error('The main agent can’t be deleted.')
  const hermes = hermesOf(agent.id)
  const target = atAddress(hermes)
  const valid = stillOn(hermes)
  try {
    if (!valid()) throw new Error('Server changed')
    await closeOpenChats(agent.id, valid)
    if (!valid()) throw new Error('Server changed')
    await api.delete(`/api/profiles/${encodeURIComponent(agent.id)}`, undefined, target)
    if (!valid()) throw new Error('Server changed')
  } catch (cause) {
    // Hermes can stop listing an agent before it finishes removing its files.
    if (valid()) {
      tellTabs(agent.id, { kind: 'roster' })
      await qc?.invalidateQueries({ queryKey: agentsKey })
    }
    throw new Error('Hermes couldn’t finish removing this agent.', { cause })
  }
  await forgetAgent(agent.id, qc, true)
}

/** Only the tab that deleted the agent tells Murmur's server and clears the shared database. */
export function forgetAgent(id: string, qc: QueryClient | undefined, here = false, revision?: number) {
  const hermes = hermesOf(id)
  const ids = forgetChats((agent) => agent === id)
  const kept = savedRoster(hermes)
  const name = profileOf(id)
  if (kept) {
    const last = kept.agents.find((a) => a.id === name)?.lastChat
    if (last) ids.add(last.id)
    keepOn(ROSTER_KEY, hermes, { ...kept, agents: kept.agents.filter((a) => a.id !== name) })
  }
  forgetAgentPlaces(id, ids)
  for (const query of qc?.getQueryCache().getAll() ?? []) {
    if (query.queryKey[0] === 'home-pages' && query.queryKey[1] === hermes) {
      const listing = query.state.data as { parts: Part[] } | undefined
      for (const part of listing?.parts ?? []) {
        for (const row of part.page.sessions) if (row.profile === name) ids.add(row.id)
      }
    }
    if (query.queryKey[1] === id) collectChats(ids, query.queryKey, query.state.data)
  }
  const at = here ? rosterRevision(hermes) + 1 : revision
  const done = forgetKeptAgent(id, ids, here, at)
  if (here) tellTabs(id, { kind: 'agent-deleted', revision: at })
  forgetSaid(id, undefined, here)
  setPendingLook(id)
  hues.set(id, undefined)
  keptByAgent('murmur:telegram').set(id, undefined)
  if (qc) {
    void qc.cancelQueries({ queryKey: agentsKey })
    const roster = qc.getQueryState<Agent[]>(agentsKey)
    if (roster?.data) qc.setQueryData(agentsKey, roster.data.filter((a) => a.id !== id), {
      updatedAt: roster.status === 'success' ? roster.dataUpdatedAt : 0,
    })
    void qc.invalidateQueries({ queryKey: agentsKey })
    qc.removeQueries({ predicate: ({ queryKey: [kind, owner, individual] }) =>
      kind === 'home-pages' ? individual === id : owner === id })
    // The combined list can still hold that agent's pages, even after a new
    // agent takes the same name. Start it again from the first page.
    void qc.resetQueries({ queryKey: ['home-pages', hermes, null], exact: true })
    void qc.resetQueries({ queryKey: ['search'] })
  }
  return done
}

/** Closes the agent's chats that are open in Hermes, so none outlives it there: Hermes keeps a deleted
 *  agent's open chats, and refreshing them (reload.mcp, as connecting an app does) then fails for every
 *  agent. A Hermes that can't list them leaves them as they were. */
async function closeOpenChats(agent: string, valid: () => boolean) {
  const open = await rpc<{ sessions: { id: string }[] }>('session.active_list', { profile: agent }).catch(() => ({ sessions: [] }))
  if (!valid()) return
  await Promise.all(open.sessions.map((s) =>
    rpc('session.close', { session_id: s.id, profile: agent }, undefined, hermesOf(agent), valid).catch(() => {})))
}

// ── Chats per agent ─────────────────────────────────────────────────────────

export type ChatSummary = {
  id: string
  title: string
  /** Opening words or “New chat” while Hermes has no name for the list. */
  fallback?: boolean
  preview: string
  startedAt: number
  lastActive?: number
  messageCount: number
  source: string
  /** The agent's main chat (Hermes Desktop's "Bot Chat"). */
  main?: boolean
  /** The project it's in, as Hermes names it, and the folder it works in (state/projects.ts). */
  project?: string
  cwd?: string
}

/** Hermes Desktop keeps each agent's main conversation in a hidden chat with this exact title. */
export const BOT_CHAT = 'Bot Chat'
export const MAIN_CHAT = 'Main chat'

export type SessionRow = {
  id: string
  resolved_id?: string
  title?: string
  preview?: string
  started_at?: number
  last_active?: number | null
  message_count?: number
  source?: string
  /** How far it's been read, on any device (state/seen.ts). REST rows only. */
  last_read_at?: number | null
  project_id?: string | null
  cwd?: string | null
}

export function toSummary(s: SessionRow): ChatSummary {
  // Titles cut off mid-path name a fragment of a file; the preview reads better.
  const title = readable(s.title, { files: false })
  const preview = readable(s.preview)
  return {
    id: s.id,
    title: title || preview || 'New chat',
    ...(!title && { fallback: true }),
    preview,
    startedAt: (s.started_at ?? 0) * 1000,
    ...(s.last_active != null && { lastActive: s.last_active * 1000 }),
    messageCount: s.message_count ?? 0,
    source: s.source ?? '',
    ...(s.project_id && { project: s.project_id }),
    ...(s.cwd && { cwd: s.cwd }),
  }
}

/** Sources nobody talked in: routines' runs, and the plumbing `session.list` drops by itself. */
const NOT_CHATS = 'cron,kanban,tool,oneshot'

/**
 * A page of an agent's chats, most recently active first (Hermes gives up to
 * 100 at a time). Read over REST, where Hermes leaves routines' runs out
 * before it counts to the limit. `session.list` counts them and leaves
 * dropping them to us, so a routine that runs every minute would fill the
 * window by itself and an agent's chats would all go missing.
 *
 * Hermes adds any pinned chat the page missed, archived ones too; those stay
 * in Archived.
 */
export async function fetchChatPage(profile: string, limit: number, offset: number) {
  const reads = readsFor(profile)
  const res = await api.get<{ sessions?: (SessionRow & { archived?: boolean })[] }>(
    `/api/sessions?profile=${encodeURIComponent(profile)}&limit=${limit}&offset=${offset}&order=recent&min_messages=1&exclude_sources=${NOT_CHATS}`,
  )
  const rows = res.sessions ?? []
  reads(rows)
  return { rows: rows.filter(s => s.archived !== true), full: rows.length >= limit }
}

export async function fetchChatRows(profile: string, limit: number, offset = 0): Promise<SessionRow[]> {
  return (await fetchChatPage(profile, limit, offset)).rows
}

/**
 * An agent's chats, most recent first. Hermes hides the main chat that Hermes
 * Desktop keeps ("Bot Chat") from its lists, so it's looked up by title and
 * slotted in by recency; other hidden chats (group plumbing) stay out.
 */
export async function fetchAgentChats(profile: string, limit = 60): Promise<ChatSummary[]> {
  const [shown, all, main] = await Promise.all([
    fetchChatRows(profile, limit).then((sessions) => ({ sessions })),
    // Only for where the main chat sits: this list is in order of last activity.
    rpc<{ sessions: SessionRow[] }>('session.list', { profile, limit, include_hidden: true }).catch(() => ({ sessions: [] })),
    rpc<{ sessions: SessionRow[] }>('session.list', { profile, title: BOT_CHAT, include_hidden: true }).catch(() => ({ sessions: [] })),
  ])
  // These aren't routines' runs, so opening one needn't ask.
  for (const s of shown.sessions) if (s.source !== 'cron') knowRun(profile, s.id, null)
  const chats = shown.sessions.filter((s) => s.source !== 'cron' && (s.message_count ?? 0) > 0).map(toSummary)
  const row = main.sessions.find((s) => s.title === BOT_CHAT && (s.message_count ?? 0) > 0)
  if (!row) return chats
  const id = row.resolved_id || row.id
  const ids = new Set([row.id, id])
  const rest = chats.filter((c) => !ids.has(c.id))
  const order = all.sessions.map((s) => s.id)
  const at = order.findIndex((x) => ids.has(x))
  // Everything listed before it in activity order is newer; unknown means older than the window.
  const index = at < 0 ? rest.length : rest.filter((c) => order.indexOf(c.id) !== -1 && order.indexOf(c.id) < at).length
  const summary: ChatSummary = { ...toSummary({ ...row, id }), title: MAIN_CHAT, main: true }
  return [...rest.slice(0, index), summary, ...rest.slice(index)]
}

export function useAgentChats(profile: string | undefined) {
  return useQuery({
    queryKey: ['chats', profile],
    enabled: Boolean(profile),
    queryFn: () => fetchAgentChats(profile!),
    staleTime: 10_000,
  })
}

/** Where a chat came from, when it wasn't Murmur or the Hermes apps. */
export function sourceLabel(source: string) {
  const map: Record<string, string> = {
    telegram: 'Telegram',
    discord: 'Discord',
    slack: 'Slack',
    whatsapp: 'WhatsApp',
    signal: 'Signal',
    email: 'Email',
    sms: 'SMS',
    matrix: 'Matrix',
    routine: 'Routine',
  }
  return map[source.toLowerCase()]
}
