// An agent at work, in Murmur's iPhone app's Dynamic Island and on its Lock Screen (ios/Murmur/Working.swift). The app
// is told which chats have an agent working for the person right now, whenever that changes, and again as the page
// comes back to the front (the app's word for "what's true now", after it was away). What's working is read exactly as
// the lists and the roster's Buddies read it (state/status.ts): the chats this page has open, each speaking for itself
// the moment it changes (`localActivities`), over Hermes's own list of chats mid-turn, wherever they were asked from
// (`useChatActivities`), so a chat that's busy but not open here (the page was opened afresh, say) still counts. A chat
// open here says its own title and when its turn began; one that isn't is known by its agent's latest chat. In a
// browser, and in an app without `working` (no forwarder in its build, or older), none of this runs.
//
// Here, beside status.ts, because that's where the page already knows what each chat is doing; the chats themselves
// live in state/chats.ts.
//
// One-agent chats only, for now: a group's round is several agents taking turns, not one agent at work. Groups are
// kept in their own store (state/groups.ts), and Hermes's list leaves their rooms out, so none is ever read here.

import { useEffect, useRef } from 'react'
import { native, type MurmurNative, type NativeWork } from '@/lib/native'
import { whenOpen } from '@/hermes/gateway'
import { useChats, type Chat } from '@/state/chats'
import { activityFor, localActivities, mergeActivities, refreshActivity, remoteActivities, useStatus, wireStatus, type ChatActivity } from '@/state/status'
import { rowKey } from '@/features/home/keep-same'
import { hermesOf } from '@/hermes/instance'
import { chatHref, chatTag } from '@shared/notes.ts'
import type { Agent } from '@/state/agents'

export type WorkingAgent = Pick<Agent, 'id' | 'name' | 'hue'> & { lastChat?: Pick<NonNullable<Agent['lastChat']>, 'id' | 'title'> }

/** A turn's first message older than this is taken for an earlier turn's: the turn is counted from when it was seen. */
const STALE_START_MS = 30 * 60_000

type Seen = Map<string, { busy: boolean; since?: number }>
type UserItem = Extract<Chat['items'][number], { kind: 'user' }>

/** When the turn began: as it was seen to start, or, for one already going when this page first saw it, its message. */
function startOf(items: Chat['items'], known: boolean, now: number) {
  if (known) return now
  const at = items.findLast((i): i is UserItem => i.kind === 'user' && !i.steered)?.at
  return at && at <= now && now - at < STALE_START_MS ? at : now
}

/**
 * What the app should show: each chat where one of the person's agents is working, or waiting on them (asking first),
 * oldest turn first. `activity` is what each chat is doing (merged as the lists merge it); `seen` remembers, between
 * calls, when each turn began.
 */
export function workingNow(
  chats: Record<string, Chat>,
  activity: Readonly<Record<string, ChatActivity | 'idle'>>,
  agents: readonly WorkingAgent[] | undefined,
  seen: Seen,
  now = Date.now(),
): NativeWork[] {
  const out: NativeWork[] = []
  const here = new Map(Object.values(chats).map(chat => [rowKey({ agent: chat.profile, id: chat.id }), chat]))
  const known = new Map([...here].map(([key, chat]) => [key, { id: chat.id, owner: chat.profile }]))
  for (const agent of agents ?? []) {
    const id = agent.lastChat?.id
    if (id) known.set(rowKey({ agent: agent.id, id }), { id, owner: agent.id })
  }
  for (const key of seen.keys()) if (!known.has(key)) seen.delete(key)
  for (const [key, { id, owner }] of known) {
    const state = activityFor(activity, owner, id)
    const chat = here.get(key)
    if (!state || state === 'idle') {
      if (chat) seen.set(key, { busy: false })
      else seen.delete(key)
      continue
    }
    const agent = agents?.find(a => a.id === owner)
    if (!agent) continue
    const was = seen.get(key)
    const since = was?.busy && was.since ? was.since : startOf(chat?.items ?? [], was !== undefined, now)
    seen.set(key, { busy: true, since })
    const hermes = hermesOf(agent.id)
    out.push({
      tag: chatTag(id),
      ...(hermes ? { hermes } : {}),
      agent: { id: agent.id, name: agent.name, hue: agent.hue, seed: agent.id },
      title: (chat ? chat.title : agent.lastChat?.title)?.trim() || 'New chat',
      href: chatHref({ id, profile: agent.id }),
      since,
      state: state === 'waiting' ? 'asking' : 'working',
    })
  }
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
  let said: string | undefined
  const speak = (again = false) => {
    if (stopped || !agents || !settled) return
    const { chats } = useChats.getState()
    const remote = { ...remoteActivities(useStatus.getState(), chats), ...extra }
    const now = workingNow(chats, mergeActivities(localActivities(chats), remote), agents, seen, clock())
    const words = JSON.stringify(now)
    if (words === said && !again) return
    said = words
    app.working?.(now)
  }
  const back = () => {
    if (stopped || page.visibilityState !== 'visible') return
    void refresh().finally(() => {
      if (!stopped && page.visibilityState === 'visible') speak(true)
    })
  }
  const stopChats = useChats.subscribe(() => speak())
  const stopStatus = useStatus.subscribe(() => speak())
  page.addEventListener('visibilitychange', back)
  void ready.finally(() => {
    if (stopped) return
    settled = true
    speak()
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
      stopStatus()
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
