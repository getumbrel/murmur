// Routines: things an agent does on its own, on a schedule. They're Hermes's
// scheduled jobs (per agent), started from Hermes's built-in blueprints or
// from a plain request. Every run is a chat Hermes keeps; Murmur shows what
// came of it with its routine and leaves out runs with nothing to report.
// Among your chats, each routine is one line, its newest result, and a run
// you've replied in is a chat of its own.
//
// Results are delivered "locally" (saved only), which is what makes them show
// up here; Telegram is offered only when that agent has Telegram connected.
// One an agent set up in a chat reports in that chat (state/findings.ts).
//
// What Murmur notes on a routine (the template it came from, the chat it
// reports to, what its runs found) is kept by the agent, not on the routine:
// see shared/routines.ts.

import { useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useMemo, useRef } from 'react'
import { create } from 'zustand'
import { api, HermesError } from '@/hermes/rest'
import { listProfiles } from '@/hermes/compat'
import { background } from '@/hermes/background'
import type { RosterDetails } from '@/hermes/roster'
import { rpc } from '@/hermes/gateway'
import { hermesOf, profileOf } from '@/hermes/instance'
import { readsFor } from '@/state/seen'
import { serverGeneration } from '@/state/kept'
import { agentZone, ensureAgentTimezone } from '@/state/timezone'
import {
  dayPreset,
  hhmm,
  landsAt,
  nextOccurrence,
  parseSchedule,
  toSchedule,
  type RawSchedule,
  type When,
} from '@/features/routines/schedule'
import {
  failingOf,
  failureOf,
  findingsOf,
  isReply,
  noted,
  madeIn,
  reportsTo,
  ROUTINE_NOTES,
  routineIdOf,
  routineNotes,
  runTitle,
  withFindings,
  withNote,
  type Failing,
  type Finding,
  type Reporting,
  type RoutineNote,
  type RoutineNotes,
} from '@shared/routines.ts'
import type { Suggestion } from '@shared/routine-approval.ts'
import { isQuiet } from '@shared/silence.ts'
import { answer, type Suggesting } from '@/state/suggestions'

// ── Shapes ──────────────────────────────────────────────────────────────────

type RawJob = Reporting & {
  id: string
  name?: string
  prompt?: string
  enabled?: boolean
  state?: string
  schedule?: RawSchedule
  schedule_display?: string
  next_run_at?: string | null
  last_run_at?: string | null
  last_status?: string | null
  last_error?: string | null
  last_delivery_error?: string | null
  last_failure?: unknown
  failure_streak?: number
  deliver?: string
  created_at?: string
  /** The timezone Hermes works its schedule out in, when the routine has its own. */
  timezone?: string | null
  /** Where it was set up, as Hermes keeps it (madeIn). */
  origin?: unknown
}

export type Routine = {
  id: string
  agentId: string
  name: string
  /** What the agent is asked to do each time. */
  prompt: string
  /** On, and will run again. */
  enabled: boolean
  /** A one-off that already happened. */
  done: boolean
  when: When | null
  /** Hermes's own wording, for schedules Murmur can't put in words. */
  scheduleText: string
  nextAt?: number
  lastOk?: boolean
  /** 'local' (saved here) or 'telegram'. */
  deliver: string
  /** The template it came from: a blueprint key, 'custom' or 'custom-once'. Unknown for routines made elsewhere. */
  template?: string
  /** The request is the person's own words (not a template's instructions), so it's worth showing. */
  ownWords: boolean
  createdAt: number
  /** The chat it reports to: the one it was set up in, when it isn't sent elsewhere. */
  chat?: string
  /** The chat Hermes says it was set up in, seen by a person or not (madeIn). */
  from?: string
  /** Murmur has noted the chat it was set up in (reporting there or not). */
  noted: boolean
  /** Its agent suggested it, and was then told that nothing was saved: your yes came late. */
  late?: boolean
  /** Its runs that found something, as kept on it, newest first (only for one that reports to a chat). */
  findings: Finding[]
  /** When the newest run read for findings started: none up to then needs reading again. */
  findingsRead: number
  /** Its newest run failed. */
  failing?: Failing
  /** The timezone of its own that Hermes keeps its schedule in, if any. */
  zone?: string
}

export type BlueprintField = {
  name: string
  type: 'time' | 'enum' | 'text' | 'weekdays'
  label: string
  default?: string
  options: string[]
  optional?: boolean
  help?: string
}

export type Blueprint = {
  key: string
  title: string
  description: string
  category: string
  fields: BlueprintField[]
  /** Cron template, e.g. "{minute} {hour} * * 1-5". */
  schedule: string
  scheduleHuman: string
}

export type RoutineRun = {
  /** The run's chat id (open it like any chat). */
  id: string
  /** Unknown for some runs of a routine that's gone. */
  routineId?: string
  /** The routine's name, or the run's own title if the routine is gone. */
  routineName: string
  pinned?: boolean
  at: number
  /** When it last moved: when it finished, or when you last replied in it. */
  lastAt: number
  /** Hermes closed it as a routine run. Until then it's going; opening it in a chat reopens it. */
  finished: boolean
  messageCount: number
}

export type JobRun = {
  id: string
  at: number
  endedAt?: number
  lastAt: number
  running: boolean
  messageCount: number
}

/** What came of a run: what the agent said last, whether that was "nothing to report", and whether you replied. */
export type RunResult = {
  text: string
  quiet: boolean
  replied: boolean
  /** It failed, and why (see failureOf): it has nothing to say. */
  failed?: string
}

// ── Reading ─────────────────────────────────────────────────────────────────

const p = (agentId: string) => `profile=${encodeURIComponent(agentId)}`
const job = (id: string, agentId: string, action = '') =>
  `/api/cron/jobs/${encodeURIComponent(id)}${action ? `/${action}` : ''}?${p(agentId)}`
const ms = (iso?: string | null) => {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isNaN(t) ? undefined : t
}

function toRoutine(j: RawJob, agentId: string): Routine {
  const done = j.state === 'completed'
  const template = (typeof j.murmur_template === 'string' && j.murmur_template) || undefined
  return {
    id: j.id,
    agentId,
    name: (j.name || j.prompt || 'Routine').trim(),
    prompt: (j.prompt ?? '').trim(),
    enabled: j.enabled !== false && j.state !== 'paused' && !done,
    done,
    when: parseSchedule(j.schedule),
    scheduleText: j.schedule?.display || j.schedule_display || '',
    nextAt: j.enabled === false ? undefined : ms(j.next_run_at),
    lastOk: j.last_status ? j.last_status === 'ok' : undefined,
    deliver: j.deliver || 'local',
    template,
    ownWords: !template || template === 'custom' || template === 'custom-once',
    createdAt: ms(j.created_at) ?? 0,
    chat: reportsTo(j),
    from: madeIn(j),
    noted: typeof j.murmur_chat === 'string' && j.murmur_chat !== '',
    late: j.murmur_late === true,
    findings: findingsOf(j),
    findingsRead: typeof j.murmur_read === 'number' ? j.murmur_read : 0,
    failing: failingOf(j),
    zone: j.timezone || undefined,
  }
}

// ── Murmur's notes ──────────────────────────────────────────────────────────

type Kept = { name: string; is_default: boolean; ui_meta?: Record<string, unknown> | null; ui_meta_revisions?: Record<string, number> | null }

/** What the agent holds right now: Murmur's notes on its routines, and the record's revision. */
async function keptBy(agentId: string) {
  const agent = (await listProfiles<Kept>({ include_sessions: false }, hermesOf(agentId))).find((x) => x.name === agentId)
  return { notes: routineNotes(agent?.ui_meta?.[ROUTINE_NOTES]), revision: agent?.ui_meta_revisions?.[ROUTINE_NOTES] ?? 0 }
}

/** What Murmur has noted on an agent's routines; nothing when the agent can't be read. */
const notesOf = async (agentId: string): Promise<RoutineNotes> => (await keptBy(agentId).catch(() => ({ notes: {} }))).notes

/** One of an agent's routines as Hermes keeps it, with Murmur's notes on it. */
const readJob = async (routineId: string, agentId: string) => {
  const [j, notes] = await Promise.all([api.get<RawJob>(job(routineId, agentId)), notesOf(agentId)])
  return noted(j, notes)
}

const TRIES = 3

/**
 * Change what's noted on one routine, on top of whatever the agent holds by
 * then: Hermes takes the record only if nobody (Murmur's server, Murmur on
 * another device) has written it since it was read, and when somebody has,
 * it's read again and changed again. `live`, the agent's routines when
 * they're known, lets go of notes on routines that are gone.
 */
async function note(agentId: string, routineId: string, change: (note: RoutineNote) => RoutineNote, live?: string[]) {
  for (let tries = 1; ; tries++) {
    const { notes, revision } = await keptBy(agentId)
    const res = await rpc<{ applied?: { ui_meta?: boolean } }>('profiles.configure', {
      name: agentId,
      ui_meta: { [ROUTINE_NOTES]: withNote(notes, routineId, change, live) },
      ui_meta_expected_revisions: { [ROUTINE_NOTES]: revision },
    })
    if (res.applied?.ui_meta !== false) return
    if (tries === TRIES) throw new Error('Hermes didn’t save the change.')
  }
}

export const routinesKey = (agentId: string) => ['routines', agentId] as const
export const routineRunsKey = (agentId: string) => ['routine-runs', agentId] as const

async function fetchRoutines(agentId: string): Promise<Routine[]> {
  const [rows, notes] = await Promise.all([api.get<RawJob[]>(`/api/cron/jobs?${p(agentId)}`), notesOf(agentId)])
  const jobs = Array.isArray(rows) ? rows : []
  const list = jobs.map((j) => toRoutine(noted(j, notes), agentId)).sort((a, b) => a.createdAt - b.createdAt)
  // A routine removed elsewhere (by its agent, in Hermes) leaves its note behind.
  const live = jobs.map((j) => j.id)
  const left = Object.keys(notes).find((id) => !live.includes(id))
  if (left) void note(agentId, left, () => ({}), live).catch(() => {})
  return healNextRuns(agentId, list)
}

export function useRoutines(agentId: string | undefined, { live = false } = {}) {
  return useQuery({
    queryKey: routinesKey(agentId ?? ''),
    enabled: Boolean(agentId),
    queryFn: () => fetchRoutines(agentId!),
    staleTime: 15_000,
    // While a sheet is open, keep "Next" and fresh runs current.
    refetchInterval: live ? 30_000 : false,
  })
}

export function useBlueprints(agentId: string | undefined) {
  return useQuery({
    queryKey: ['routine-blueprints', agentId],
    enabled: Boolean(agentId),
    queryFn: async () => {
      const res = await api.get<{ blueprints: Blueprint[] }>(`/api/cron/blueprints?${p(agentId!)}`)
      return res.blueprints ?? []
    },
    staleTime: 10 * 60_000,
  })
}

/** Where results can go besides Murmur. Telegram only once it's connected and has a home chat. */
export function useDeliveryTargets(agentId: string | undefined) {
  return useQuery({
    queryKey: ['routine-targets', agentId],
    enabled: Boolean(agentId),
    queryFn: async () => {
      type Target = { id: string; home_target_set?: boolean }
      const res = await api.get<{ targets: Target[] }>(`/api/cron/delivery-targets?${p(agentId!)}`)
      return { telegram: (res.targets ?? []).some((t) => t.id === 'telegram' && t.home_target_set !== false) }
    },
    staleTime: 60_000,
  })
}

type SessionRow = {
  id: string
  pinned?: boolean
  title?: string | null
  source?: string | null
  /** The routine a run belongs to (on a run's own row, and its routine's runs). */
  cron_job_id?: string | null
  started_at?: number
  ended_at?: number | null
  end_reason?: string | null
  last_active?: number
  is_active?: boolean
  message_count?: number
  /** How far it's been read, on any device (state/seen.ts). */
  last_read_at?: number | null
}

/**
 * Every run of every routine of one agent, newest first, labelled with the
 * routine's name. Runs are chats: open one by its `id` like any other.
 */
function useRoutineRuns(agentId: string | undefined) {
  const routines = useRoutines(agentId)
  const runs = useQuery({
    queryKey: routineRunsKey(agentId ?? ''),
    enabled: Boolean(agentId),
    queryFn: () => fetchRoutineRuns(agentId!),
    staleTime: 15_000,
  })
  const names = new Map(routines.data?.map((r) => [r.id, r.name]))
  const data: RoutineRun[] | undefined = runs.data?.map(({ title, ...r }) => ({
    ...r,
    routineName: (r.routineId && names.get(r.routineId)) ?? (title || 'Routine'),
  }))
  return { ...runs, data }
}

/** An agent's runs as `useRoutineRuns` reads them, with each one's own title for the name. */
export async function fetchRoutineRuns(agentId: string, signal?: AbortSignal) {
  // Home looks ahead for every agent. On an agent's own page someone is waiting for these.
  const read = <T>(ask: () => Promise<T>) => signal ? background(agentId, ask, signal) : ask()
  const reads = readsFor(agentId)
  // Only Hermes's scheduler makes chats from "cron", so these are all runs.
  const res = await read(() => api.get<{ sessions?: SessionRow[] }>(
    `/api/sessions?${p(agentId)}&source=cron&order=recent&limit=100`, { signal },
  ))
  const rows = res.sessions ?? []
  reads(rows)
  await placeRuns(agentId, rows, read)
  return rows.map((s) => {
    const at = (s.started_at ?? 0) * 1000
    return {
      id: s.id,
      routineId: knownRun(agentId, s.id)?.routineId,
      pinned: s.pinned,
      title: runTitle(s.title ?? ''),
      at,
      lastAt: s.last_active ? s.last_active * 1000 : at,
      // Hermes ends a run "cron_complete" (or "cron_incomplete_no_output"); opening it reopens it.
      finished: Boolean(s.end_reason?.startsWith('cron_')),
      messageCount: s.message_count ?? 0,
    }
  })
}

// ── Which chats are runs ────────────────────────────────────────────────────
// A run is named for its own execution (`local-…`, like Hermes Desktop's
// chats), so Hermes is asked: only its scheduler makes chats from "cron", and
// it says whose they are. (Only a run from before Hermes 0.22.3 says it by its
// id.) A chat never stops being what it is, so each answer is kept.

/** A chat that's one of a routine's runs, and that routine; null for any other chat. */
export type RunOf = { routineId?: string } | null

const placed = new Map<string, RunOf>()
const placedKey = (agentId: string, chatId: string) => `${serverGeneration(hermesOf(agentId))}\n${agentId}\n${chatId}`

/** What's known of a chat without asking: its id, or an earlier answer. */
function knownRun(agentId: string, chatId: string): RunOf | undefined {
  const routineId = routineIdOf(chatId)
  return routineId ? { routineId } : placed.get(placedKey(agentId, chatId))
}

/** What a list already said of a chat, so opening it needn't ask. */
export function knowRun(agentId: string, chatId: string, run: RunOf) {
  placed.set(placedKey(agentId, chatId), run)
}

/** Whether a chat is one of a routine's runs, and whose. */
export async function runOf(agentId: string, chatId: string, details?: RosterDetails): Promise<RunOf> {
  const known = knownRun(agentId, chatId)
  if (known !== undefined) return known
  try {
    const row = details
      ? (await details(profileOf(agentId), chatId, 'source')).row
      : await api.get<SessionRow>(`/api/sessions/${encodeURIComponent(chatId)}?${p(agentId)}`)
    if (!row.source) return null
    const run = row.source === 'cron' ? { routineId: row.cron_job_id || undefined } : null
    knowRun(agentId, chatId, run)
    return run
  } catch (err) {
    // Not kept by Hermes yet: a chat that's only just started.
    if (err instanceof HermesError && err.status === 404) return null
    throw err
  }
}

const reporting = new Map<string, { chat?: string; at: number }>()

/** The chat a routine reports to, if any, for a run seen without its routine's list. Kept a minute. */
export async function chatOfRoutine(agentId: string, routineId: string | undefined) {
  if (!routineId) return undefined
  const key = placedKey(agentId, routineId)
  const hit = reporting.get(key)
  if (hit && Date.now() - hit.at < 60_000) return hit.chat
  const chat = reportsTo(await readJob(routineId, agentId))
  reporting.set(key, { chat, at: Date.now() })
  return chat
}

/** `runOf` for a screen: undefined until it's known. */
export function useRunOf(agentId: string | undefined, chatId: string | undefined) {
  return useQuery({
    queryKey: ['run-of', agentId, chatId],
    enabled: Boolean(agentId && chatId),
    queryFn: () => runOf(agentId!, chatId!),
    initialData: () => (agentId && chatId ? knownRun(agentId, chatId) : undefined),
    staleTime: Infinity,
  }).data
}

/** Beyond this many runs to place at once, each routine's list of runs is read instead. */
const FEW = 3

/** Learns whose each of these runs is, asking Hermes only about the ones that don't say. */
async function placeRuns(agentId: string, rows: SessionRow[], read: <T>(ask: () => Promise<T>) => Promise<T>) {
  for (const s of rows) if (s.cron_job_id) knowRun(agentId, s.id, { routineId: s.cron_job_id })
  let unplaced = rows.filter((s) => knownRun(agentId, s.id) === undefined)
  if (unplaced.length > FEW) {
    // A first look: each routine says which runs are its own.
    const jobs = await read(() => api.get<RawJob[]>(`/api/cron/jobs?${p(agentId)}`)).catch(() => [])
    await Promise.all(
      (Array.isArray(jobs) ? jobs : []).map(async (j) => {
        const res = await read(() => api.get<{ runs?: SessionRow[] }>(`${job(j.id, agentId, 'runs')}&limit=100`)).catch(() => null)
        for (const r of res?.runs ?? []) if (r.source === 'cron') knowRun(agentId, r.id, { routineId: j.id })
      }),
    )
    unplaced = unplaced.filter((s) => knownRun(agentId, s.id) === undefined)
  }
  // A new run, or one of a routine that's gone: it says itself. One that can't goes by its title.
  await Promise.all(unplaced.map((s) => read(() => runOf(agentId, s.id)).catch(() => null)))
}

/** One routine's runs, newest first, as `useJobRuns` reads them (for `useQueries`). */
export const jobRunsQuery = (agentId: string, routineId: string) => ({
  queryKey: ['routine-job-runs', agentId, routineId] as const,
  queryFn: async () => {
    const res = await api.get<{ runs: SessionRow[] }>(`${job(routineId, agentId, 'runs')}&limit=30`)
    return (res.runs ?? []).map<JobRun>((r) => {
      if (r.source === 'cron') knowRun(agentId, r.id, { routineId })
      const at = (r.started_at ?? 0) * 1000
      return {
        id: r.id,
        at,
        endedAt: r.ended_at ? r.ended_at * 1000 : undefined,
        lastAt: r.last_active ? r.last_active * 1000 : at,
        running: Boolean(r.is_active) && !r.end_reason,
        messageCount: r.message_count ?? 0,
      }
    })
  },
  staleTime: 10_000,
})

/** One routine's runs, newest first. */
export function useJobRuns(agentId: string, routineId: string | undefined) {
  return useQuery({ ...jobRunsQuery(agentId, routineId ?? ''), enabled: Boolean(routineId) })
}

/** What came of a run. A run that has moved since is asked again; one that hasn't never changes. */
export const runResultQuery = (agentId: string | undefined, run: { id: string; lastAt: number }) => ({
  queryKey: ['routine-run-result', agentId, run.id, run.lastAt] as const,
  queryFn: () => fetchRunResult(agentId!, run.id),
  staleTime: Infinity,
  enabled: !!agentId,
})

export async function fetchRunResult(agentId: string, runId: string): Promise<RunResult> {
  type Row = { id?: number; timestamp?: number; role?: string; content?: string | null; display_kind?: string | null; display_metadata?: unknown }
  const res = await api.get<{ messages?: Row[] }>(
    `/api/sessions/${encodeURIComponent(runId)}/messages?${p(agentId)}&order=latest&limit=20`,
  )
  const rows = res.messages ?? []
  const said = rows.filter((r) => r.role === 'assistant' && r.content?.trim())
  const text = (said.at(-1)?.content ?? '').trim()
  // A failed turn's words are Hermes's stock apology, not a result.
  const failed = failureOf(said.at(-1))
  return {
    text: isQuiet(text) || failed !== undefined ? '' : text,
    quiet: isQuiet(text),
    replied: rows.some(isReply),
    ...(failed !== undefined && { failed }),
  }
}

// ── What came of them ───────────────────────────────────────────────────────

/** How many of a routine's newest runs are read for its latest result. */
const LOOK_BACK = 12
/** How many of them are read at once, before what they said decides whether to read on. */
const READ_AHEAD = 3

export type RoutineNews = {
  routine: Routine
  /** Its newest run with something to say, and what it said. */
  latest?: { run: RoutineRun; text: string }
  /** Runs since then (or in all, with no result) that had nothing to report. */
  quiet: number
  /** There were more quiet runs than were read. */
  more: boolean
  /** Its newest run that said something (or nothing to report). */
  lastAt?: number
}

/**
 * Each routine that has run, with what it last had to say, newest first;
 * the ones with nothing to report so far go last. Reads each routine's newest
 * runs only as far as its latest result, and each run once. While a new or
 * moving run is read, what was known stays, so nothing blinks out and back.
 */
export function useRoutineNews(agentId: string | undefined) {
  const held = useRef<{ agentId?: string; data?: RoutineNews[] }>({})
  const qc = useQueryClient()
  const routines = useRoutines(agentId)
  const runs = useRoutineRuns(agentId)
  const byRoutine = new Map<string, RoutineRun[]>()
  for (const run of runs.data ?? []) {
    if (!run.routineId) continue
    const list = byRoutine.get(run.routineId) ?? []
    if (list.length < LOOK_BACK) byRoutine.set(run.routineId, [...list, run])
  }
  // Newest first, a few at a time per routine, up to the first that said
  // something: that’s its line, and the older ones can’t change it.
  const read: RoutineRun[] = []
  for (const list of byRoutine.values()) {
    let unread = false
    for (const [i, run] of list.entries()) {
      read.push(run)
      const known = qc.getQueryState<RunResult>(runResultQuery(agentId, run).queryKey)
      const r = known?.data
      if (r && !r.replied && !r.quiet && r.text) break
      // (One that couldn't be read is passed over, as before.)
      if (!r && known?.status !== 'error') unread = true
      if (unread && i % READ_AHEAD === READ_AHEAD - 1) break
    }
  }
  const results = useQueries({
    queries: read.map((run) => runResultQuery(agentId, run)),
  })
  const resultOf = new Map(read.map((run, i) => [run.id, results[i]?.data]))
  const loaded = results.every((r) => !r.isPending)
  // Opening a run reopens it in Hermes, so whether it's finished says little;
  // what it said does. One still going has said nothing yet, and one you've
  // replied in is a conversation now, among the chats.
  const said = (run: RoutineRun) => {
    const r = resultOf.get(run.id)
    return !r || r.replied ? undefined : r.quiet ? 'quiet' : r.text ? 'result' : undefined
  }

  const data: RoutineNews[] | undefined =
    routines.data && runs.data && loaded
      ? routines.data
          .filter((r) => byRoutine.get(r.id)?.some(said))
          .map((routine) => {
            const list = byRoutine.get(routine.id)!.filter(said)
            const index = list.findIndex((run) => said(run) === 'result')
            const latest = index >= 0 ? { run: list[index], text: resultOf.get(list[index].id)!.text } : undefined
            const quiet = index >= 0 ? index : list.length
            const total = runs.data!.filter((run) => run.routineId === routine.id).length
            return { routine, latest, quiet, more: index < 0 && total > LOOK_BACK, lastAt: list[0]?.at }
          })
          .sort((a, b) => (b.latest?.run.at ?? -1) - (a.latest?.run.at ?? -1) || (b.lastAt ?? 0) - (a.lastAt ?? 0))
      : undefined
  if (data) held.current = { agentId, data }
  return {
    data: data ?? (held.current.agentId === agentId ? held.current.data : undefined),
    isPending: routines.isPending || runs.isPending || !loaded,
  }
}

/** Runs you've replied in, which have become conversations. */
export function useContinuedRuns(agentId: string | undefined) {
  const runs = useRoutineRuns(agentId)
  const open = (runs.data ?? []).filter((run) => !run.finished)
  const results = useQueries({
    queries: open.map((run) => runResultQuery(agentId, run)),
  })
  const replied = open.filter((_, i) => results[i]?.data?.replied)
  const key = replied.map((run) => `${run.id}@${run.lastAt}:${run.pinned}:${run.routineName}`).join('|')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const data = useMemo(() => (runs.data ? replied : undefined), [Boolean(runs.data), key])
  return { ...runs, data }
}

// ── Running now ─────────────────────────────────────────────────────────────

/** Routines running because someone pressed Run now (survives closing the sheet). */
export const useRunningNow = create<{ ids: Record<string, true> }>(() => ({ ids: {} }))

function setRunning(id: string, on: boolean) {
  useRunningNow.setState((s) => {
    const ids = { ...s.ids }
    if (on) ids[id] = true
    else delete ids[id]
    return { ids }
  })
}

// ── Changing ────────────────────────────────────────────────────────────────

/**
 * Hermes works out "next run" in the timezone each of its processes read when
 * it started, which is stale (UTC) right after Murmur fills one in. So a
 * time-of-day routine whose answer lands on the wrong wall-clock time gets a
 * timezone of its own, which Hermes then works it out in.
 */
async function pin(agentId: string, j: RawJob, when: When | null, zone: string) {
  if (when?.kind !== 'time' || !zone) return
  const at = ms(j.next_run_at)
  if (at && at > Date.now() && landsAt(at, when, zone)) return
  await setZone(agentId, j.id, zone).catch(() => {})
}

const setZone = (agentId: string, routineId: string, zone: string) =>
  api.put(job(routineId, agentId), { updates: { timezone: zone } })

/** Quietly correct routines whose next run Hermes put on the wrong wall-clock time. */
async function healNextRuns(agentId: string, list: Routine[]): Promise<Routine[]> {
  const now = Date.now()
  const running = useRunningNow.getState().ids
  const suspects = list.filter(
    (r) => r.enabled && r.when?.kind === 'time' && r.nextAt && r.nextAt > now + 60_000 && !running[r.id],
  )
  if (!suspects.length) return list
  const zone = await agentZone(agentId).catch(() => '')
  if (!zone) return list
  const fixed = new Map<string, number>()
  await Promise.all(
    suspects.map(async (r) => {
      const when = r.when as Extract<When, { kind: 'time' }>
      // In this timezone already, by Hermes's own working out: its answer stands.
      if (landsAt(r.nextAt!, when, zone) || r.zone === zone) return
      const next = nextOccurrence(when, zone, now)
      if (!next) return
      try {
        await setZone(agentId, r.id, zone)
        fixed.set(r.id, next)
      } catch {
        // Leave it; the next look tries again.
      }
    }),
  )
  return fixed.size ? list.map((r) => (fixed.has(r.id) ? { ...r, nextAt: fixed.get(r.id) } : r)) : list
}

export type TemplateInput = {
  agentId: string
  blueprint: Blueprint
  /** Values for the blueprint's own fields (time and days come from `when`). */
  values: Record<string, string>
  when?: Extract<When, { kind: 'time' }>
  name?: string
  deliver: 'local' | 'telegram'
}

async function createFromTemplate({ agentId, blueprint, values, when, name, deliver }: TemplateInput) {
  const zone = await ensureAgentTimezone(agentId)
  const has = (n: string) => blueprint.fields.some((f) => f.name === n)
  const filled: Record<string, string> = {}
  for (const f of blueprint.fields) {
    if (f.name === 'deliver') filled.deliver = deliver
    else if (f.type === 'time' && when) filled[f.name] = hhmm(when.hour, when.minute)
    else if (f.type === 'weekdays' && when) filled[f.name] = dayPreset(when.days) ?? 'everyday'
    else if (f.name === 'day' && when && when.days.length === 1) {
      const day = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][when.days[0]]
      filled.day = f.options.includes(day) ? day : (f.default ?? f.options[0])
    } else if (values[f.name] !== undefined) filled[f.name] = values[f.name]
  }
  const created = await api.post<RawJob>(`/api/cron/blueprints/instantiate?${p(agentId)}`, {
    blueprint: blueprint.key,
    values: filled,
  })

  const updates: Record<string, unknown> = {}
  if (name && name !== created.name) updates.name = name
  if (!has('deliver') || created.deliver !== deliver) updates.deliver = deliver
  // Days the blueprint can't say itself (Mon/Wed/Fri) go in as a schedule.
  if (when && created.schedule?.expr !== toSchedule(when)) updates.schedule = toSchedule(when)
  const saved = Object.keys(updates).length ? await api.put<RawJob>(job(created.id, agentId), { updates }).catch(() => created) : created
  // A new schedule makes Hermes work "next" out again, so it's checked last.
  await pin(agentId, saved, when ?? null, zone)
  await note(agentId, created.id, (n) => ({ ...n, template: blueprint.key })).catch(() => {})
  return created.id
}

export type CustomInput = {
  agentId: string
  prompt: string
  when: When
  name: string
  deliver: 'local' | 'telegram'
}

async function createCustom({ agentId, prompt, when, name, deliver }: CustomInput) {
  const zone = await ensureAgentTimezone(agentId)
  const created = await api.post<RawJob>(`/api/cron/jobs?${p(agentId)}`, {
    name,
    prompt,
    schedule: toSchedule(when),
    deliver,
  })
  await pin(agentId, created, when, zone)
  await note(agentId, created.id, (n) => ({ ...n, template: when.kind === 'once' ? 'custom-once' : 'custom' })).catch(() => {})
  return created.id
}

/** Whether a routine is one an agent suggested, made since. (`at`, when it did, can be by a clock a little off Hermes's.) */
export const madeSince = (r: Routine, name: string, at: number) => r.name === name && r.createdAt > at - 2 * 60_000

/**
 * A routine an agent suggested in a chat, by that step, set up just as it did: for a yes that comes once Hermes has
 * stopped waiting for one. It reports to that chat, as one set up there does.
 */
export async function setUpSuggested(agentId: string, chat: string, step: Suggesting, suggested: Suggestion) {
  const zone = await ensureAgentTimezone(agentId)
  // There already: a yes on another device, or one from here whose answer was lost.
  const there = (await fetchRoutines(agentId)).find((r) => madeSince(r, suggested.name, step.startedAt) && (r.chat ?? r.from ?? chat) === chat)
  const id = there?.id ?? (await createSuggested(agentId, suggested, zone))
  // (One Hermes set up itself had its yes in time.)
  await note(agentId, id, (n) => ({ ...n, chat, late: !there?.from || undefined }))
  answer(chat, step, id)
}

async function createSuggested(agentId: string, { name, prompt, schedule, ...more }: Suggestion, zone: string) {
  const when = parseSchedule(schedule)
  const created = await api.post<RawJob>(`/api/cron/jobs?${p(agentId)}`, {
    name,
    prompt,
    schedule: schedule.kind === 'cron' ? schedule.expr : toSchedule(when!),
    deliver: 'local',
    // Said, so it can do no more than what was suggested: a routine made without them gets every one there is.
    enabled_toolsets: more.toolsets,
    repeat: more.times,
    timezone: more.zone,
    catch_up: more.catchUp,
  })
  if (!more.zone) await pin(agentId, created, when, zone)
  return created.id
}

async function setRoutineEnabled(routine: Routine, on: boolean) {
  const res = await api.post<RawJob>(job(routine.id, routine.agentId, on ? 'resume' : 'pause'))
  // Back on means "from now on", at the right local time.
  if (on) await pin(routine.agentId, res, routine.when, await agentZone(routine.agentId).catch(() => ''))
}

async function rescheduleRoutine(routine: Routine, when: When) {
  const zone = await ensureAgentTimezone(routine.agentId)
  const updated = await api.put<RawJob>(job(routine.id, routine.agentId), { updates: { schedule: toSchedule(when) } })
  if (routine.enabled) await pin(routine.agentId, updated, when, zone)
}

async function renameRoutine(routine: Routine, name: string) {
  await api.put(job(routine.id, routine.agentId), { updates: { name } })
}

/**
 * A routine an agent made in a chat reports to that chat, unless it was
 * already noted somewhere (Murmur's server may have got there first).
 */
export async function reportHere(agentId: string, routineId: string, chatId: string) {
  const j = await readJob(routineId, agentId).catch(() => null)
  if (!j || j.murmur_chat) return false
  let ours = false
  await note(agentId, routineId, (n) => {
    ours = !n.chat
    return ours ? { ...n, chat: chatId } : n
  })
  return ours
}

/**
 * Routines you just said yes to in a chat, by name: they report there. Where
 * its gateway has the chats Hermes keeps which one it was in, but only Murmur
 * knows whether that's a chat you see.
 */
export async function reportKept(agentId: string, names: string[], chatId: string) {
  const rows = await api.get<RawJob[]>(`/api/cron/jobs?${p(agentId)}`)
  for (const j of Array.isArray(rows) ? rows : []) {
    // (Only one set up just now: an older one called the same isn't it.)
    const fresh = Date.now() - (ms(j.created_at) ?? 0) < JUST_NOW
    if (fresh && names.includes(j.name ?? '')) await reportHere(agentId, j.id, chatId)
  }
}
/** Your yes was a moment ago, on a clock that can be a little off Hermes's. */
const JUST_NOW = 10 * 60_000

/**
 * Keeps what a routine's runs found on it, with how far they've been read.
 * Read fresh first, so what Murmur's server kept meanwhile stays too.
 */
export async function keepFindings(routine: Routine, found: Finding[], read: number) {
  const j = await readJob(routine.id, routine.agentId)
  const kept = findingsOf(j)
  const findings = withFindings(kept, found)
  const was = typeof j.murmur_read === 'number' ? j.murmur_read : 0
  const same = findings.length === kept.length && findings.every((f, i) => f.run === kept[i].run)
  if (same && read <= was) return
  // On top of whatever is noted by then; what an older Murmur left on the routine comes along.
  await note(routine.agentId, routine.id, (n) => ({
    ...n,
    findings: withFindings(withFindings(n.findings ?? [], kept), found),
    read: Math.max(read, was, n.read ?? 0),
  }))
}

export async function deleteRoutine(routine: Routine) {
  await api.delete(job(routine.id, routine.agentId))
  await note(routine.agentId, routine.id, () => ({})).catch(() => {})
}

/** How long Run now waits for a run Hermes started to be over (a long one is still shown running). */
const RUN_WAIT = 30 * 60_000

/**
 * Run a routine right away. Resolves when the run has finished, with the routine as Hermes has it
 * then: nothing when it was running already, or went with its run, as a one-off does.
 *
 * Hermes answers once the run is over, except where its gateway runs the routines: then it answers
 * as soon as the run has begun, so Murmur looks again until Hermes has noted it.
 */
export async function runRoutineNow(routine: Pick<Routine, 'id' | 'agentId'>): Promise<RawJob | undefined> {
  const at = job(routine.id, routine.agentId)
  setRunning(routine.id, true)
  try {
    const before = await api.get<RawJob>(at)
    const ran = await api.post<RawJob>(job(routine.id, routine.agentId, 'trigger'))
    if (ran.last_run_at !== before.last_run_at || ran.state === 'completed') return ran
    for (let wait = 1000, end = Date.now() + RUN_WAIT; Date.now() < end; wait = Math.min(wait * 1.5, 5000)) {
      await new Promise((resolve) => setTimeout(resolve, wait))
      const now = await api.get<RawJob>(at).catch((err) => {
        if (err instanceof HermesError && err.status === 404) return null
        throw err
      })
      if (now?.last_run_at === before.last_run_at) continue
      return now ?? undefined
    }
  } catch (err) {
    if (err instanceof HermesError && err.status === 409) return // already running: same outcome
    throw err
  } finally {
    setRunning(routine.id, false)
  }
}

// ── Hooks that keep lists fresh ─────────────────────────────────────────────

function refreshRoutines(qc: QueryClient, agentId: string) {
  void qc.invalidateQueries({ queryKey: routinesKey(agentId) })
  void qc.invalidateQueries({ queryKey: routineRunsKey(agentId) })
  void qc.invalidateQueries({ queryKey: ['routine-job-runs', agentId] })
}

/** Every change, wired to refresh what it touches, with optimistic toggles and deletes. */
export function useRoutineActions(agentId: string) {
  const qc = useQueryClient()
  const key = routinesKey(agentId)
  const patch = (id: string, change: Partial<Routine> | null) =>
    qc.setQueryData<Routine[]>(key, (list) =>
      change === null ? list?.filter((r) => r.id !== id) : list?.map((r) => (r.id === id ? { ...r, ...change } : r)),
    )
  const settle = () => refreshRoutines(qc, agentId)

  return {
    createFromTemplate: (input: Omit<TemplateInput, 'agentId'>) => createFromTemplate({ ...input, agentId }).finally(settle),
    createCustom: (input: Omit<CustomInput, 'agentId'>) => createCustom({ ...input, agentId }).finally(settle),
    /** Done once it's among the routines, for its card to take the suggestion's place. */
    setUp: (chat: string, step: Suggesting, suggested: Suggestion) =>
      setUpSuggested(agentId, chat, step, suggested).finally(() => qc.invalidateQueries({ queryKey: key })),
    setEnabled: async (routine: Routine, on: boolean) => {
      const before = routine.enabled
      patch(routine.id, { enabled: on, nextAt: on ? routine.nextAt : undefined })
      try {
        await setRoutineEnabled(routine, on)
      } catch (err) {
        patch(routine.id, { enabled: before })
        throw err
      } finally {
        settle()
      }
    },
    reschedule: (routine: Routine, when: When) => {
      patch(routine.id, { when })
      return rescheduleRoutine(routine, when).finally(settle)
    },
    rename: (routine: Routine, name: string) => {
      patch(routine.id, { name })
      return renameRoutine(routine, name).finally(settle)
    },
    remove: async (routine: Routine) => {
      const snapshot = qc.getQueryData<Routine[]>(key)
      patch(routine.id, null)
      try {
        await deleteRoutine(routine)
      } catch (err) {
        qc.setQueryData(key, snapshot)
        throw err
      } finally {
        settle()
      }
    },
    runNow: (routine: Routine) => runRoutineNow(routine).finally(settle),
  }
}
