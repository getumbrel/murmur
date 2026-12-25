// Hermes broadcasts `sessions.changed` whenever any chat list changes (ours or
// another app's), a routine's run included. Refresh the lists, gently: it
// fires several times per turn. They wait to hear which chats are mid-turn
// first, so one that has just started working is held in place rather than
// jumping ahead (state/status.ts). An agent saving a login mid-chat refreshes
// its passwords the same way. And what couldn't be read while Hermes was out
// of reach is asked for again the moment it's back.

import type { Query, QueryClient } from '@tanstack/react-query'
import { gateway, type GatewayEvent } from '@/hermes/gateway'
import { refreshActivity } from '@/state/status'
import { agentIdOn, firstHermes, hermesOf, profileOf } from '@/hermes/instance'
import { changeChatName, changeHomePin, homePagesFor } from '@/state/search'
import { agentsKey, forgetAgent } from './agents'
import { hearTabs } from './tabs'
import { chatGone, chatPlaced, getChat, showChatTitle, useChats, type Chat } from '@/state/chats'
import type { Listing } from '@/features/home/windows'
import { SAID_WHOLE_MS } from '@shared/said.ts'

const savedLogin = (name: string, args: unknown) =>
  name === 'browser_vault' && (args as { action?: unknown } | null | undefined)?.action === 'save_login'

export function wireSessionLists(qc: QueryClient) {
  hearTabs((agent, change) => {
    if (change.kind === 'deleted') {
      chatGone(change.id, agent)
      changeChatName(qc, agent, change.id)
    } else if (change.kind === 'renamed') {
      showChatTitle(change.id, agent, change.title)
      changeChatName(qc, agent, change.id, change.title)
    } else if (change.kind === 'pinned') {
      changeHomePin(qc, agent, change.id, change.pinned)
      void qc.invalidateQueries(homePagesFor(agent))
      void qc.invalidateQueries({ queryKey: ['chats', agent, 'activity'] })
    } else if (change.kind === 'agent-deleted') {
      void forgetAgent(agent, qc, false, change.revision)
    } else if (change.kind === 'roster') {
      void qc.invalidateQueries({ queryKey: agentsKey })
    }
  })
  // A list refreshed on return can have a newer name than the open chat.
  // Keep a name heard live while it was on the way. Ignore edits to the cache
  // itself and names standing in for chats Hermes hasn't titled yet. And one
  // moved into a project, or out of it, on another device is there here too.
  const asWas = new WeakMap<Query, Map<string, { title?: string; place?: Chat['place'] }>>()
  qc.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return
    const { action, query } = event
    const [kind, agent, what] = query.queryKey
    if (kind !== 'chats' || typeof agent !== 'string' || (what !== undefined && what !== 'archived')) return
    if (action.type === 'fetch') {
      const open = Object.values(useChats.getState().chats).filter((c) => c.profile === agent)
      asWas.set(query, new Map(open.map(({ id, title, place }) => [id, { title, place }])))
    } else if (action.type === 'success' && !action.manual && Array.isArray(action.data)) {
      const before = asWas.get(query)
      asWas.delete(query)
      if (!before?.size) return
      for (const { id, title, fallback, project, cwd } of action.data) {
        const was = before.get(id)
        const now = getChat(id)
        if (!was || !now) continue
        if (!fallback && title && was.title && was.title === now.title) showChatTitle(id, agent, title)
        if (now.place && was.place === now.place && (now.place.project !== project || now.place.cwd !== cwd)) chatPlaced(id, { project, cwd })
      }
    }
  })
  // (Not what's never asked twice by itself: a look at an email account is a real sign-in.)
  const missed = ({ state, options }: Query) => state.fetchFailureCount > 0 && options.retry !== false
  gateway.onState((state) => {
    if (state === 'open') void qc.refetchQueries({ type: 'active', predicate: missed })
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const later = new Map<string, ReturnType<typeof setTimeout>>()
  let events: GatewayEvent[] = []
  let servers = new Set<string | null>()
  let coarse = new Set<string | null>()
  let owners = new Set<string>()
  let changed = new Map<string, Set<string>>()
  gateway.onEvent((ev) => {
    if (ev.type === 'tool.complete') {
      const done = (ev as GatewayEvent<'tool.complete'>).payload
      if (done && savedLogin(done.name, done.args)) void qc.invalidateQueries({ queryKey: ['vault'] })
    }
    if (ev.type !== 'sessions.changed') return
    // A take-back needn't move the chat into the newest dozen. Ask once more after
    // the server's full-list interval, even if this was the last event of the day.
    const server = ev.hermes ?? firstHermes()
    events.push(ev)
    servers.add(server)
    const { profiles, changes, full_refresh } = (ev as GatewayEvent<'sessions.changed'>).payload ?? {}
    const affected = new Set([...(profiles ?? []), ...(changes ?? []).map((c) => c.profile)])
    if (full_refresh || !affected.size) coarse.add(server)
    for (const name of affected) owners.add(agentIdOn(server, name))
    const matches = (agent: string) =>
      hermesOf(agent) === server && (full_refresh || !affected.size || affected.has(profileOf(agent)))
    for (const change of changes ?? []) {
      const agent = agentIdOn(ev.hermes, change.profile)
      const ids = changed.get(agent) ?? new Set<string>()
      for (const id of change.session_ids ?? []) ids.add(id)
      changed.set(agent, ids)
      for (const id of change.deleted_ids ?? []) {
        chatGone(id, agent)
        changeChatName(qc, agent, id)
      }
    }
    // Title pages are only consulted by search. An invalidated page can still
    // be read offline, so discard it as soon as its chats change.
    qc.removeQueries({ queryKey: ['chat-titles'], predicate: (q) => matches(String(q.queryKey[1])) })
    for (const { queryKey } of qc.getQueryCache().findAll({ queryKey: ['chats'], type: 'active' })) {
      const [, agent, what] = queryKey
      if (what !== 'said' || typeof agent !== 'string') continue
      if (!matches(agent)) continue
      clearTimeout(later.get(agent))
      later.set(agent, setTimeout(() => {
        later.delete(agent)
        void qc.invalidateQueries({ queryKey, exact: true })
      }, SAID_WHOLE_MS + 400))
    }
    clearTimeout(timer)
    timer = setTimeout(async () => {
      const pages = servers
      const all = coarse
      const named = owners
      servers = new Set()
      coarse = new Set()
      owners = new Set()
      const affected = (agent: unknown) => typeof agent === 'string' && (all.has(hermesOf(agent)) || named.has(agent))
      const batch = changed
      changed = new Map()
      const changes = events
      events = []
      await refreshActivity(changes)
      qc.removeQueries({ queryKey: ['search'], type: 'inactive' })
      void qc.invalidateQueries({ queryKey: ['search'] })
      const home = { queryKey: ['home-pages'], predicate: ({ queryKey: [, server, owner] }: Query) =>
        pages.has(server as string | null) && (!owner || affected(owner)) }
      qc.setQueriesData<Listing>(home, listing => {
        const source = listing?.parts[0]
        if (!source || listing.individual) return
        const ids = new Set(listing.changed)
        if (all.has(source.server) || listing.changed === null) return { ...listing, changed: null }
        for (const agent of named) {
          if (hermesOf(agent) !== source.server || (source.owner && source.owner !== agent)) continue
          const changes = batch.get(agent)
          if (!changes?.size) return { ...listing, changed: null }
          for (const id of changes) ids.add(id)
        }
        return { ...listing, changed: [...ids] }
      })
      void qc.invalidateQueries(home)
      void qc.invalidateQueries({
        queryKey: ['chats'],
        predicate: ({ queryKey: [, agent, what], state }) => {
          // Leave older pages in place when only a recent chat changed.
          if (what === 'home' || !affected(agent)) return false
          if (what !== 'older' && what !== 'said-before') return true
          const ids = batch.get(String(agent))
          if (!ids?.size || all.has(hermesOf(String(agent)))) return true
          const data = state.data as { said?: object; pages?: { sessions: { id: string }[] }[] } | undefined
          return what === 'older'
            ? !!data?.pages?.some(page => page.sessions.some(row => ids.has(row.id)))
            : Object.keys(data?.said ?? {}).some(id => ids.has(id))
        },
      })
      // An inactive list can still supply names to offline search. Only ask again
      // for lists that actually hold a row Hermes said changed.
      void qc.refetchQueries({
        queryKey: ['chats'],
        type: 'inactive',
        predicate: ({ queryKey: [, agent, what], state, options }) => {
          const ids = batch.get(String(agent))
          if (!ids?.size || typeof options.queryFn !== 'function') return false
          if (what !== undefined && what !== 'archived' && what !== 'activity') return false
          const rows = what === 'activity' ? (state.data as { pinned?: unknown } | undefined)?.pinned : state.data
          return Array.isArray(rows) && rows.some((row) => ids.has(row.id))
        },
      })
      for (const kind of ['routine-runs', 'routine-job-runs'])
        void qc.invalidateQueries({ queryKey: [kind], predicate: q => affected(q.queryKey[1]) })
    }, 400)
  })
}
