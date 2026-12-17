import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from './rest'
import { rpc } from './gateway'
import { forgetMoves } from './compat'
import { rosterDetails } from './roster'
import { rosterQuery } from '@/state/agents'
import { askRead, markChatSeen, readOrder, sharedLook, useSeen } from '@/state/seen'
import { runOf } from '@/state/routines'

vi.mock('./gateway', () => ({ rpc: vi.fn(), gateway: {}, chatModel: () => 'gateway' }))
vi.mock('./rest', () => ({ api: { get: vi.fn() }, within: () => undefined, HermesError: Error }))

const get = vi.mocked(api.get)
const read = () => rosterQuery.queryFn({ client: new QueryClient() })

afterEach(() => {
  forgetMoves(null)
  get.mockReset()
  vi.unstubAllGlobals()
})

it('reads latest and main once for time, pin, source and marks, then asks only for fresh marks', async () => {
  const last = { id: 'run', preview: 'Rain', last_active: 30, message_count: 2 }
  const main = { id: 'first', resolved_id: 'main', last_active: 10, message_count: 2 }
  vi.mocked(rpc).mockResolvedValue({ profiles: [{ name: 'default', is_default: true, last_session: last, canonical_session: main }] })
  useSeen.setState({ since: { '': 1 }, seen: {}, shared: {} })
  const save = vi.fn()
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: save })
  get.mockImplementation(async path => {
    if (path.includes('/run?')) return { id: 'run', source: 'cron', cron_job_id: 'job', last_active: 40, last_read_at: 20 }
    if (path.includes('/main?')) return { id: 'main', pinned: 1, last_active: 15, last_read_at: 15 }
    return {}
  })
  const [agent] = await read()
  expect(agent).toMatchObject({ mainChatId: 'main', mainChatAt: 15_000, mainChatPinned: true, lastChat: { routine: true, at: 40_000 } })
  expect(await runOf('default', 'run')).toEqual({ routineId: 'job' })
  expect(get.mock.calls.filter(([url]) => url.startsWith('/api/sessions/'))).toHaveLength(2)
  expect(save.mock.calls.filter(([key]) => key === 'murmur:seen')).toHaveLength(1)
  expect(useSeen.getState().shared.run.at).toBe(20_000)
  get.mockClear().mockResolvedValue({ id: 'run', last_read_at: 40 })
  await read()
  expect(get.mock.calls.map(([url]) => url)).toEqual(['/api/sessions/run?profile=default'])
  expect(useSeen.getState().shared.run.at).toBe(40_000)
})

it('does not let an earlier detail acknowledge a later look on this device', async () => {
  const details = rosterDetails(null, () => true, readOrder)
  get.mockResolvedValue({ source: 'desktop', last_read_at: 10 })
  await details('default', 'late', 'move')
  markChatSeen('late')
  sharedLook('late')
  await askRead([{ id: 'late', at: 30_000, agent: 'default' }], details)
  expect(get).toHaveBeenCalledTimes(1)
  expect(useSeen.getState().shared.late.pending).toBe(true)
})

it('keeps a compacted run and its read mark under the id the roster asked for', async () => {
  const last = { id: 'old', preview: 'Rain', last_active: 30, message_count: 2 }
  vi.mocked(rpc).mockResolvedValue({ profiles: [{ name: 'default', is_default: true, last_session: last }] })
  useSeen.setState({ since: { '': 1 }, seen: {}, shared: {} })
  get.mockImplementation(async path => path.includes('/old?')
    ? { id: 'new', source: 'cron', cron_job_id: 'weather', last_active: 40, last_read_at: 40 }
    : {})
  const [first] = await read()
  const [again] = await read()
  expect(first.lastChat).toMatchObject({ routine: true, at: 40_000 })
  expect(again.lastChat).toEqual(first.lastChat)
  expect(await runOf('default', 'old')).toEqual({ routineId: 'weather' })
  expect(useSeen.getState().shared.old.at).toBe(40_000)
  expect(get.mock.calls.map(([url]) => url).filter(url => url.startsWith('/api/sessions/'))).toEqual(['/api/sessions/old?profile=default'])
})

it('retries failed and incomplete rows and leaves a replaced server alone', async () => {
  let here = true
  const details = rosterDetails(null, () => here)
  get.mockRejectedValueOnce(Error('gone')).mockResolvedValueOnce({ last_active: 3 })
    .mockResolvedValueOnce({ source: 'cron' }).mockResolvedValueOnce({ source: 'gui', last_read_at: 4 })
  await expect(details('ada', 'old', 'move')).rejects.toThrow()
  await details('ada', 'old', 'move')
  await expect(details('ada', 'old', 'source')).resolves.toMatchObject({ row: { source: 'cron' } })
  await expect(details('ada', 'old', 'last_read_at')).resolves.toMatchObject({ row: { last_read_at: 4 } })
  here = false
  await expect(details('ada', 'old', 'last_read_at')).rejects.toThrow()
  await expect(details('ada', 'other', 'source')).rejects.toThrow()
  expect(get).toHaveBeenCalledTimes(4)
})

it('keeps both move times on a warm roster even when more than 200 chats are current', async () => {
  useSeen.setState({ since: { '': Date.now() }, seen: {}, shared: {} })
  const profiles = Array.from({ length: 110 }, (_, i) => ({
    name: 'agent' + i, model: 'demo', last_session: { id: 'recent' + i, message_count: 2 },
    canonical_session: { id: 'main' + i, message_count: 2 },
  }))
  vi.mocked(rpc).mockResolvedValue({ profiles })
  get.mockResolvedValue({ last_active: 10, source: 'gui', pinned: false, last_read_at: 10 })
  await read()
  expect(get).toHaveBeenCalledTimes(220)
  await read()
  expect(get).toHaveBeenCalledTimes(220)
})
