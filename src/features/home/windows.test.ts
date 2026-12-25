import { expect, it, vi } from 'vitest'
import type { Page } from '@/features/agent-page/pages'
import { api, HermesError } from '@/hermes/rest'
import { frontier, readListing, readWindows, usable } from './windows'
import { directChats, mergeFeed, shelves } from './feed'

vi.mock('@/lib/transitions', () => ({}))
let up = true
vi.mock('@/hermes/gateway', async original => ({ ...await original<typeof import('@/hermes/gateway')>(), isOpen: () => up }))

const owner = { id: 'sky', name: 'Sky', isDefault: true, hue: 25, role: '' }
const rows = Array.from({ length: 530 }, (_, i) => ({ id: 'n'+i, last_active: 600-i, profile: 'sky', message_count: 1 }))
const source = { server: null, owner: owner.id }
const page = (list: typeof rows) => async (offset: number, limit: number) => ({ sessions: list.slice(offset, offset+limit), total: list.length })

it.each([source, { server: null }])('shows a pin beyond the first two pages and forgets it on refresh for %o', async (from) => {
  const list = rows.slice(0, 140)
  const last = list.at(-1)!
  let pinned = true
  const read = async (offset: number, limit: number) => {
    const sessions = list.slice(offset, offset + limit)
    if (pinned && !sessions.includes(last)) sessions.push(last)
    return { sessions: sessions.map(row => ({ ...row, pinned: pinned && row === last })), total: list.length }
  }
  let parts = await readWindows(from, [], false, read)
  const shown = () => shelves(mergeFeed(directChats(parts, [owner]), [], frontier(parts).cutoff, new Set(), {}), 600000)
  expect(shown()[0]).toMatchObject({ label: 'Pinned', items: [{ id: last.id }] })
  expect(shown()[1].items).toHaveLength(60)
  while (frontier(parts).next.length) parts = await readWindows(from, parts, true, read)
  expect(shown().flatMap(s => s.items).filter(c => c.id === last.id)).toHaveLength(1)
  pinned = false
  const refresh = vi.fn(read)
  parts = await readWindows(from, parts, false, refresh, [])
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(shown().map(s => s.label)).toEqual(['Today'])
  expect(shown()[0].items.map(c => c.id)).toEqual(list.map(r => r.id))
})

it('keeps every conversation past the 500th, including another owner and an extra pin', async () => {
  const read = page(rows)
  let parts = await readWindows(source, [], false, read)
  parts[0].page.sessions.push({...rows[529], pinned: true})
  while (frontier(parts).next.length) parts = await readWindows(source, parts, true, read)
  const second = { ...source, owner: 'b' }
  const other = await readWindows(second, [], false, page([{...rows[0], id:'b1',profile:'b'}]))
  expect(directChats([...parts,...other], [owner,{...owner,id:'b'}])).toHaveLength(531)
})

it('catches a shifted boundary and only refreshes the start when its last row is unchanged', async () => {
  const before = rows.slice(0,121)
  const after = before.slice(1)
  const first = await readWindows(source, [], false, page(before))
  const two = await readWindows(source, first, true, page(after))
  expect(directChats(two,[owner]).map(c=>c.id)).toEqual(after.map(c=>c.id))
  const read = vi.fn(page(rows))
  let parts = await readWindows(source, [], false, read)
  for (let i=0;i<3;i++) parts = await readWindows(source, parts, true, read)
  read.mockClear()
  expect(await readWindows(source, parts, false, read, ['n1'])).toEqual(parts)
  expect(read).toHaveBeenCalledTimes(1)
})

it('switches incomplete combined answers to ordinary reads and respects an individual denial', async () => {
  for (const bad of [{}, {sessions: [{}]}, {sessions: rows.slice(0,4),total:70},
    {sessions:[{...rows[1], profile:undefined}],total:1}, {sessions:[],total:0,errors:[{}]}]) {
    expect(usable(bad as never,0,60,true)).toBe(false)
  }
  const get = vi.spyOn(api,'get').mockRejectedValue(new HermesError(403,'denied'))
  try {
    const signal = new AbortController().signal
    expect(await readListing({server:null},[],false,signal)).toMatchObject({individual:true})
    await expect(readListing(source,[],false,signal)).rejects.toMatchObject({status:403})
    get.mockResolvedValueOnce({sessions:[{...rows[0],profile:undefined}],total:1})
    const {parts} = await readListing(source,[],false,signal)
    expect(parts[0].page.sessions[0].profile).toBe('sky')
  } finally { get.mockRestore() }
})

it('leaves the combined list only for a Hermes that can’t give it, not for one that couldn’t be asked', async () => {
  const get = vi.spyOn(api, 'get')
  const late = vi.spyOn(AbortSignal, 'timeout')
  const ask = () => readListing({ server: null }, [], false, new AbortController().signal)
  try {
    for (const status of [404, 500]) {
      get.mockRejectedValueOnce(new HermesError(status, ''))
      expect(await ask()).toMatchObject({ individual: true })
    }
    // Murmur out of reach, and Hermes out of Murmur's.
    for (const status of [0, 502]) {
      get.mockRejectedValueOnce(new HermesError(status, ''))
      await expect(ask()).rejects.toMatchObject({ status })
    }
    // Too long a wait: for a Hermes that's there, and for one that isn't.
    late.mockReturnValue(AbortSignal.abort())
    get.mockRejectedValue(new HermesError(0, ''))
    expect(await ask()).toMatchObject({ individual: true })
    up = false
    await expect(ask()).rejects.toMatchObject({ status: 0 })
  } finally {
    up = true
    get.mockRestore()
    late.mockRestore()
  }
})

it('keeps the combined prefix while a slower individual list catches up', async () => {
  const signal = new AbortController().signal
  const combined = { server: null }
  const list = rows.slice(0, 135)
  const one = await readWindows(combined, [], false, page(list))
  const two = await readWindows(combined, one, true, page(list))
  const visible = (parts: typeof two) =>
    mergeFeed(directChats(parts, [owner]), [], frontier(parts).cutoff, new Set(), {}).map(r => r.id)
  const trace = [visible(two)]
  const get = vi.spyOn(api, 'get')
  try {
    get.mockResolvedValueOnce({ sessions: list.slice(119), total: 137 })
    const fallback = await readListing(combined, two, true, signal)
    expect(fallback.individual).toBe(true)
    trace.push(visible(fallback.parts))
    let release!: (page: Page) => void
    const delayed = new Promise<Page>(resolve => { release = resolve })
    get.mockResolvedValueOnce(await page(list)(0, 60)).mockReturnValueOnce(delayed)
    const next = readListing(source, [], false, signal, fallback.parts)
      .then(answer => trace.push(visible(answer.parts)))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(trace).toEqual([visible(two), visible(two)])
    release(await page(list)(59, 61))
    await next
    expect(trace[2]).toEqual(visible(two))
    expect(get).toHaveBeenCalledTimes(3)
  } finally {
    get.mockRestore()
  }
})

it('refreshes an older title on an unchanged boundary', async () => {
  const list = rows.slice(0, 120).map((r) => ({ ...r, title: 'original' }))
  const parts = await readWindows(source, await readWindows(source, [], false, page(list)), true, page(list))
  const renamed = list.map((r) => (r.id === 'n80' ? { ...r, title: 'new title' } : r))
  const read = vi.fn(page(renamed))
  const result = await readWindows(source, parts, false, read)

  expect(directChats(result, [owner]).find((c) => c.id === 'n80')?.title).toBe('new title')
})

it('rechecks just the named older page and the head while offsets are stable', async () => {
  let parts = await readWindows(source, [], false, page(rows))
  for (let i = 0; i < 3; i++) parts = await readWindows(source, parts, true, page(rows))
  const read = vi.fn(page(rows.map(r => r.id === 'n145' ? { ...r, title: 'Beach plans' } : r)))
  const fresh = await readWindows(source, parts, false, read, ['n145'])
  expect(read.mock.calls).toEqual([[0, 60], [120, 60]])
  expect(fresh[2].page.sessions[25].title).toBe('Beach plans')
})

it.each([source, { server: null }])('keeps a chat that moves up to a skipped page on %o', async from => {
  const list = rows.slice(0, 150)
  let parts = await readWindows(from, [], false, page(list))
  while (frontier(parts).next.length) parts = await readWindows(from, parts, true, page(list))

  const moved = list.map(r => r.id === 'n135' ? { ...r, last_active: 520.5 } : r)
    .sort((a, b) => b.last_active - a.last_active)
  const fresh = await readWindows(from, parts, false, page(moved), ['n135'])
  const visible = mergeFeed(directChats(fresh, [owner]), [], frontier(fresh).cutoff, new Set(), {})
  expect(visible.map(row => row.id)).toEqual(moved.map(row => row.id))
  expect(frontier(fresh).next).toEqual([])
})
