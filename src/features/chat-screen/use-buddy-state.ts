import { useEffect, useRef, useState } from 'react'
import type { BuddyState } from '@/ui/buddy'
import type { ChatStatus } from '@/features/chat/types'

/**
 * The header's Buddy mirrors the chat: a little "done" bounce when a reply lands,
 * eyes on the composer while you type, and a soft pulse while it reads aloud.
 * `held`: what you said is waiting for the connection, so nothing's thinking about it yet.
 */
export function useBuddyState(
  status: ChatStatus | 'offline',
  { typing = false, speaking = false, held = false }: { typing?: boolean; speaking?: boolean; held?: boolean } = {},
): BuddyState {
  const [done, setDone] = useState(false)
  const prev = useRef(status)
  useEffect(() => {
    const wasBusy = prev.current === 'thinking' || prev.current === 'working'
    prev.current = status
    if (!wasBusy || status !== 'idle') return setDone(false)
    setDone(true)
    const t = setTimeout(() => setDone(false), 1600)
    return () => clearTimeout(t)
  }, [status])
  if (status === 'offline' || (status !== 'idle' && !held)) return status
  if (done) return 'done'
  if (speaking) return 'speaking'
  if (typing) return 'listening'
  return 'idle'
}
