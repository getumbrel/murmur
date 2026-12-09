// Anywhere: how Murmur's own app on a phone reaches this Murmur, at home and
// away. Murmur's server keeps it (server/anywhere.ts, docs/ANYWHERE.md):
// whether it's on, and the phones that may come in. A phone comes to be one
// of them by a code. Murmur's app is the phone's half.
//
//   GET    /murmur/anywhere              → Anywhere (with which stores the app can be got from yet)
//   PUT    /murmur/anywhere {on}         → Anywhere, turned on or off (off keeps the phones)
//   DELETE /murmur/anywhere/phones/<id>  → Anywhere, without that phone
//   POST   /murmur/anywhere/code         → Code: a one-time code that lets a phone in, good for ten minutes
//
// API for the screens:
//
//   useAnywhere({ every? })   where it stands, react-query key ['murmur', 'anywhere'].
//                             `every`: ask again that often (ms), for a screen waiting on a phone.
//   useAnywhereActions()      turn (on or off) and forget (a phone), as mutations that settle the answer.
//   newCode()                 a new code; the last one stops working.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { SESSION_CHECK } from '@/hermes/rest'
import type { AppStore } from '@shared/native-app'

export type Phone = {
  /** Its own id: 64 hex. */
  id: string
  name: string
  /** When it was added, and when it last came or went (ms since epoch). */
  added: number
  seen: number | null
  /** Connected right now. */
  here: boolean
}

/** Which stores Murmur's app can be got from yet (server/stores.ts): it's offered only from those. */
export type StoresOpen = Record<AppStore, boolean>

export type Anywhere = (
  /** This Murmur can't do it (the desktop app, say): nothing is offered. */
  | { available: false }
  | {
      available: true
      on: boolean
      /** This Murmur's own id, while it's on. */
      id?: string
      relay: string | null
      port: number
      phones: Phone[]
    }
) & { stores?: StoresOpen }

export type Code = {
  /** What's scanned or pasted: murmur://anywhere/… */
  code: string
  /** When it stops working (ms since epoch). */
  expires: number
}

export const anywhereKey = ['murmur', 'anywhere'] as const

const ROOT = '/murmur/anywhere'
const UNREACHABLE = 'Can’t reach Murmur. Check your connection, then try again.'

async function murmur<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method,
      cache: 'no-store',
      // (A code can take a few seconds the first time: Anywhere is turning on.)
      signal: AbortSignal.timeout(20_000),
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new Error(UNREACHABLE)
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null
  if (res.status === 401 && data?.error === 'signed_out') window.dispatchEvent(new Event(SESSION_CHECK))
  if (!res.ok || !data) throw new Error(`Murmur returned ${res.status}`)
  return data
}

/** While a store the app isn't in yet could open, an open page asks this often, so the app is offered there when it does. */
const STORES_EVERY_MS = 15 * 60_000

/** Where Anywhere stands. `every`: ask again that often, while a screen is waiting on a phone. */
export function useAnywhere({ every }: { every?: number } = {}) {
  return useQuery({
    queryKey: anywhereKey,
    queryFn: () => murmur<Anywhere>('GET', ROOT),
    staleTime: 10_000,
    refetchInterval: (query) => every ?? (query.state.data?.available && !(query.state.data.stores?.ios && query.state.data.stores.android) ? STORES_EVERY_MS : false),
    retry: 1,
  })
}

/** Turning it on or off, and forgetting a phone. Each settles the answer every screen reads. */
export function useAnywhereActions() {
  const qc = useQueryClient()
  const settle = (next: Anywhere) => qc.setQueryData(anywhereKey, next)
  const turn = useMutation({ mutationFn: (on: boolean) => murmur<Anywhere>('PUT', ROOT, { on }), onSuccess: settle })
  const forget = useMutation({ mutationFn: (id: string) => murmur<Anywhere>('DELETE', `${ROOT}/phones/${id}`), onSuccess: settle })
  return { turn, forget }
}

/** A new code for a phone to scan or paste. Making one stops the last from working. */
export const newCode = () => murmur<Code>('POST', `${ROOT}/code`)
