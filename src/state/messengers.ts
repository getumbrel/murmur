// What Telegram, WhatsApp and Matrix have in common: how an agent is doing in one, and who it is there.

import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { listProfiles } from '@/hermes/compat'
import { hermesOf } from '@/hermes/instance'
import { api, HermesError, within } from '@/hermes/rest'
import { isSetUp, lookPath, type Look, type Messenger } from '@shared/messengers.ts'

/** Hermes's messaging routes can take 15s or more to answer; past this, they're not going to. */
export const SLOW_MS = 45_000

type State =
  /** Not set up. */
  | 'off'
  /** Saved; messaging is starting up or reconnecting. */
  | 'starting'
  | 'connected'
  /** Set up, but not working. */
  | 'problem'

export type MessengerStatus = { state: State; problem?: string }

/** How an agent is doing in one, as Hermes finds it. */
export async function look(agentId: string, on: Messenger): Promise<Look> {
  try {
    return await api.post<Look>(lookPath(on, agentId), {}, within(SLOW_MS))
  } catch (e) {
    // A Hermes that doesn't have it.
    if (e instanceof HermesError && e.status === 404 && /unknown messaging platform/i.test(e.message)) return { state: 'disabled' }
    throw e
  }
}

/** What that comes to, in words. `app` is what the messenger is called. */
export function statusOf(found: Look, app: string): MessengerStatus {
  if (!isSetUp(found)) return { state: 'off' }
  switch (found.state) {
    case 'connected':
      return { state: 'connected' }
    case 'pending_restart':
    case 'connecting':
    case 'starting':
    case 'retrying':
    case null:
    case undefined:
      return { state: 'starting' }
    case 'gateway_stopped':
      return { state: 'problem', problem: 'Messaging is switched off in Hermes.' }
    default:
      return { state: 'problem', problem: `${app} isn’t answering right now.` }
  }
}

/**
 * Who the agent is there. Hermes doesn't say, so it's noted in the agent's ui_meta (`key`) as it's set up. Nice to
 * have: when it can't be read, there's nothing in it.
 */
export async function noted(agentId: string, key: string): Promise<Partial<Record<string, string>>> {
  const agents = await listProfiles<{ name: string; is_default: boolean; ui_meta?: Record<string, unknown> | null }>(
    { include_sessions: false },
    hermesOf(agentId),
  ).catch(() => [])
  const note = agents.find((p) => p.name === agentId)?.ui_meta?.[key] ?? {}
  return Object.fromEntries(Object.entries(note).filter(([, said]) => said && typeof said === 'string'))
}

/** An agent's status in one. Re-checks every few seconds while it settles, and once a setup is `done`. */
export function useStatus<S extends MessengerStatus>(queryKey: readonly [string, string], read: () => Promise<S>, done?: string | boolean) {
  const qc = useQueryClient()
  // A finished setup changes what Hermes finds.
  useEffect(() => {
    if (done) void qc.invalidateQueries({ queryKey })
  }, [done, ...queryKey, qc])
  return useQuery({
    queryKey,
    queryFn: read,
    staleTime: 10_000,
    refetchInterval: (query) => (query.state.data?.state === 'starting' ? 3_000 : false),
  })
}
