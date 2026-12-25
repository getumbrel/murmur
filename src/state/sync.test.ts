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

it('asks again for what couldn’t be read while Hermes was away, once it’s back', async () => {
  let turn!: Parameters<typeof gateway.onState>[0]
  vi.spyOn(gateway, 'onState').mockImplementation((fn) => {
    turn = fn
    return () => {}
  })
  listen()
  let away = true
  const read = vi.fn(async (name: string) => {
    if (away && name !== 'fine') throw new Error('Away')
    return name
  })
  const names = ['fine', 'given up', 'about to be asked', 'never twice', 'off screen']
  const off = names.map((name) => {
    client.setQueryData([name], 'as it was')
    return new QueryObserver(client, {
      queryKey: [name],
      queryFn: () => read(name),
      retry: name === 'never twice' ? false : 1,
      retryDelay: name === 'about to be asked' ? 60_000 : 1000,
    }).subscribe(() => {})
  })
  off[4]()
  await vi.advanceTimersByTimeAsync(5000)
  away = false
  read.mockClear()
  turn('closed', null)
  expect(read).not.toHaveBeenCalled()
  turn('open', null)
  await vi.advanceTimersByTimeAsync(0)
  expect(read.mock.calls.flat()).toEqual(['given up', 'about to be asked'])
  off.forEach((stop) => stop())
})

it('refreshes an inactive list that holds a renamed chat when another device changes it', async () => {
  const emit = listen()
  const key = ['chats', 'default']
  let title = 'Before'
  await client.fetchQuery({ queryKey: key, queryFn: () => [{ id: 'c', title }] })
  title = 'After'
  emit({ changes: [{ profile: 'default', seq: 1, session_ids: ['c'] }] })
  emit({ changes: [{ profile: 'other', seq: 1, session_ids: ['different'] }] })
  await vi.advanceTimersByTimeAsync(500)
  expect(client.getQueryData(key)).toEqual([{ id: 'c', title: 'After' }])
})

it('forgets deleted rows from both changes in a burst, including inactive title pages', async () => {
  const emit = listen()
  for (const profile of ['default', 'other']) {
    const rows = [{ id: 'gone', title: 'Old', message_count: 1 }]
    client.setQueryData(['chat-titles', profile], rows)
    client.setQueryData(['chats', profile, 'archived'], rows)
    emit({ changes: [{ profile, seq: 1, deleted_ids: ['gone'] }] })
  }
  await vi.advanceTimersByTimeAsync(500)
  for (const profile of ['default', 'other']) {
    expect(client.getQueryData(['chat-titles', profile]) ?? []).toEqual([])
    expect(client.getQueryData(['chats', profile, 'archived'])).toEqual([])
  }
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

it('leaves earlier windows alone while a recent chat changes', async () => {
  const emit = listen()
  const sessions = Array.from({ length: 180 }, (_, i) => ({ id: String(60 + i) }))
  const read = vi.fn(() => ({ pages: [{ sessions }] }))
  const lines = vi.fn(() => ({ said: { '150': { text: 'Later' } } }))
  const off = new QueryObserver(client, { queryKey: ['chats', 'default', 'older'], queryFn: read }).subscribe(() => {})
  const stop = new QueryObserver(client, { queryKey: ['chats', 'default', 'said-before', 100], queryFn: lines }).subscribe(() => {})
  await vi.advanceTimersByTimeAsync(10)
  for (const id of ['1', '1', '150']) {
    emit({ changes: [{ profile: 'default', session_ids: [id] }] })
    await vi.advanceTimersByTimeAsync(500)
    expect(read).toHaveBeenCalledTimes(id === '1' ? 1 : 2)
    expect(lines).toHaveBeenCalledTimes(id === '1' ? 1 : 2)
  }
  off()
  stop()
})

it('caps background reads after one named chat changes', async () => {
  const emit = listen()
  const asks: string[] = []
  const off = []
  for (let i = 0; i < 12; i++) {
    const agent = 'a' + i
    const queryKey = ['chats', agent, 'said']
    off.push(
      new QueryObserver(client, {
        queryKey,
        queryFn: async () => {
          asks.push(agent)
          return { said: {}, reading: false, tag: 'same' }
        },
      }).subscribe(() => {}),
    )
  }
  await vi.advanceTimersByTimeAsync(10)
  asks.length = 0
  emit({ changes: [{ profile: 'a3', session_ids: ['question'] }] })
  await vi.advanceTimersByTimeAsync(500)
  off.forEach((f) => f())
  expect(asks).toEqual(['a3'])
})
