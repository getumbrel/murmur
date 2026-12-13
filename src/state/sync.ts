// Hermes broadcasts `sessions.changed` whenever any chat list changes (ours or
// another app's), a routine's run included. Refresh the lists, gently: it
// fires several times per turn. They wait to hear which chats are mid-turn
// first, so one that has just started working is held in place rather than
// jumping ahead (state/status.ts). An agent saving a login mid-chat refreshes
// its passwords the same way.

import type { QueryClient } from '@tanstack/react-query'
import { gateway, type GatewayEvent } from '@/hermes/gateway'
import { refreshActivity } from '@/state/status'
import { hermesOf, profileOf } from '@/hermes/instance'
import { SAID_WHOLE_MS } from '@shared/said.ts'

/** Hermes 0.22's `browser_vault` with action save_login, or 0.21's `browser_vault_save_login`. */
const savedLogin = (name: string, args: unknown) =>
  name === 'browser_vault_save_login' ||
  (name === 'browser_vault' && (args as { action?: unknown } | null | undefined)?.action === 'save_login')

export function wireSessionLists(qc: QueryClient) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const later = new Map<string, ReturnType<typeof setTimeout>>()
  gateway.onEvent((ev) => {
    if (ev.type === 'tool.complete') {
      const done = (ev as GatewayEvent<'tool.complete'>).payload
      if (done && savedLogin(done.name, done.args)) void qc.invalidateQueries({ queryKey: ['vault'] })
    }
    if (ev.type !== 'sessions.changed') return
    // A take-back needn't move the chat into the newest dozen. Ask once more after
    // the server's full-list interval, even if this was the last event of the day.
    const { profiles, changes, full_refresh } = (ev as GatewayEvent<'sessions.changed'>).payload ?? {}
    const affected = new Set([...(profiles ?? []), ...(changes ?? []).map((c) => c.profile)])
    for (const { queryKey } of qc.getQueryCache().findAll({ queryKey: ['chats'], type: 'active' })) {
      const [, agent, what] = queryKey
      if (what !== 'said' || typeof agent !== 'string') continue
      if (ev.hermes && hermesOf(agent) !== ev.hermes) continue
      if (!full_refresh && affected.size && !affected.has(profileOf(agent))) continue
      clearTimeout(later.get(agent))
      later.set(agent, setTimeout(() => {
        later.delete(agent)
        void qc.invalidateQueries({ queryKey, exact: true })
      }, SAID_WHOLE_MS + 400))
    }
    clearTimeout(timer)
    timer = setTimeout(async () => {
      await refreshActivity()
      void qc.invalidateQueries({ queryKey: ['chats'] })
      void qc.invalidateQueries({ queryKey: ['routine-runs'] })
      void qc.invalidateQueries({ queryKey: ['routine-job-runs'] })
    }, 400)
  })
}
