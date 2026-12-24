import { useMemo } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { create } from 'zustand'
import { hermesOf } from '@/hermes/instance'
import { stillOn, deletedChats } from '@/state/kept'
import { appendOlder, useOlder } from './pages'
import { api } from '@/hermes/rest'
import { toSummary, useAgentChats, useAgents, type Agent, type ChatSummary, type SessionRow } from '@/state/agents'
import { replaceGone } from '@/lib/transitions'
import { routineRunsKey, useContinuedRuns, useRoutineNews, type RoutineRun, type RoutineNews } from '@/state/routines'
import { deleteChat, updateChat, type ChatChange } from '@/state/chats'
import { setDeleted } from '@/state/made'
import { changeChatName, changeHomePin, homePagesFor } from '@/state/search'
import { tellTabs } from '@/state/tabs'
import { activityFor, compareSettled, placeAt, useRestPositions, useChatActivities, useChatUnread, type ChatActivity } from '@/state/status'
import { readsFor } from '@/state/seen'
import { canBeNew, useRowsShown } from '@/state/whats-new'
import { resultLine, standingResults } from '@shared/routines.ts'
import { rowKey, useSameRows } from '@/features/home/keep-same'

// One agent's chats as people think of them, most recently active first: its
// conversations, and a line for each routine that has found something, its
// newest result (what Home's row shows, one tap away). A busy routine is still
// one line; its other runs stay with it, and quiet ones never show. A run
// you've replied in is a chat of its own, labelled. A routine an agent set up
// in a chat reports there instead: what it finds moves that chat up, and says
// so under its name (state/findings.ts). Pinned chats come along
// even when they're older than the list's window; archived ones wait in their
// own list. Pins and archives are Hermes's own, so Hermes Desktop agrees.
// A chat mid-turn keeps its place until its reply lands (state/status.ts).

export type AgentChat = ChatSummary & {
  /** A routine's run: its newest result, or one you've replied in. */
  routine?: boolean
  routineId?: string
  /** A routine's newest result (its line among the chats), with what it found as the preview. */
  result?: boolean
  /** A routine reporting to this chat found something since anything else was said: that's the preview. */
  reported?: boolean
  /** When it last moved, or when it began where Hermes doesn't say. */
  at: number
  /** Kept at the top of its agent's chats, under the main chat. */
  pinned?: boolean
  /** Out of the list and in Archived: search still finds it, and the agent still remembers it. */
  archived?: boolean
  /** Mid-turn: held where it was, its title aglow, until the reply lands. */
  busy?: ChatActivity
  /** The newest to have had its say: the one conversation that can be new to you before you've ever been in it. */
  latest?: boolean
}

/** Under one agent the main chat always leads, then pins, then the latest of the rest. */
export function agentOrder(chats: AgentChat[], recent = Infinity, room = 0) {
  const main = chats.find(c => c.main)
  const kept = chats.filter(c => c.pinned && !c.main)
  if (main) kept.unshift(main)
  const rest = chats.filter(c => !c.pinned && !c.main)
  return [...kept, ...rest.slice(0, Math.max(recent, room - kept.length))]
}

type Row = SessionRow & { pinned?: boolean; archived?: boolean; hidden?: boolean | number }

type Activity = {
  /** When each chat last moved. */
  at: Record<string, number>
  /** The pinned chats, older ones too: Hermes adds any pin the window missed. */
  pinned: AgentChat[]
  /** This Hermes keeps pins and archives (it says so on every row). */
  filing: boolean
}

const listed = (r: Row): AgentChat => ({ ...toSummary(r), at: (r.last_active ?? r.started_at ?? 0) * 1000 })
const said = (r: Row) => (r.message_count ?? 0) > 0

/**
 * The activity page also tells us which chats are pinned. Its window can
 * miss a chat that the agent's list has a time for.
 * Hidden chats (the main one) aren't in it, so that time comes from the agent.
 * Ids are the same rows. Routine runs are left out, so a busy routine can't
 * crowd the window.
 */
async function fetchActivity(profile: string): Promise<Activity> {
  const reads = readsFor(profile)
  const res = await api.get<{ sessions?: Row[] }>(
    `/api/sessions?profile=${encodeURIComponent(profile)}&limit=60&order=recent&exclude_sources=cron`,
  )
  const rows = res.sessions ?? []
  reads(rows)
  return {
    at: Object.fromEntries(rows.filter((s) => s.last_active).map((s) => [s.id, s.last_active! * 1000])),
    pinned: rows
      .filter((s) => s.pinned === true && s.archived !== true && said(s))
      .map((s) => ({ ...listed(s), pinned: true })),
    filing: rows.some((s) => typeof s.pinned === 'boolean'),
  }
}

const activityKey = (agentId: string) => ['chats', agentId, 'activity'] as const
const archivedKey = (agentId: string) => ['chats', agentId, 'archived'] as const

/** The same conversations, continued runs and findings on every list.
 * Reports can promote an existing conversation, never recreate one. */
export function withRoutines(chats: AgentChat[], continued: RoutineRun[], news: RoutineNews[], results = true) {
  // What routines found, by the chat they report to: the newest of it.
  const spoke = new Map<string, { at: number; preview: string }>()
  for (const n of news) {
    const at = n.latest?.run.lastAt ?? 0
    if (n.routine.chat && n.latest && at > (spoke.get(n.routine.chat)?.at ?? 0))
      spoke.set(n.routine.chat, { at, preview: resultLine(n.latest.text, n.routine.name) })
  }
  const said = (c: AgentChat): AgentChat => {
    const found = spoke.get(c.id)
    return found && found.at > c.at ? { ...c, at: found.at, preview: found.preview, reported: true } : c
  }
  const line = (run: RoutineRun, found?: string): AgentChat => ({
    id: run.id,
    title: run.routineName,
    preview: found ? resultLine(found, run.routineName) : '',
    startedAt: run.at,
    at: run.lastAt,
    messageCount: run.messageCount,
    source: 'routine',
    routine: true,
    routineId: run.routineId,
    pinned: run.pinned,
    result: found !== undefined,
  })
  // A routine that reports to a chat has no line of its own: it spoke in that chat.
  const newest = results ? news.flatMap((n) => (n.latest && !n.routine.chat ? [n.latest] : [])) : []
  const standing = new Set(standingResults(newest.map((n) => n.run), continued))
  const lines = [
    ...continued.map((run) => line(run)),
    ...newest.filter((n) => standing.has(n.run)).map((n) => line(n.run, n.text)),
  ]
  return [...lines, ...chats.map(said)]
}

/**
 * Takes the agent, or just its id (its main chat's time then comes from the
 * roster). `results: false` leaves the routines' results out, for a page that
 * shows them with the routines.
 */
export function useAgentChatList(of: Agent | string | undefined, { results = true, browsing = true } = {}) {
  const agentId = typeof of === 'string' ? of : of?.id
  const roster = useAgents().data
  const conversations = useAgentChats(agentId)
  const runs = useContinuedRuns(agentId)
  const news = useRoutineNews(agentId)
  // Under ['chats', id], so whatever refreshes the list refreshes this too.
  const activity = useQuery({
    queryKey: activityKey(agentId ?? ''),
    enabled: Boolean(agentId),
    queryFn: () => fetchActivity(agentId!),
    staleTime: 10_000,
  })
  const gone = useGone((s) => s.ids)
  const working = useChatActivities()
  const mainAt = (typeof of === 'string' ? roster?.find((a) => a.id === of) : of)?.mainChatAt
  const { pages, paging } = useOlder(agentId, conversations.data, browsing)
  const rows = useMemo(() => {
    if (!agentId || !conversations.data) return undefined
    const seen = activity.data?.at ?? {}
    const pins = activity.data?.pinned ?? []
    const pinned = new Set(pins.map((c) => c.id))
    const chats: AgentChat[] = appendOlder(conversations.data, pages ?? [], agentId ? deletedChats(agentId) : undefined).map((c) =>
      ({
          ...c,
          at: (c.main ? mainAt : seen[c.id] ?? c.lastActive) || c.startedAt,
          ...(pinned.has(c.id) && { pinned: true }),
      }),
    )
    // Pins older than the window, where they'd have been. (With every chat's last move known,
    // that's the list's own order, so one moved back from Archived lands in its place too.)
    for (const pin of pins) if (!chats.some((c) => c.id === pin.id)) chats.push(pin)
    const now = Date.now()
    const all = withRoutines(chats, runs.data ?? [], news.data ?? [], results)
      .filter(c => !gone.has(rowKey({ agent: agentId, id: c.id })))
      .map(c => {
        const busy = activityFor(working, agentId, c.id)
        const key = rowKey({ agent: agentId, id: c.id })
        return { ...c, agent: agentId, at: placeAt(key, c.at, busy, now), busy }
      })
      .sort(compareSettled)
    const latest = all.find(c => !c.result)
    return all.map(c => c === latest ? { ...c, latest: true } : c)
  }, [agentId, conversations.data, pages, runs.data, news.data, activity.data, mainAt, gone, working, results])
  const data = useSameRows(rows)
  useRestPositions(data)
  // The first time, wait for the routines too, so their lines don't push the chats down a beat later.
  const waiting = results && !news.data && news.isPending
  // It says no more than the older of its two answers does.
  const at = Math.min(conversations.dataUpdatedAt, activity.data ? activity.dataUpdatedAt : Infinity)
  useRowsShown(useMemo(() => (agentId && data && results && !waiting ? [[agentId, data, at] as const] : []), [agentId, data, at, results, waiting]))
  return {
    data: waiting ? undefined : data,
    paging,
    isPending: conversations.isPending || waiting,
    isError: conversations.isError,
    refetch: conversations.refetch,
    /** Whether chats can be pinned and archived here. */
    filing: activity.data?.filing ?? false,
  }
}

/** The agent's archived chats, newest first. */
export function useArchivedChats(agentId: string | undefined) {
  const gone = useGone((s) => s.ids)
  const query = useQuery({
    queryKey: archivedKey(agentId ?? ''),
    enabled: Boolean(agentId),
    staleTime: 10_000,
    queryFn: async () => {
      const res = await api.get<{ sessions?: Row[] }>(
        `/api/sessions?profile=${encodeURIComponent(agentId!)}&archived=only&limit=100&order=recent&exclude_sources=cron`,
      )
      // Only what Hermes says is archived (one that predates archiving would list everything),
      // and none of the hidden ones: the main chat and groups' plumbing are never in a list.
      return (res.sessions ?? [])
        .filter((s) => s.archived === true && !s.hidden && said(s))
        .map((s): AgentChat => ({ ...listed(s), archived: true }))
    },
  })
  const data = useMemo(() => query.data?.filter((c) => !gone.has(rowKey({agent: agentId, id:c.id}))), [query.data, gone])
  // Just what its lists read. (Handing on everything the query knows would have whoever calls this render
  // each time it's asked again, whatever the answer: Home's whole list, twice every ten seconds or so.)
  return { data, isPending: query.isPending, isError: query.isError, refetch: query.refetch }
}

/**
 * Is this chat in the list new to you? An agent works in several at once, so
 * any of them can be, however many have moved since (state/whats-new.ts).
 */
export function useUnread(chat: AgentChat, agent?: string) {
  const can = canBeNew(chat)
  return useChatUnread(can && chat.id, chat.at, agent, can === 'looked')
}

// ── What you can do to a chat ────────────────────────────────────────────────

/** How long Undo is offered after a delete, before it's for good. */
const UNDO_MS = 5000

/** Chats deleted a moment ago: out of every list while their Undo is offered. */
export const useGone = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }))
const setGone = (id: string, on: boolean) =>
  useGone.setState(({ ids }) => {
    const next = new Set(ids)
    if (on) next.add(id)
    else next.delete(id)
    return { ids: next }
  })

/** Deletes waiting out their Undo, by chat id. Leaving the page makes them final straight away. */
const waiting = new Map<string, () => void>()
let flushing = false
function flushOnLeave() {
  if (flushing || typeof window === 'undefined') return
  flushing = true
  const flush = () => [...waiting.values()].forEach((commit) => commit())
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush())
}

/** One change at a time per chat, so an Undo can't overtake what it undoes. */
const lanes = new Map<string, Promise<unknown>>()
function inLane<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const next = (lanes.get(id) ?? Promise.resolve()).catch(() => {}).then(fn).finally(() => {
    if (lanes.get(id) === next) lanes.delete(id)
  })
  lanes.set(id, next)
  return next
}

/**
 * Pin, rename, archive and delete an agent's chats. Each shows at once in
 * every list of them and settles with Hermes behind; Archive and Delete offer
 * Undo, and Delete is only for good once its Undo has gone.
 */
export function useChatActions(agentId: string) {
  const qc = useQueryClient()
  // The same ones from one render to the next: a row's menu and swipes are made of these, and stay as they are.
  return useMemo(() => chatActions(qc, agentId), [qc, agentId])
}

function chatActions(qc: QueryClient, agentId: string) {
  const list = ['chats', agentId] as const
  const settle = () =>
    Promise.all([qc.invalidateQueries({ queryKey: list }), qc.invalidateQueries({ queryKey: ['agents'] }),
      qc.invalidateQueries({ queryKey: ['home-pages', hermesOf(agentId)] })])
  const keyOf = (chat: AgentChat) => rowKey({agent:agentId,id:chat.id})
  // A queued action and its Undo belong to the address at the original tap.
  const lane = (chat: AgentChat, fn: (valid: () => boolean) => Promise<void>) => {
    const valid = stillOn(hermesOf(agentId))
    return inLane(keyOf(chat), async () => {
      if (valid()) await fn(valid)
    })
  }
  const change = (chat: AgentChat, c: ChatChange) => updateChat(chat.id, agentId, c)
  /** Where to go from a chat that's leaving the list: the agent's main chat, or Home. */
  const away = (chat: AgentChat) => {
    const main = qc.getQueryData<ChatSummary[]>(list)?.find((c) => c.main && c.id !== chat.id)
    return main ? `/chat/${agentId}/${main.id}` : '/'
  }

  const pin = (chat: AgentChat, on = !chat.pinned) =>
    lane(chat, async (valid) => {
      const undo = snapshot(qc, agentId, chat.id, true)
      changeHomePin(qc, agentId, chat.id, on)
      qc.setQueryData<Activity>(
        activityKey(agentId),
        (a) =>
          a && {
            ...a,
            pinned: [...(on ? [{ ...chat, pinned: true }] : []), ...a.pinned.filter((p) => p.id !== chat.id)],
          },
      )
      try {
        await change(chat, { pinned: on })
        if (!valid()) return
        tellTabs(agentId, { kind: 'pinned', id: chat.id, pinned: on })
      } catch {
        if (!valid()) return
        undo()
        changeHomePin(qc, agentId, chat.id, !!chat.pinned)
        toast.error(on ? 'Couldn’t pin that chat. Try again.' : 'Couldn’t unpin that chat. Try again.')
      }
      void qc.invalidateQueries(homePagesFor(agentId))
    })

  /** Archiving a pinned chat unpins it: out of the way and kept at the top can't both be. */
  const archive = (chat: AgentChat) =>
    lane(chat, async (valid) => {
      const undo = snapshot(qc, agentId, chat.id)
      qc.setQueryData<ChatSummary[]>(list, (l) => l?.filter((c) => c.id !== chat.id))
      qc.setQueryData<Activity>(
        activityKey(agentId),
        (a) => a && { ...a, pinned: a.pinned.filter((p) => p.id !== chat.id) },
      )
      qc.setQueryData<AgentChat[]>(archivedKey(agentId), (l) => [
        { ...chat, pinned: undefined, archived: true },
        ...(l ?? []).filter((c) => c.id !== chat.id),
      ])
      const id = `archived-${keyOf(chat)}`
      toast('Chat archived', { id, action: { label: 'Undo', onClick: () => { if (valid()) void unarchive(chat, chat.pinned) } } })
      try {
        await change(chat, { archived: true, ...(chat.pinned && { pinned: false }) })
      } catch {
        if (!valid()) return
        undo()
        toast.error('Couldn’t archive that chat. Try again.', { id })
      }
      if (valid()) void settle()
    })

  /** Back among the chats, where it was; `repin` puts back a pin that archiving took. */
  const unarchive = (chat: AgentChat, repin?: boolean) =>
    lane(chat, async (valid) => {
      const undo = snapshot(qc, agentId, chat.id)
      const back: AgentChat = { ...chat, archived: undefined, pinned: repin || undefined }
      qc.setQueryData<AgentChat[]>(archivedKey(agentId), (l) => l?.filter((c) => c.id !== chat.id))
      qc.setQueryData<ChatSummary[]>(list, (l) => l && [back, ...l.filter((c) => c.id !== chat.id)])
      qc.setQueryData<Activity>(
        activityKey(agentId),
        (a) => a && { ...a, at: { ...a.at, [chat.id]: chat.at }, pinned: repin ? [back, ...a.pinned] : a.pinned },
      )
      try {
        await change(chat, { archived: false, ...(repin && { pinned: true }) })
      } catch {
        if (!valid()) return
        undo()
        toast.error('Couldn’t move that chat back. Try again.')
      }
      if (valid()) void settle()
    })

  /** Throws `titleTaken` for a name another of the agent's chats has, for the sheet to say so. */
  const rename = (chat: AgentChat, title: string) =>
    lane(chat, async (valid) => {
      await change(chat, { title })
      if (!valid()) return
      changeChatName(qc, agentId, chat.id, title)
      void settle()
    })

  const remove = (chat: AgentChat) => {
    flushOnLeave()
    const valid = stillOn(hermesOf(agentId))
    const key = keyOf(chat)
    setGone(key, true)
    setDeleted(chat.id, true)
    const id = `deleted-${key}`
    let timer: ReturnType<typeof setTimeout>
    const commit = () => {
      clearTimeout(timer)
      if (waiting.get(key) !== commit) return
      waiting.delete(key)
      toast.dismiss(id)
      void inLane(key, async () => {
        try {
          if (!valid()) {
            setGone(key, false)
            setDeleted(chat.id, false)
            return
          }
          await deleteChat(chat.id, agentId)
        } catch {
          setGone(key, false)
          setDeleted(chat.id, false)
          toast.error('Couldn’t delete that chat. Try again.')
          return
        }
        if (!valid()) {
          setGone(key, false)
          setDeleted(chat.id, false)
          return
        }
        // If it's the chat you came here from, Back goes to the main chat (or Home) instead.
        changeChatName(qc, agentId, chat.id)
        const to = away(chat)
        for (const path of new Set([
          `/chat/${agentId}/${chat.id}`,
          `/chat/${encodeURIComponent(agentId)}/${encodeURIComponent(chat.id)}`,
        ]))
          replaceGone(path, to)
        await Promise.all([
          settle(),
          chat.routine ? qc.invalidateQueries({ queryKey: routineRunsKey(agentId) }) : undefined,
        ])
        setGone(key, false)
      })
    }
    const restore = () => {
      clearTimeout(timer)
      if (waiting.get(key) !== commit) return
      waiting.delete(key)
      setGone(key, false)
      setDeleted(chat.id, false)
    }
    waiting.set(key, commit)
    timer = setTimeout(commit, UNDO_MS)
    toast('Chat deleted', { id, duration: UNDO_MS, action: { label: 'Undo', onClick: restore } })
  }

  return { pin, archive, unarchive, rename, remove, away }
}

/** Put back only this chat. Another chat may have been pinned or renamed in the meantime. */
function snapshot(qc: QueryClient, agentId: string, id: string, pinOnly = false) {
  const list = ['chats', agentId]
  const restore = <T extends ChatSummary>(before?: T[]) => {
    const index = before?.findIndex((c) => c.id === id) ?? -1
    return (current?: T[]) => {
      const rows = (current ?? []).filter((c) => c.id !== id)
      if (index >= 0) rows.splice(index, 0, before![index])
      return rows
    }
  }
  const activity = qc.getQueryData<Activity>(activityKey(agentId))
  const pins = restore(activity?.pinned)
  const chats = restore(qc.getQueryData<ChatSummary[]>(list))
  const archived = restore(qc.getQueryData<AgentChat[]>(archivedKey(agentId)))
  return () => {
    qc.setQueryData<Activity>(activityKey(agentId), (a) => {
      if (!a) return
      const at = { ...a.at }
      if (!pinOnly) {
        if (activity?.at[id] !== undefined) at[id] = activity.at[id]
        else delete at[id]
      }
      return { ...a, at, pinned: pins(a.pinned) }
    })
    if (pinOnly) return
    qc.setQueryData<ChatSummary[]>(list, (rows) => rows && chats(rows))
    qc.setQueryData<AgentChat[]>(archivedKey(agentId), (rows) => rows && archived(rows))
  }
}

export type ChatActions = ReturnType<typeof chatActions>
