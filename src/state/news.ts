// What's new in Murmur: the last release whose news was seen, which Murmur's
// server keeps once per Murmur (server/news.ts), so news seen on a phone isn't
// shown again on the computer.
//
//   GET  /murmur/news            → News
//   POST /murmur/news {version}  → News, with that release's news seen
//
// API for the screens:
//
//   useNews()          the record, react-query key ['murmur', 'news']. Asked once a visit; an error is no news.
//   useSeeNews()       (version) => that release's news has been seen (or, on a fresh Murmur, the release it started on).

import { useQuery, useQueryClient } from '@tanstack/react-query'

export type News = {
  /** The last release whose news was seen here; null when none has been. */
  seen: string | null
  /** A Murmur that started on this release (or later): it's all new, so there's no news to show. */
  fresh: boolean
}

export const newsKey = ['murmur', 'news'] as const

async function call(method: 'GET' | 'POST', body?: unknown): Promise<News> {
  const res = await fetch('/murmur/news', {
    method,
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = (await res.json().catch(() => null)) as News | null
  if (!res.ok || !data || typeof data.fresh !== 'boolean') throw new Error(`Murmur returned ${res.status}`)
  return data
}

export function useNews({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({ queryKey: newsKey, queryFn: () => call('GET'), staleTime: Infinity, refetchOnWindowFocus: false, retry: 1, enabled })
}

/** Said once, whatever the answer: news that couldn't be marked seen is at worst shown once more, on another visit. */
export function useSeeNews() {
  const qc = useQueryClient()
  return async (version: string) => {
    qc.setQueryData<News>(newsKey, { seen: version, fresh: false })
    try {
      qc.setQueryData(newsKey, await call('POST', { version }))
    } catch {
      // Kept as seen for this visit.
    }
  }
}
