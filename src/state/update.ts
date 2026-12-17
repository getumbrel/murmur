// Home asks on each visit and whenever Murmur comes back to the screen.
// Only Murmur on an Umbrel can have an update here. No answer means no nudge.

import { useQuery } from '@tanstack/react-query'
import { umbrelOf } from './umbrel-mcp'

export async function murmurUpdate(): Promise<string | null> {
  try {
    const res = await fetch('/murmur/update', { method: 'GET', cache: 'no-store', signal: AbortSignal.timeout(20_000) })
    if (!res.ok) return null
    const data = (await res.json()) as { newer?: unknown } | null
    return typeof data?.newer === 'string' && /^[\w.+-]{1,32}$/.test(data.newer) ? data.newer : null
  } catch {
    return null
  }
}

export function useMurmurUpdate(): string | null {
  return useQuery({ queryKey: ['murmur', 'update'], queryFn: murmurUpdate, retry: false }).data ?? null
}

/** The store on the Umbrel Murmur lives on, however this device reaches it. */
export const murmurInStore = (): string => `${umbrelOf(undefined).origin}/app-store/murmur`
