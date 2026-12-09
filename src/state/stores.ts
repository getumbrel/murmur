// Which stores have Murmur's app, and which of their arrivals have been
// announced here, which Murmur's server keeps once per Murmur
// (server/stores.ts), so the apps' arrival seen on a phone isn't announced
// again on the computer. (Which stores are open also comes with Devices,
// `useAnywhere`, which is what everything that offers the app goes by.)
//
//   GET  /murmur/stores                      → Stores
//   POST /murmur/stores {announced: [store]} → Stores, with those announced
//
// API for the screens:
//
//   useStores()        the record, react-query key ['murmur', 'stores']. An error is no news.
//   useAnnounce()      (stores) => their arrival has been announced.

import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { AppStore } from '@shared/native-app'

type ByStore = Record<AppStore, boolean>
export type Stores = { open: ByStore; announced: ByStore }

export const storesKey = ['murmur', 'stores'] as const

async function call(method: 'GET' | 'POST', body?: unknown): Promise<Stores> {
  const res = await fetch('/murmur/stores', {
    method,
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = (await res.json().catch(() => null)) as Stores | null
  if (!res.ok || !data?.open || !data.announced) throw new Error(`Murmur returned ${res.status}`)
  return data
}

/** The stores as they were when last asked; `enabled` once there's a reason to. */
export function useStores({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({ queryKey: storesKey, queryFn: () => call('GET'), staleTime: Infinity, refetchOnWindowFocus: false, retry: 1, enabled })
}

/** Said once, whatever the answer: an arrival that couldn't be marked is at worst announced once more, on another visit. */
export function useAnnounce() {
  const qc = useQueryClient()
  return async (stores: AppStore[]) => {
    const now = qc.getQueryData<Stores>(storesKey)
    if (now) qc.setQueryData<Stores>(storesKey, { ...now, announced: { ...now.announced, ...Object.fromEntries(stores.map((s) => [s, true])) } })
    try {
      qc.setQueryData(storesKey, await call('POST', { announced: stores }))
    } catch {
      // Kept as announced for this visit.
    }
  }
}
