import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ChatItem } from '@/features/chat/types'

// What this device keeps of a conversation, as it shows it again while Hermes can't be read.

vi.mock('@/hermes/instance', () => ({ firstHermes: () => null, hermesOf: () => null, scopeOf: () => 'here' }))

// A tiny IndexedDB.
const stores = new Map<string, Map<string, unknown>>()
const later = (fn: () => void) => void Promise.resolve().then(fn)
vi.stubGlobal('IDBKeyRange', { bound: (lower: string, upper: string) => ({ lower, upper }) })
vi.stubGlobal('indexedDB', {
  open: () => {
    const db = {
      createObjectStore: (name: string) => stores.set(name, new Map()),
      transaction: (name: string) => {
        const store = stores.get(name) ?? stores.set(name, new Map()).get(name)!
        const tx = { oncomplete: undefined as undefined | (() => void), objectStore: () => objectStore }
        const done = (result?: unknown) => (later(() => tx.oncomplete?.()), { result })
        const objectStore = {
          put: (row: { key: string }) => done(void store.set(row.key, structuredClone(row))),
          get: (key: string) => done(structuredClone(store.get(key))),
          getAll: (range: { lower: string; upper: string }) =>
            done([...store.entries()].filter(([k]) => k >= range.lower && k <= range.upper).map(([, v]) => structuredClone(v))),
          delete: (key: string) => done(void store.delete(key)),
        }
        return tx
      },
    }
    const req = { result: db } as { result: unknown; onupgradeneeded?: () => void; onsuccess?: () => void }
    later(() => (stores.size || req.onupgradeneeded?.(), req.onsuccess?.()))
    return req
  },
})

const { keepChat, keptChat } = await import('./kept')
const { Helpers } = await import('@/features/chat/helpers')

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
