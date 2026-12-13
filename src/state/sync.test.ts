import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { gateway, type GatewayEvent } from '@/hermes/gateway'
import { wireSessionLists } from './sync'

vi.mock('@/state/status', () => ({ refreshActivity: async () => {} }))

const client = new QueryClient()
function listen() {
  vi.useFakeTimers()
  let emit!: Parameters<typeof gateway.onEvent>[0]
  vi.spyOn(gateway, 'onEvent').mockImplementation((fn) => {
    emit = fn
    return () => {}
  })
  wireSessionLists(client)
  return (payload: object) => emit({ type: 'sessions.changed', payload } as GatewayEvent)
}

afterEach(() => {
  client.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each([{}, { changes: [{ profile: 'default', seq: 1, session_ids: ['older', 'archived'] }] }])(
  'rechecks older and archived lines after a single change with no focus or polling (%j)', async (event) => {
    const emit = listen()
    const start = Date.now()
    const queryFn = vi.fn(() => {
      const line = Date.now() - start >= 60_000 ? 'Earlier' : 'Withdrawn'
      return { said: { older: line, archived: line }, reading: false }
    })
    const observer = new QueryObserver(client, { queryKey: ['chats', 'default', 'said'], queryFn })
    const off = observer.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(3000)
    emit(event)
    await vi.advanceTimersByTimeAsync(500)
    expect(observer.getCurrentResult().data?.said.older).toBe('Withdrawn')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(observer.getCurrentResult().data?.said).toEqual({ older: 'Earlier', archived: 'Earlier' })
    expect(queryFn).toHaveBeenCalledTimes(3)
    off()
  },
)
