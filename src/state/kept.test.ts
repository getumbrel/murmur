import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Helpers } from '@/features/chat/helpers'
import type { ChatItem } from '@/features/chat/types'
import { QueryClient } from '@tanstack/react-query'
import { keepChat, keptChat, keepLists, rewriteKeptList } from './kept'
import { forgetSaid, forgetUnknown, watchSaid } from './said'

// The lists and conversations this device keeps for when nothing can be reached, over a
// stand-in for the browser's storage that holds what's put in it.

type Range = { lower: string; upper: string }
type Row = { key: string; queryKey: unknown[]; data: unknown }

/** Just enough of IndexedDB for what's kept: stores of rows by key, answering a moment later as the real one does. */
function storage() {
  const stores: Record<string, Map<string, Row>> = {}
  const later = (work: () => void) => void Promise.resolve().then(work)
  const database = {
    createObjectStore: (name: string) => void (stores[name] = new Map()),
    close: () => {},
    transaction: (name: string) => {
      const tx: { oncomplete?: () => void; objectStore: () => unknown } = {
        objectStore: () => ({
          getAll: ({ lower, upper }: Range) => ({
            result: [...stores[name].values()].filter(({ key }) => key >= lower && key <= upper).map((row) => structuredClone(row)),
          }),
          get: (key: string) => {
            const request: { result?: Row; onsuccess?: () => void } = {}
            later(() => {
              request.result = structuredClone(stores[name].get(key))
              request.onsuccess?.()
            })
            return request
          },
          put: (row: Row) => void stores[name].set(row.key, structuredClone(row)),
          delete: (key: string) => void stores[name].delete(key),
        }),
      }
      later(() => later(() => tx.oncomplete?.()))
      return tx
    },
  }
  const indexedDB = {
    open: () => {
      const request: { result: typeof database; onupgradeneeded?: () => void; onsuccess?: () => void } = { result: database }
      later(() => {
        if (!stores.lists) request.onupgradeneeded?.()
        request.onsuccess?.()
      })
      return request
    },
  }
  return {
    indexedDB,
    IDBKeyRange: { bound: (lower: string, upper: string) => ({ lower, upper }) },
    kept: () => [...(stores.lists?.values() ?? [])],
    empty: () => Object.values(stores).forEach((rows) => rows.clear()),
  }
}

// One for them all: the module opens its storage once and holds on to it.
const store = storage()
beforeEach(() => {
  store.empty()
  vi.stubGlobal('indexedDB', store.indexedDB)
  vi.stubGlobal('IDBKeyRange', store.IDBKeyRange)
})
afterEach(() => vi.unstubAllGlobals())

const helper = (subagentId: string, status: Extract<ChatItem, { kind: 'helper' }>['status'], more: Partial<ChatItem> = {}): ChatItem =>
  ({ kind: 'helper', id: `helper-${subagentId}`, subagentId, goal: 'Look', status, tools: 0, startedAt: 1, ...more }) as ChatItem

describe('a conversation kept with helpers out', () => {
  it('shown again, claims none of them at work, nor given up on: only that they were sent', async () => {
    await keepChat({
      id: 'out',
      profile: 'default',
      items: [
        helper('sa-1', 'running', { line: 'Reading' }),
        helper('sa-2', 'unheard'),
        helper('sa-3', 'unasked'),
        helper('sa-4', 'done', { endedAt: 9 }),
      ],
    })
    const kept = await keptChat('out', 'default')
    expect(kept?.items.map((i) => (i.kind === 'helper' ? [i.status, i.line, i.endedAt] : []))).toEqual([
      ['unasked', undefined, undefined],
      ['unasked', undefined, undefined],
      ['unasked', undefined, undefined],
      ['done', undefined, 9],
    ])
  })

  it('shown again, shows no time on their card, though they went at different times', async () => {
    await keepChat({
      id: 'out-clock',
      profile: 'default',
      items: [helper('sa-1', 'running', { startedAt: 1_000 }), helper('sa-2', 'running', { startedAt: 7_000 })],
    })
    const items = (await keptChat('out-clock', 'default'))!.items.filter((i) => i.kind === 'helper')
    // (A time as words on it: "6s".)
    expect(renderToStaticMarkup(createElement(Helpers, { items, hue: 200, live: false }))).not.toMatch(/>[^<]*\b\d+[smh]\b[^<]*</)
  })
})

describe('the last thing said, as this device keeps it', () => {
  const key = ['chats', 'default', 'said']
  const whole = { said: { c1: { text: 'Hello!', at: 1000, by: 'agent' }, c2: { text: 'Second', at: 2000, by: 'you' } }, reading: false, tag: 'whole' }
  let qc: QueryClient
  /** Long enough for what's waiting to be kept, and for the storage to have taken it. */
  const settle = () => vi.advanceTimersByTimeAsync(1000)
  const keptSaid = () => store.kept().find((row) => row.queryKey[2] === 'said')?.data

  beforeEach(async () => {
    vi.useFakeTimers()
    qc = new QueryClient()
    keepLists(qc)
    await settle()
  })
  afterEach(() => {
    qc.clear()
    vi.useRealTimers()
  })

  it('keeps an answer that’s whole', async () => {
    qc.setQueryData(key, whole)
    await settle()
    expect(keptSaid()).toEqual(whole)
    // And the list it's filed with, as ever.
    qc.setQueryData(['chats', 'default'], [{ id: 'c1' }])
    await settle()
    expect(store.kept()).toHaveLength(2)
  })

  it('doesn’t put the lines read so far in a whole answer’s place', async () => {
    qc.setQueryData(key, whole)
    await settle()
    // The server has started over: what it has read so far, then all of it.
    qc.setQueryData(key, { said: { c1: whole.said.c1 }, reading: true, tag: 'part' })
    await settle()
    expect(keptSaid()).toEqual(whole)
    const again = { said: { c1: whole.said.c1 }, reading: false, tag: 'again' }
    qc.setQueryData(key, again)
    await settle()
    expect(keptSaid()).toEqual(again)
  })

  it('doesn’t keep a whole answer that gave way to a part before it was written down', async () => {
    qc.setQueryData(key, whole)
    await settle()
    const newer = { ...whole, tag: 'newer' }
    qc.setQueryData(key, newer)
    await vi.advanceTimersByTimeAsync(100)
    qc.setQueryData(key, { said: {}, reading: true, tag: 'part' })
    await settle()
    expect(keptSaid()).toEqual(whole)
  })

  it('doesn’t replace what it kept with nothing, from a server that keeps no lines', async () => {
    qc.setQueryData(key, whole)
    await settle()
    qc.setQueryData(key, { said: {}, reading: false, tag: '', unknown: true })
    await settle()
    expect(keptSaid()).toEqual(whole)
  })

  it('changes what it kept where it’s kept, at once, and leaves alone what it never kept', async () => {
    qc.setQueryData(key, whole)
    await settle()
    type Lines = { said: Record<string, unknown>; reading: boolean; tag: string }
    rewriteKeptList<Lines>(key, (lines) => ({ ...lines, said: { c1: lines.said.c1 }, tag: '' }))
    // (No waiting for an answer to be written down: only for the storage to take it.)
    await vi.advanceTimersByTimeAsync(0)
    expect(keptSaid()).toEqual({ said: { c1: whole.said.c1 }, reading: false, tag: '' })
    rewriteKeptList<Lines>(key, () => undefined)
    rewriteKeptList(['chats', 'atlas', 'said'], () => ({ said: {} }))
    await vi.advanceTimersByTimeAsync(0)
    expect(store.kept()).toEqual([])
  })

  describe('of a chat or an agent deleted on this device', () => {
    let stop: () => void
    beforeEach(() => {
      forgetUnknown()
      vi.stubGlobal('window', { dispatchEvent: vi.fn() })
      vi.stubGlobal('fetch', async () => new Response('{"ok":true}'))
      stop = watchSaid(qc)
    })
    afterEach(() => stop())

    it.each([true, false])('filters a second tab’s pending save after deletion (already kept: %s)', async (kept) => {
      const other = new QueryClient()
      const reopened = new QueryClient()
      keepLists(other)
      if (kept) qc.setQueryData(key, whole)
      await settle()
      other.setQueryData(key, whole)
      await vi.advanceTimersByTimeAsync(100)
      qc.setQueryData(key, { ...whole, reading: true, tag: '' })
      forgetSaid('default', 'c2')
      await settle()
      keepLists(reopened)
      await settle()
      expect(reopened.getQueryData(key)).toEqual({ said: { c1: whole.said.c1 }, reading: false, tag: '' })
      other.clear()
      reopened.clear()
    })

    it('lets go of the chat’s line at once, where an answer still being read would have left it for later', async () => {
      qc.setQueryData(key, whole)
      await settle()
      // What's in hand is a part, which is never written over the whole answer that was kept.
      qc.setQueryData(key, { ...whole, reading: true, tag: '' })
      forgetSaid('default', 'c2')
      await vi.advanceTimersByTimeAsync(0)
      expect(keptSaid()).toEqual({ said: { c1: whole.said.c1 }, reading: false, tag: '' })
      await settle()
      expect(keptSaid()).toEqual({ said: { c1: whole.said.c1 }, reading: false, tag: '' })
    })

    it('lets go of every line of the agent’s, and doesn’t write down an answer that was waiting to be', async () => {
      qc.setQueryData(key, whole)
      await settle()
      // A newer answer, a moment before the agent was deleted: not yet written down, and not to be.
      qc.setQueryData(key, { ...whole, tag: 'newer' })
      await vi.advanceTimersByTimeAsync(100)
      forgetSaid('default')
      await vi.advanceTimersByTimeAsync(0)
      expect(keptSaid()).toBeUndefined()
      await settle()
      expect(keptSaid()).toBeUndefined()
      expect(qc.getQueryData(key)).toBeUndefined()
    })
  })

  it('puts back what it kept, to be shown until the server answers', async () => {
    qc.setQueryData(key, whole)
    await settle()
    const next = new QueryClient()
    keepLists(next)
    await settle()
    expect(next.getQueryData(key)).toEqual(whole)
    expect(next.getQueryState(key)?.dataUpdatedAt).toBe(0)
    next.clear()
  })
})

describe('what a returning phone can show at once', () => {
  it('keeps an earlier page for the saved line and the end for a fresh visit', async () => {
    const items: ChatItem[] = Array.from({ length: 800 }, (_, i) => ({ id: 'h' + i, kind: 'user', text: 'Day ' + i, at: i }))
    await keepChat({ id: 'river', profile: 'default', items }, 'turn-h102')
    const back = await keptChat('river', 'default', 'turn-h102')
    expect(back?.items.some((item) => item.id === 'h102')).toBe(true)
    expect(back?.items.length).toBeLessThanOrEqual(240)
    const fresh = await keptChat('river', 'default')
    expect(fresh?.items.at(-1)?.id).toBe('h799')
    expect(fresh?.items).toHaveLength(400)
    expect(await keptChat('river', 'other')).toBeUndefined()
  })

  it('keeps the words arriving, without a pending message or a request to act', async () => {
    const reply: ChatItem = { kind: 'assistant', id: 'answer', text: 'By the', at: 3, streaming: true }
    const pending: ChatItem = { kind: 'user', id: 'ask', text: 'Where?', pending: true, at: 1 }
    const request = { kind: 'approval', id: 'approve', status: 'pending' } as ChatItem
    await keepChat({ id: 'walk', profile: 'default', items: [pending, request, reply] })
    expect((await keptChat('walk', 'default'))?.items).toEqual([reply])
  })

  it('puts lists back before opening and still asks for them afresh', async () => {
    const tab = new EventTarget()
    vi.stubGlobal('window', tab)
    vi.stubGlobal('document', new EventTarget())
    const before = new QueryClient()
    const after = new QueryClient()
    await keepLists(before)
    const key = ['chats', 'default']
    before.setQueryData(key, [{ id: 'river' }])
    tab.dispatchEvent(new Event('pagehide'))
    await keepLists(after)
    expect(after.getQueryData(key)).toEqual([{ id: 'river' }])
    expect(after.getQueryState(key)?.dataUpdatedAt).toBe(0)
    before.clear()
    after.clear()
  })
})
