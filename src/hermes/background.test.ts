import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from './rest'
import { background } from './background'
import { gateway, type GatewayEvent } from './gateway'
import { accessQuery, wireAccess } from '@/state/access'
import { setHermesIds } from './instance'
import { titleRows } from '@/state/search'

const qc = new QueryClient()
afterEach(() => {
  vi.restoreAllMocks()
  qc.clear()
})

it('leaves room on each Hermes and starts the deadline only when the read leaves the queue', async () => {
  setHermesIds(['env', 'away'])
  const start = vi.spyOn(AbortSignal, 'timeout')
  const read = async () => AbortSignal.timeout(5000)
  let release!: () => void
  const hold = new Promise<void>(done => { release = done })
  const first = background('ada', () => hold)
  const second = background('sky', () => hold)
  const next = background('atlas', read)
  expect(start).not.toHaveBeenCalled()
  await background('away~ada', read)
  expect(start).toHaveBeenCalledTimes(1)
  release()
  await Promise.all([first, second, next])
  expect(start).toHaveBeenCalledTimes(2)
})

it.each([99, 100, 101])('counts the full raw page of %i titles before filtering and dropping repeated pins', async count => {
  const get = vi.spyOn(api, 'get').mockImplementation(async path => {
    const offset = Number(new URL(path, 'http://test').searchParams.get('offset'))
    const sessions = Array.from({ length: Math.min(100, count - offset) }, (_, i) => ({ id: 'c' + (i + offset), archived: !offset && !i }))
    return { sessions: offset ? [...sessions, { id: 'c1' }] : sessions }
  })
  const rows = await titleRows(qc, 'ada')
  expect(rows).toHaveLength(count - 1)
  expect(rows.at(-1)?.id).toBe('c' + (count - 1))
  expect(get).toHaveBeenCalledTimes(count < 100 ? 1 : 2)
})

it('sends titles directly and shares the same read with the next word, even after it finishes', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue({ sessions: [{ id: 'one' }] })
  const first = Promise.all(['ada', 'atlas', 'sky'].map(agent => titleRows(qc, agent)))
  const next = titleRows(qc, 'ada')
  expect(get).toHaveBeenCalledTimes(3)
  const [ada] = await first
  expect(await next).toBe(ada)
  expect(await titleRows(qc, 'ada')).toBe(ada)
  expect(get).toHaveBeenCalledTimes(3)
})

it('checks pairing on an event even with both places taken, then keeps the minute check', async () => {
  vi.useFakeTimers()
  const get = vi.spyOn(api, 'get').mockResolvedValue({ pending: [], approved: [] })
  let emit!: Parameters<typeof gateway.onEvent>[0]
  vi.spyOn(gateway, 'onEvent').mockImplementation(handler => {
    emit = handler
    return () => {}
  })
  wireAccess(qc)
  let release!: () => void
  const hold = new Promise<void>(done => { release = done })
  const held = ['ada', 'sky'].map(agent => background(agent, () => hold))
  const observer = new QueryObserver(qc, accessQuery('atlas', true))
  const off = observer.subscribe(() => {})
  try {
    expect(get).not.toHaveBeenCalled()
    emit({ type: 'pairing.changed' } as GatewayEvent)
    await vi.advanceTimersByTimeAsync(300)
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0]).toBe('/api/pairing?profile=atlas')
    release()
    await Promise.all(held)
    await vi.advanceTimersByTimeAsync(1)
    expect(get).toHaveBeenCalledTimes(1)
    expect(observer.options.refetchInterval).toBe(60_000)
    await observer.refetch()
    expect(get).toHaveBeenCalledTimes(2)
  } finally {
    release()
    off()
    vi.useRealTimers()
  }
})
