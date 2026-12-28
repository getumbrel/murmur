// An agent at work, in Murmur's iPhone app's Dynamic Island and on its Lock Screen (ios/Murmur/Working.swift). The app
// is told which chats have an agent working for the person right now, whenever that changes, and again as the page
// comes back to the front (the app's word for "what's true now", after it was away). What's working is read exactly as
// the lists and the roster's Buddies read it (state/status.ts): the chats this page has open, each speaking for itself
// the moment it changes (`localActivities`), over Hermes's own list of chats mid-turn, wherever they were asked from
// (`useChatActivities`), so a chat that's busy but not open here (the page was opened afresh, say) still counts. A chat
// open here says its own title and when its turn began; one that isn't is known by its agent's latest chat. A turn
// counts once Hermes has its message: the app asks Murmur's server about each one it's told of, and any sooner would
// hear that nothing's at work. In a browser, and in an app without `working` (no forwarder in its build, or older), none
// of this runs.
//
// Here, beside status.ts, because that's where the page already knows what each chat is doing; the chats themselves
// live in state/chats.ts.
//
// One-agent chats only, for now: a group's round is several agents taking turns, not one agent at work. Groups are
// kept in their own store (state/groups.ts), and Hermes's list leaves their rooms out, so none is ever read here.
//
// And only of agents this device hears from (Settings, Notifications): work by one it leaves out is somebody else's.

import { pendingQuestion } from '@/features/chat/types'
import { useNotifications } from '@/features/notifications/notifications'
import { readSelection } from './native-selection'
import { useEffect, useRef } from 'react'
import { native, type MurmurNative, type NativeWork } from '@/lib/native'
import { whenOpen } from '@/hermes/gateway'
import { refreshAskAgain, useAskAgain, waitKey, waitOwner, type Kept } from './ask-again'
import { useChats, type Chat } from '@/state/chats'
import { activityFor, localActivities, mergeActivities, refreshActivity, remoteActivities, useStatus, wireStatus, type ChatActivity } from '@/state/status'
import { rowKey } from '@/features/home/keep-same'
import { cardOwner, onHermesIds } from '@/hermes/instance'
import { chatHref, chatTag } from '@shared/notes.ts'
import type { Agent } from '@/state/agents'

export type WorkingAgent = Pick<Agent, 'id' | 'name' | 'hue'> & { lastChat?: Pick<NonNullable<Agent['lastChat']>, 'id' | 'title'> }

/** A turn's first message older than this is taken for an earlier turn's: the turn is counted from when it was seen. */
const STALE_START_MS = 30 * 60_000

type Seen = Map<string, { busy: boolean; sending?: boolean; since?: number; work?: NativeWork }>
const waited = (was: { work?: NativeWork } | undefined) => was?.work?.state === 'waiting'
type UserItem = Extract<Chat['items'][number], { kind: 'user' }>

/** The message a chat's turn is about. */
const asked = (chat: Chat | undefined) => chat?.items.findLast((i): i is UserItem => i.kind === 'user' && !i.steered)

/** When the turn began: as it was seen to start, or, for one already going when this page first saw it, its message. */
function startOf(chat: Chat | undefined, known: boolean, now: number) {
  if (known) return now
  const at = asked(chat)?.at
  return at && at <= now && now - at < STALE_START_MS ? at : now
}

/**
 * What the app should show: each chat where one of the person's agents is working, or waiting on them (asking first),
 * oldest turn first. `activity` is what each chat is doing (merged as the lists merge it); `seen` remembers, between
 * calls, when each turn began, and what was shown of it; `muted` are the agents left out here.
 */
export function workingNow(
  chats: Record<string, Chat>,
  activity: Readonly<Record<string, ChatActivity | 'idle'>>,
  agents: readonly WorkingAgent[] | undefined,
  seen: Seen,
  now = Date.now(),
  held: Record<string, Kept> = {},
  muted: Readonly<Record<string, boolean>> = {},
): NativeWork[] {
  const out: NativeWork[] = []
  const here = new Map(Object.values(chats).map(chat => [rowKey({ agent: chat.profile, id: chat.id }), chat]))
  const known = new Map([...here].map(([key, chat]) => [key, { id: chat.id, owner: chat.profile }]))
  for (const agent of agents ?? []) {
    const id = agent.lastChat?.id
    if (id) known.set(rowKey({ agent: agent.id, id }), { id, owner: agent.id })
  }
  const active = new Map<string, { agent: string; chat: string; state?: ChatActivity }>()
  // At rest, and whether a message there is still on its way to Hermes.
  const idle = new Map<string, boolean>()
  for (const [key, { id, owner }] of known) {
    if (muted[owner]) continue
    const state = activityFor(activity, owner, id)
    const slot = waitKey(owner, id)
    const was = seen.get(slot)
    // (A turn already going goes on while the next message is sent.)
    const sending = state === 'working' && !(was?.busy && !waited(was)) && !!asked(here.get(key))?.pending
    if (state && state !== 'idle' && !sending) active.set(slot, { agent: owner, chat: id, state })
    else if (here.has(key)) idle.set(slot, sending)
  }
  for (const [key, kept] of Object.entries(held)) {
    const owner = waitOwner(key)
    if (!owner || muted[owner.agent] || active.has(key) || !(kept.at > now) || !kept.wait?.id || kept.pending) continue
    const user = asked(here.get(rowKey({ agent: owner.agent, id: owner.chat })))
    if (!user || kept.row == null || kept.row === user.rowId) active.set(key, owner)
  }
  for (const [key, { agent: profile, chat: id, state }] of active) {
    const agent = agents?.find((a) => a.id === profile)
    const place = cardOwner(profile)
    if (!agent || !place) continue
    const waiting = !state
    const chat = here.get(rowKey({ agent: profile, id }))
    const latest = agent.lastChat?.id === id ? agent : undefined
    const was = seen.get(key)
    const since = was?.busy && was.since && (!waited(was) || waiting)
      ? was.since
      : startOf(chat, was !== undefined, now)
    const { hermes } = place
    const work: NativeWork = {
      tag: chatTag(id),
      ...(hermes ? { hermes } : {}),
      agent: { id: agent.id, name: agent.name, hue: agent.hue, seed: agent.id },
      title: (chat ? chat.title : latest?.lastChat?.title)?.trim() || 'New chat',
      href: chatHref({ id, profile: agent.id }),
      since,
      state: waiting ? 'waiting' : state === 'waiting' ? 'asking' : 'working',
      ...(waiting && { until: held[key].at, wait: held[key].wait }),
    }
    out.push(work)
    seen.set(key, { busy: true, since, work })
  }
  for (const [key, { work }] of seen) {
    if (active.has(key)) continue
    // A wait called off, or an agent left out since: its card is taken back. Any other ends as its turn does.
    if (work && (work.state === 'waiting' || muted[work.agent.id])) {
      const { until: _, wait: _wait, ...last } = work
      out.push({ ...last, state: 'gone' })
    }
    seen.delete(key)
  }
  for (const [key, sending] of idle) if (key && !active.has(key)) seen.set(key, { busy: false, sending })
  return out.sort((a, b) => a.since - b.since || a.tag.localeCompare(b.tag))
}

type Page = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>

/**
 * Watches the chats and tells `app` each change (not every word of a reply as it streams), and refreshes then says it
 * all again whenever the page comes back to the front. Says nothing until `ready` (the page has heard from Hermes
 * what's mid-turn: before that, a page opened afresh would say nothing's working while it is). Returns how to stop,
 * and a way to say who the agents are.
 */
export function watchWorking(
  app: Pick<MurmurNative, 'working'>,
  page: Page,
  ready: Promise<unknown>,
  clock: () => number = Date.now,
  refresh: () => Promise<unknown> = refreshActivity,
) {
  let agents: readonly WorkingAgent[] | undefined
  let extra: Readonly<Record<string, ChatActivity>> | undefined
  let settled = false
  let stopped = false
  const seen: Seen = new Map()
  let reports = new Map<string, NativeWork>()
  let said: string | undefined
  let refreshing = false
  let epoch = 0
  const stale = new WeakSet<Kept>()
  const speak = (again = false) => {
    if (stopped || !agents || !settled || refreshing) return
    // (Left while a message is on its way, a photo say, it still says that turn once it begins.)
    if (page.visibilityState !== 'visible' && ![...seen.values()].some((s) => s.sending)) return
    const { chats } = useChats.getState()
    const { muted } = useNotifications.getState()
    const remote = { ...remoteActivities(useStatus.getState(), chats), ...extra }
    const held = Object.fromEntries(Object.entries(useAskAgain.getState().held).filter(([, h]) => !stale.has(h)))
    const now = workingNow(chats, mergeActivities(localActivities(chats), remote), agents, seen, clock(), held, muted)
    // A replacement can keep the very same state. Include the pending
    // identities in the comparison, leaving their order to the server.
    const rows = now.map((work) => {
      const local = work.state === 'asking' && chats[work.tag.slice(chatTag('').length)]
      const keys = local && local.profile === work.agent.id ? local.items.map(pendingQuestion).map((ask) => ask?.key).filter(Boolean) : []
      return { work, keys, id: JSON.stringify([work, keys]) }
    })
    if (!again && said === JSON.stringify(rows.map((r) => r.id))) return
    said = JSON.stringify(rows.filter((r) => r.work.state !== 'gone').map((r) => r.id))
    const previous = reports
    reports = new Map()
    for (const { work, keys, id } of rows) {
      const known = !again && previous.get(id)
      if (known) {
        reports.set(id, known)
        continue
      }
      const { wait: _, ...plain } = work
      reports.set(id, plain)
      if (!work.hermes) continue
      const gone = work.state === 'gone'
      void readSelection(work).then((selection) => {
        // Other rows can change while this read is in flight. Only the
        // very same row, still awaiting its number, can use it: one on
        // its way out, unless its chat is showing again.
        const same = gone ? ![...reports.values()].some((r) => r.href === work.href && r.state !== 'gone') : reports.get(id) === plain
        if (!selection || stopped || refreshing || page.visibilityState !== 'visible' || !same) return
        const { tag, hermes, live } = selection
        // (An agent left out goes on working.)
        if (live.state !== work.state && !(gone && muted[work.agent.id])) return
        const numbered: NativeWork = { ...plain, tag, hermes, rev: live.rev }
        if (work.state === 'waiting') {
          const wait = live.detail?.wait
          if (!wait?.id || wait.id !== work.wait?.id) return
          numbered.wait = wait
        } else if (work.state === 'asking') {
          const ask = live.detail?.ask
          if (ask && keys.length && !keys.includes(selection.card ?? ask.key)) return
          numbered.q = live.q
          numbered.ask = ask
        }
        reports.set(id, numbered)
        app.working?.([...reports.values()].filter((r) => r.state !== 'gone' || r === numbered))
      })
    }
    app.working?.([...reports.values()])
  }
  // A wait can be cancelled elsewhere, even while its conversation
  // isn't mounted. Leave cached objects out until a fresh read replaces them.
  const reconcile = (again: boolean) => {
    const turn = ++epoch
    refreshing = true
    const pending = new Map<string | null, { agent: string; ids: string[] }>()
    for (const [key, kept] of Object.entries(useAskAgain.getState().held)) {
      stale.add(kept)
      const owner = waitOwner(key)
      if (!owner) continue
      const { agent, chat } = owner
      const group = pending.get(agent) ?? { agent, ids: [] }
      group.ids.push(chat)
      pending.set(agent, group)
    }
    const done = () => {
      if (turn !== epoch || stopped) return
      refreshing = false
      speak(again)
    }
    const checks: Promise<unknown>[] = [...pending.values()].map(({ agent, ids }) => refreshAskAgain(agent, ids))
    if (again) checks.push(refresh())
    if (checks.length) void Promise.allSettled(checks).then(done)
    else done()
  }
  const back = () => {
    if (!stopped && page.visibilityState === 'visible') reconcile(true)
  }
  const stopChats = useChats.subscribe(() => speak())
  const stopWaits = useAskAgain.subscribe(() => speak())
  const stopServers = onHermesIds(() => speak())
  const stopStatus = useStatus.subscribe(() => speak())
  const stopMuted = useNotifications.subscribe(() => speak())
  page.addEventListener('visibilitychange', back)
  void ready.finally(() => {
    if (stopped) return
    settled = true
    if (!refreshing) reconcile(false)
  })
  return {
    with(next: readonly WorkingAgent[] | undefined, list?: Readonly<Record<string, ChatActivity>>) {
      agents = next
      extra = list
      speak()
    },
    stop() {
      if (stopped) return
      stopped = true
      stopChats()
      stopServers()
      stopStatus()
      stopWaits()
      stopMuted()
      page.removeEventListener('visibilitychange', back)
    },
  }
}

const compactAgents = (agents: readonly Agent[] | undefined): WorkingAgent[] | undefined =>
  agents?.map(({ id, name, hue, lastChat }) => ({ id, name, hue, ...(lastChat && { lastChat: { id: lastChat.id, title: lastChat.title } }) }))

/** Tells Murmur's iPhone app which agents are at work, for its Dynamic Island. Mounted once, with the agents (app.tsx). */
export function useNativeWorking(agents: readonly Agent[] | undefined) {
  const watcher = useRef<ReturnType<typeof watchWorking>>(undefined)
  const latest = useRef(agents)
  latest.current = agents

  useEffect(() => {
    if (!native?.working || typeof document === 'undefined') return
    wireStatus()
    const w = watchWorking(native, document, whenOpen().then(() => refreshActivity()))
    watcher.current = w
    w.with(compactAgents(latest.current))
    return () => {
      w.stop()
      if (watcher.current === w) watcher.current = undefined
    }
  }, [])

  useEffect(() => {
    watcher.current?.with(compactAgents(agents))
  }, [agents])
}
