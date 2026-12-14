import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { addToDraft, newChatDraft } from '@/features/chat/use-draft'
import { Helpers } from '@/features/chat/helpers'
import type { ChatItem } from '@/features/chat/types'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import * as connection from '@/hermes/gateway'
import { gateway, type GatewayEvent } from '@/hermes/gateway'
import { api } from '@/hermes/rest'
import { agentsKey, deleteAgent, forgetAgent, rosterQuery, saysGone, toAgent, toSummary } from './agents'
import { deleteChat, findKept, getChat, updateChat, useChats } from './chats'
import { applyServers, connectionsApi, connectionsKey, useHermesManager, type KnownHermes } from './connection'
import { agentListed, keepChat, keptChat, keepLists, rewriteKeptList, rosterRevision, serverGeneration } from './kept'
import { tellTabs } from './tabs'
import { noteAnswer } from '@/hermes/route'
import { fetchSaid, forgetSaid, forgetUnknown, watchSaid } from './said'
import { changeChatName } from './search'
import { wireSessionLists } from './sync'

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
    transaction: () => {
      const tx: { oncomplete?: () => void; objectStore: (name: string) => unknown } = {
        objectStore: (name) => ({
          openCursor: () => {
            const rows = [...stores[name].entries()]
            const request: { result?: object; onsuccess?: () => void } = {}
            const next = () => {
              const row = rows.shift()
              request.result = row && { value: row[1], delete: () => stores[name].delete(row[0]), continue: next }
              request.onsuccess?.()
            }
            later(next)
            return request
          },
          getAll: ({ lower, upper }: Range = { lower: '', upper: '￿' }) => {
            const request: { result?: Row[]; onsuccess?: () => void } = {}
            later(() => {
              request.result = [...stores[name].values()].filter(({ key }) => key >= lower && key <= upper).map((row) => structuredClone(row))
              request.onsuccess?.()
            })
            return request
          },
          get: (key: string) => {
            const request: { result?: Row; onsuccess?: () => void } = {}
            later(() => {
              request.result = structuredClone(stores[name].get(key))
              request.onsuccess?.()
            })
            return request
          },
          put: (row: Row) => void stores[name].set(row.key, structuredClone(row)),
          delete: (key: string | Range) => {
            if (typeof key === 'string') stores[name].delete(key)
            else for (const id of stores[name].keys()) if (id >= key.lower && id <= key.upper) stores[name].delete(id)
          },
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
    chats: () => [...(stores.chats?.values() ?? [])],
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

    it('forgets a deleted chat in Home and the older pages too', async () => {
      const home = ['chats', 'default', 'home']
      const older = ['chats', 'default', 'older']
      const rows = [{ id: 'c1' }, { id: 'c2' }]
      qc.setQueryData(home, rows)
      qc.setQueryData(older, { pages: [{ sessions: rows }], pageParams: [60] })
      await settle()
      forgetSaid('default', 'c2')
      await settle()
      const reopened = new QueryClient()
      keepLists(reopened)
      await settle()
      expect(reopened.getQueryData(home)).toEqual([rows[0]])
      expect(reopened.getQueryData(older)).toEqual({ pages: [{ sessions: [rows[0]] }], pageParams: [60] })
      reopened.clear()
    })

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

describe('when something changed while the phone was away', () => {
  const list = ['chats', 'default']
  const lines = [...list, 'said']
  const week = ['week', 'default']
  const row = { id: 'walk', title: 'Old name', at: 1 }
  const answer = { said: { walk: { text: 'Old words', at: 2, by: 'you' } }, reading: false, tag: 'old' }
  const chat = {
    ...row, profile: 'default',
    items: [{ kind: 'assistant', id: 'a', text: 'Old reply', at: 3, streaming: true } as ChatItem],
  }
  const fill = (client: QueryClient) => {
    client.setQueryData(list, [row, { id: 'other' }])
    client.setQueryData([...list, 'archived'], [row])
    client.setQueryData([...list, 'activity'], { pinned: [row], at: { walk: 1 } })
    client.setQueryData(lines, answer)
    client.setQueryData(week, { chats: 17 })
  }
  let qc: QueryClient
  let tab: EventTarget
  let stop: () => void
  let emit: Parameters<typeof gateway.onEvent>[0]
  const replace = (url: string, other = 'http://other') => applyServers({
    active: 'env', connections: [{ id: 'env', url }, { id: 'vps', url: other }] as KnownHermes[],
  }, qc)
  beforeEach(async () => {
    vi.useFakeTimers()
    forgetUnknown()
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      get length() { return storage.size },
      key: (n: number) => [...storage.keys()][n] ?? null,
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    tab = new EventTarget()
    vi.stubGlobal('window', tab)
    vi.stubGlobal('document', new EventTarget())
    vi.stubGlobal('fetch', async () => Response.json(answer))
    qc = new QueryClient()
    replace('http://previous', 'http://previous-other')
    replace('http://first')
    storage.set('murmur:roster', JSON.stringify({ version: __MURMUR_VERSION__, agents: [{ id: 'default', lastChat: row }] }))
    new QueryObserver(qc, rosterQuery)
    stop = watchSaid(qc)
    vi.spyOn(gateway, 'onEvent').mockImplementation((fn) => {
      emit = fn
      return () => {}
    })
    wireSessionLists(qc)
    await keepLists(qc)
    fill(qc)
    tab.dispatchEvent(new Event('pagehide'))
    await keepChat(chat)
  })
  afterEach(() => {
    stop()
    qc.clear()
    useChats.setState({ chats: {} })
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const notice = (...args: Parameters<typeof tellTabs>) => {
    const sent = vi.spyOn(localStorage, 'setItem')
    tellTabs(...args)
    const [key, newValue] = sent.mock.calls.at(-1)!
    sent.mockRestore()
    return () => tab.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }))
  }

  it('ignores an offline copy that arrives after a different server opened the chat', async () => {
    const { openChat } = await import('./chats')
    vi.spyOn(api, 'get').mockResolvedValue({ messages: [] })
    vi.spyOn(connection, 'rpc').mockResolvedValue({ session_id: 'other' })
    const kept = findKept('walk', 'default', true)
    const opening = openChat('walk', 'vps~default')
    await Promise.all([kept, opening])
    expect(getChat('walk')).toMatchObject({ profile: 'vps~default', runtimeId: 'other', items: [] })
  })

  it('leaves queued words on another server even if its list arrived last with the same chat', async () => {
    const owner = 'vps~sky'
    await keepChat({ ...chat, id: 'same', profile: owner })
    await findKept('same', owner, true)
    expect(getChat('same')?.profile).toBe(owner)
    noteAnswer('env', { sessions: [{ id: 'same', profile: 'sky' }] })
    const words = JSON.stringify([{ id: 'pending', text: 'Coffee', next: true }])
    localStorage.setItem('murmur:outbox:same', words)
    localStorage.setItem('murmur@vps:outbox:same', words)
    const slot = 'murmur@vps:recovery:' + JSON.stringify(['vps', owner, 'same'])
    localStorage.setItem(slot, words)
    await forgetAgent(owner, qc, true)
    expect(localStorage.getItem(slot)).toBeNull()
    expect(localStorage.getItem('murmur@vps:outbox:same')).toBeNull()
    expect(localStorage.getItem('murmur:outbox:same')).toBe(words)
  })

  it('leaves another agent’s stored conversation when the same number is deleted', async () => {
    notice('atlas', { kind: 'deleted', id: 'walk' })()
    await vi.advanceTimersByTimeAsync(0)
    expect((await keptChat('walk', 'default'))?.items).toEqual(chat.items)
  })

  it.each(['env', 'vps'])('forgets even unopened drafts and questions on a replacement address for %s', async (server) => {
    const fields = ['draft:', 'draft-quote:', 'draft-quotes:', 'chat-pick:', 'stand-in:', 'outbox:', 'recovery:']
    const keys = [...fields.map((field) => field + 'walk'), 'draft:default:new', 'draft-quotes:sky:new', 'draft:group:bike']
    expect(getChat('walk')).toBeUndefined()
    for (const prefix of ['murmur:', 'murmur@vps:', 'murmur@vps2:']) {
      for (const key of keys) localStorage.setItem(prefix + key, 'old words')
      localStorage.setItem(prefix + 'theme', 'dark')
    }
    if (server === 'env') replace('http://new-home')
    else replace('http://first', 'http://new-host')
    for (const prefix of ['murmur:', 'murmur@vps:', 'murmur@vps2:']) {
      const changed = prefix === (server === 'env' ? 'murmur:' : 'murmur@vps:')
      for (const key of keys) expect(localStorage.getItem(prefix + key)).toBe(changed ? null : 'old words')
      expect(localStorage.getItem(prefix + 'theme')).toBe('dark')
    }
  })

  it('keeps drafts already made at the new address in another tab', () => {
    localStorage.setItem('murmur:kept-generation', String(serverGeneration('env') + 1))
    localStorage.setItem('murmur:draft:default:new', 'New draft')
    localStorage.setItem('murmur:outbox:walk', 'New question')
    replace('http://new-home')
    expect(localStorage.getItem('murmur:draft:default:new')).toBe('New draft')
    expect(localStorage.getItem('murmur:outbox:walk')).toBe('New question')
  })

  it('checks the address again when a waiting question gets its storage turn', async () => {
    const { hold, held } = await import('./outbox')
    noteAnswer('env', { sessions: [{ id: 'travel', profile: 'default' }] })
    await hold('travel', { id: 'a', text: 'Plan the trip', next: true })
    expect(held('travel')).toHaveLength(1)
    const pending = hold('travel', { id: 'b', text: 'Include lunch', next: true })
    replace('http://second')
    await pending
    expect(held('travel')).toEqual([])
  })

  it.each([false, true])('clears only the old server’s queued words when its address changes (already changed elsewhere: %s)', async (elsewhere) => {
    await findKept('walk', 'default', true)
    expect(getChat('walk')?.profile).toBe('default')
    noteAnswer('vps', { sessions: [{ id: 'walk', profile: 'default' }] })
    if (elsewhere) localStorage.setItem('murmur:kept-generation', String(serverGeneration('env') + 1))
    const words = JSON.stringify([{ id: 'pending', text: 'Coffee', next: true }])
    for (const prefix of ['murmur:', 'murmur@vps:']) {
      localStorage.setItem(prefix + 'outbox:walk', words)
      localStorage.setItem(prefix + 'chat-pick:walk', 'chosen')
    }
    replace('http://second')
    expect(getChat('walk')).toBeUndefined()
    expect(localStorage.getItem('murmur:outbox:walk')).toBe(elsewhere ? words : null)
    expect(localStorage.getItem('murmur:chat-pick:walk')).toBe(elsewhere ? 'chosen' : null)
    expect(localStorage.getItem('murmur@vps:outbox:walk')).toBe(words)
    expect(localStorage.getItem('murmur@vps:chat-pick:walk')).toBe('chosen')
  })

  it('cannot put back a conversation between two delayed notices of removal', async () => {
    const blue = { ...chat, id: 'blue-chat', profile: 'blue' }
    await keepChat(blue)
    await findKept(blue.id, blue.profile, true)
    expect(getChat(blue.id)?.items).toEqual(chat.items)
    vi.resetModules()
    const other = await import('./kept')
    await other.forgetKeptAgent('red', new Set(), true)
    const redNotice = notice('red', { kind: 'agent-deleted', revision: rosterRevision('env') })
    await other.forgetKeptAgent('blue', new Set(), true)
    const blueNotice = notice('blue', { kind: 'agent-deleted', revision: rosterRevision('env') })
    expect(store.chats()).not.toContainEqual(expect.objectContaining({ id: blue.id }))
    redNotice()
    qc.setQueryData(['week', 'blue'], { chats: 1 })
    tab.dispatchEvent(new Event('pagehide'))
    await keepChat(blue)
    blueNotice()
    expect(store.kept().some((r) => r.queryKey[1] === 'blue')).toBe(false)
    expect(store.chats()).not.toContainEqual(expect.objectContaining({ id: blue.id }))
  })

  it('still saves a listed agent after missing notice of another’s removal', async () => {
    expect((await keptChat('walk', 'default'))?.items).toEqual(chat.items)
    localStorage.setItem('murmur:roster-revision', String(rosterRevision('env') + 1))
    vi.spyOn(connection, 'openSoon').mockResolvedValue(true)
    vi.spyOn(connection, 'rpc').mockResolvedValue({ profiles: [{ name: 'default', is_default: true, model: 'here' }] })
    const roster = await rosterQuery.queryFn({ client: qc })
    expect(roster.map((a) => a.id)).toContain('default')
    await keepChat({ ...chat, title: 'Updated' })
    expect((await keptChat('walk', 'default'))?.title).toBe('Updated')
  })

  it('leaves a new agent with the same name alone if the old notice comes after the new roster', async () => {
    localStorage.setItem('murmur:roster-revision', '1')
    const receive = notice('sky', { kind: 'agent-deleted', revision: 1 })
    agentListed('sky')
    localStorage.setItem('murmur:draft:sky:new', 'Welcome')
    receive()
    expect(localStorage.getItem('murmur:draft:sky:new')).toBe('Welcome')
  })

  it('keeps an incomplete roster timeless and asks again after a removal in another tab', async () => {
    const listed = ['default', 'skylark'].map((name) => toAgent({ name, is_default: name === 'default' }))
    let finish!: () => void
    const read = vi.fn(() => new Promise<typeof listed>((done) => { finish = () => done(listed) }))
    const observer = new QueryObserver(qc, { queryKey: agentsKey, queryFn: read, staleTime: 30_000 })
    const off = observer.subscribe(() => {})
    expect(read).toHaveBeenCalledOnce()
    notice('atlas', { kind: 'agent-deleted' })()
    expect.soft(observer.getCurrentResult().dataUpdatedAt).toBe(0)
    expect.soft(saysGone(observer.getCurrentResult(), 'skylark')).toBe(false)
    expect.soft(saysGone(observer.getCurrentResult(), 'atlas')).toBe(true)
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect.soft(read).toHaveBeenCalledTimes(2)
    expect(observer.getCurrentResult().data).toEqual(listed)
    off()
  })

  it('ignores a deletion sent before the server at that address changed', async () => {
    const receive = notice('vps~sky', { kind: 'agent-deleted' })
    replace('http://first', 'http://second')
    const owner = toAgent({ name: 'vps~sky', is_default: false })
    qc.setQueryData(agentsKey, [owner])
    const next = { ...chat, id: 'sunrise', profile: owner.id }
    await keepChat(next)
    await findKept(next.id, owner.id, true)
    localStorage.setItem('murmur@vps:draft:sky:new', 'New server draft')
    receive()
    expect.soft(qc.getQueryData(agentsKey)).toEqual([owner])
    expect.soft(getChat(next.id)?.profile).toBe(owner.id)
    expect(localStorage.getItem('murmur@vps:draft:sky:new')).toBe('New server draft')
  })

  it('a late rename cannot name a chat on the next server', async () => {
    const owner = 'vps~sky'
    const sent = vi.spyOn(localStorage, 'setItem')
    vi.spyOn(api, 'get').mockResolvedValue({})
    let finish!: () => void
    vi.spyOn(api, 'patch').mockImplementationOnce(() => new Promise<void>((done) => { finish = done }))
    const renaming = updateChat('walk', owner, { title: 'Yesterday' })
    await vi.advanceTimersByTimeAsync(0)
    replace('http://first', 'http://second')
    await keepChat({ ...chat, profile: owner })
    await findKept('walk', owner, true)
    finish()
    await renaming
    expect(getChat('walk')?.title).toBe('Old name')
    expect(sent.mock.calls.some(([key]) => key === 'murmur@vps:change')).toBe(false)
  })

  it.each(['session.active_list', 'session.close'])('stops deleting if an address changes during %s', async (hold) => {
    const owner = toAgent({ name: 'vps~sky', is_default: false })
    const open = { sessions: [{ id: 'live' }] }
    let finish!: () => void
    const rpc = vi.spyOn(connection, 'rpc').mockImplementation((method) =>
      method === hold ? new Promise((done) => { finish = () => done(open) }) : Promise.resolve(open))
    const remove = vi.spyOn(api, 'delete').mockResolvedValue({})
    const deleting = deleteAgent(owner, qc)
    await vi.advanceTimersByTimeAsync(0)
    replace('http://first', 'http://second')
    finish()
    await deleting.catch(() => {})
    expect(remove).not.toHaveBeenCalled()
    if (hold === 'session.active_list') expect(rpc.mock.calls.map(([name]) => name)).not.toContain('session.close')
  })

  it('pins the removal to the address this tab knows', async () => {
    const owner = toAgent({ name: 'vps~sky', is_default: false })
    vi.spyOn(connection, 'rpc').mockResolvedValue({ sessions: [] })
    const remove = vi.spyOn(api, 'delete').mockResolvedValue({})
    await deleteAgent(owner, qc)
    expect(remove.mock.calls[0][2]).toMatchObject({ hermes: 'vps', headers: { 'x-murmur-address': encodeURIComponent('http://other') } })
  })

  it('never deletes a chat on a server that changed while connecting', async () => {
    let finish!: () => void
    vi.spyOn(connection, 'wireOf').mockImplementationOnce(() => new Promise((done) => { finish = () => done(undefined) }))
    const rpc = vi.spyOn(connection, 'rpc').mockResolvedValue({})
    const deleting = deleteChat('walk', 'vps~sky')
    replace('http://first', 'http://second')
    finish()
    await deleting.catch(() => {})
    expect(rpc.mock.calls.map(([method]) => method)).not.toContain('session.delete')
  })

  it.each([list, [...list, 'archived']].map((key) => ({ key })))('keeps a confirmed name when $key returns a preview', async ({ key }) => {
    await findKept('walk', 'default', true)
    for (const preview of ['Opening words', '']) {
      await qc.fetchQuery({ queryKey: key, queryFn: () => [toSummary({ id: 'walk', preview })] })
      expect(getChat('walk')?.title).toBe('Old name')
    }
  })

  it('lets another tab close this open chat as soon as it is deleted', async () => {
    await findKept('walk', 'default', true)
    expect(getChat('walk')?.items).toEqual(chat.items)
    notice('default', { kind: 'deleted', id: 'walk' })()
    expect(getChat('walk')).toBeUndefined()
    expect(qc.getQueryData(list)).toEqual([{ id: 'other' }])
    expect(await keptChat('walk', 'default')).toBeUndefined()
  })

  it('takes a rename from another tab into the open chat and its lists', async () => {
    await findKept('walk', 'default', true)
    const rename = (agent: string) => notice(agent, { kind: 'renamed', id: 'walk', title: 'New name' })()
    rename('vps~default')
    expect(getChat('walk')?.title).toBe('Old name')
    rename('default')
    expect(getChat('walk')?.title).toBe('New name')
    expect(qc.getQueryData(list)).toEqual([{ ...row, title: 'New name' }, { id: 'other' }])
    expect(rosterQuery.initialData()?.[0].lastChat?.title).toBe('New name')
  })

  it('uses a fresh list title unless the open chat was renamed during the read', async () => {
    await findKept('walk', 'default', true)
    const ask = (title: string) => qc.fetchQuery({ queryKey: list, queryFn: () => [{ ...row, title }] })
    await ask('On another device')
    expect(getChat('walk')?.title).toBe('On another device')
    const pending = ask('Earlier')
    notice('default', { kind: 'renamed', id: 'walk', title: 'Here' })()
    await pending.catch(() => {})
    expect(getChat('walk')?.title).toBe('Here')
  })

  it('deleting an agent forgets its chats, lists, drafts and late saves only on its own server', async () => {
    const id = 'vps~atlas'
    const agent = toAgent({ name: id, is_default: false })
    const stored = { ...chat, profile: id, id: 'across' }
    const other = new QueryClient()
    await keepLists(other)
    const lists = [['chats', id], ['week', id], ['routine-finding', id, 'run'], ['chats', id, 'said']]
    for (const key of lists) qc.setQueryData(key, key[2] === 'said' ? answer : [{ id: 'earlier' }])
    tab.dispatchEvent(new Event('pagehide'))
    await keepChat(stored)
    await keepChat({ ...stored, profile: 'atlas' })
    await findKept('across', id, true)
    expect(getChat('across')?.items).toEqual(chat.items)
    const keys = ['murmur@vps:draft:atlas:new', 'murmur@vps:draft:earlier', 'murmur@vps:draft-quotes:across',
      'murmur@vps:stand-in:across', 'murmur@vps:chat-pick:across', 'murmur:chats-tall:' + id]
    for (const key of [...keys, 'murmur:draft:atlas:new']) localStorage.setItem(key, 'private')
    for (const key of ['hues', 'telegram', 'pending-look']) {
      localStorage.setItem('murmur@vps:' + key, JSON.stringify({ atlas: 'private', other: 'theirs' }))
    }
    localStorage.setItem('murmur@vps:roster', JSON.stringify({ version: __MURMUR_VERSION__, agents: [{ ...agent, id: 'atlas' }] }))
    qc.setQueryData(['agents'], [agent])
    for (const key of lists) other.setQueryData(key, key[2] === 'said' ? answer : [{ id: 'late' }])
    vi.spyOn(connection, 'rpc').mockResolvedValue({ sessions: [] })
    vi.spyOn(api, 'delete').mockResolvedValue({})
    await deleteAgent(agent, qc)
    tab.dispatchEvent(new Event('pagehide'))
    await keepChat(stored)
    expect.soft(getChat('across')).toBeUndefined()
    expect.soft(await keptChat('across', id)).toBeUndefined()
    expect.soft(store.kept().filter((r) => r.queryKey[1] === id)).toEqual([])
    expect.soft(qc.getQueryData(['agents'])).toEqual([])
    for (const key of lists) expect.soft(qc.getQueryData(key)).toBeUndefined()
    for (const key of keys) expect.soft(localStorage.getItem(key)).toBeNull()
    for (const key of ['hues', 'telegram', 'pending-look']) {
      expect.soft(JSON.parse(localStorage.getItem('murmur@vps:' + key)!)).toEqual({ other: 'theirs' })
    }
    expect.soft(localStorage.getItem('murmur@vps:roster')).not.toContain('atlas')
    expect(localStorage.getItem('murmur:draft:atlas:new')).toBe('private')
    expect((await keptChat('across', 'atlas'))?.items).toEqual(chat.items)
    expect((await keptChat('walk', 'default'))?.items).toEqual(chat.items)
    other.clear()
  })

  it.each(['closed', 'here', 'elsewhere'])('clears drafts, quotes and questions deleted on another screen (%s)', async (open) => {
    if (open === 'here') await findKept('walk', 'default', true)
    if (open === 'elsewhere') {
      await keepChat({ ...chat, profile: 'vps~default' })
      await findKept('walk', 'vps~default', true)
    }
    const fields = ['draft', 'draft-quote', 'draft-quotes', 'outbox', 'chat-pick', 'stand-in']
    for (const field of fields) {
      localStorage.setItem('murmur:' + field + ':walk', 'Remove this')
      localStorage.setItem('murmur:' + field + ':walk2', 'Another chat')
      localStorage.setItem('murmur@vps:' + field + ':walk', 'Other server')
    }
    emit({ type: 'sessions.changed', hermes: 'env', payload: { changes: [{ profile: 'default', seq: 1, deleted_ids: ['walk'] }] } } as GatewayEvent)
    await vi.advanceTimersByTimeAsync(0)
    expect(await keptChat('walk', 'default')).toBeUndefined()
    expect(getChat('walk')?.profile).toBe(open === 'elsewhere' ? 'vps~default' : undefined)
    for (const field of fields) {
      expect(localStorage.getItem('murmur:' + field + ':walk')).toBeNull()
      expect(localStorage.getItem('murmur:' + field + ':walk2')).toBe('Another chat')
      expect(localStorage.getItem('murmur@vps:' + field + ':walk')).toBe('Other server')
    }
  })

  it('ignores a deletion on the old connection and a delayed notice from the old address', () => {
    const receive = notice('default', { kind: 'deleted', id: 'walk' })
    localStorage.setItem('murmur:kept-generation', String(serverGeneration('env') + 1))
    localStorage.setItem('murmur:outbox:walk', 'Question at the new address')
    emit({ type: 'sessions.changed', hermes: 'env', payload: { changes: [{ profile: 'default', seq: 1, deleted_ids: ['walk'] }] } } as GatewayEvent)
    replace('http://new-home')
    receive()
    expect(localStorage.getItem('murmur:outbox:walk')).toBe('Question at the new address')
  })

  it('a deletion reaches the saved chat, lists and roster even if another tab leaves later', async () => {
    const other = new QueryClient()
    await keepLists(other)
    fill(other)
    await findKept('walk', 'default', true)
    expect(getChat('walk')?.items).toEqual(chat.items)
    emit({ type: 'sessions.changed', payload: { changes: [{ profile: 'default', seq: 1, deleted_ids: ['walk'] }] } } as GatewayEvent)
    await vi.advanceTimersByTimeAsync(0)
    expect.soft(getChat('walk')).toBeUndefined()
    expect.soft(qc.getQueryData(lines)).toEqual({ ...answer, said: {}, tag: '' })
    expect.soft(await keptChat('walk', 'default')).toBeUndefined()
    expect(localStorage.getItem('murmur:roster')).not.toContain('Old name')
    qc.clear()
    tab.dispatchEvent(new Event('pagehide'))
    await keepChat(chat)
    other.clear()
    forgetUnknown()
    const reopened = new QueryClient()
    await keepLists(reopened)
    expect.soft(await keptChat('walk', 'default')).toBeUndefined()
    expect.soft(reopened.getQueryData(list)).toEqual([{ id: 'other' }])
    expect.soft(reopened.getQueryData([...list, 'archived'])).toEqual([])
    expect.soft(reopened.getQueryData([...list, 'activity'])).toEqual({ pinned: [], at: {} })
    expect.soft(reopened.getQueryData(lines)).toEqual({ ...answer, said: {}, tag: '' })
    expect.soft((await fetchSaid('default')).said).toEqual({})
    expect.soft(rosterQuery.initialData()?.[0].lastChat).toBeUndefined()
    reopened.clear()
  })

  it('removes a deleted agent from combined and individual Home pages, leaving other servers alone', async () => {
    const agent = 'vps~sky'
    const combined = ['home-pages', 'vps', null]
    const individual = ['home-pages', 'vps', agent]
    const elsewhere = ['home-pages', 'env', null]
    const page = { parts: [{ page: { sessions: [{ id: 'far', profile: 'sky' }] } }] }
    for (const key of [combined, individual, elsewhere]) qc.setQueryData(key, page)
    qc.setQueryData(['chats', agent, 'older'], { pages: [{ sessions: [{ id: 'earlier' }] }] })
    for (const id of ['earlier', 'far']) localStorage.setItem('murmur@vps:draft:' + id, 'Private')
    await forgetAgent(agent, qc, true)
    for (const key of [combined, individual]) expect.soft(qc.getQueryData(key)).toBeUndefined()
    expect(qc.getQueryData(elsewhere)).toEqual(page)
    for (const id of ['earlier', 'far']) expect.soft(localStorage.getItem('murmur@vps:draft:' + id)).toBeNull()
  })

  it('forgets the last words on older pages in memory and on disk when another tab deletes a chat', async () => {
    const key = [...list, 'said-before', 100]
    qc.setQueryData(key, answer)
    await vi.advanceTimersByTimeAsync(1000)
    const saved = () => store.kept().find(r => r.queryKey[2] === 'said-before')?.data
    expect(saved()).toEqual(answer)
    notice('default', { kind: 'deleted', id: 'walk' })()
    await vi.advanceTimersByTimeAsync(0)
    const empty = { ...answer, said: {}, tag: '' }
    expect.soft(qc.getQueryData(key)).toEqual(empty)
    expect.soft(saved()).toEqual(empty)
  })

  it('hears pins and unpins on another tab on every page, only for that agent', () => {
    const home = [...list, 'home']
    const raw = ['home-pages', 'env', null]
    const sessions = ['default', 'other'].map(profile => ({ ...row, profile, pinned: false }))
    qc.setQueryData(raw, { parts: [{ page: { sessions } }, { page: { sessions } }] })
    qc.setQueryData(home, [row])
    for (const pinned of [true, false]) {
      notice('default', { kind: 'pinned', id: 'walk', pinned })()
      const part = { page: { sessions: [{ pinned }, { pinned: false }] } }
      expect(qc.getQueryData(raw)).toMatchObject({ parts: [part, part] })
      expect(qc.getQueryData(home)).toMatchObject([{ pinned }])
      expect(qc.getQueryState([...list, 'activity'])?.isInvalidated).toBe(true)
    }
  })

  it('renames inactive pages and the conversations saved for offline search', async () => {
    const home = [...list, 'home']
    const older = [...list, 'older']
    const raw = ['home-pages','env',null]
    qc.setQueryData(raw, {parts:[{page:{sessions:[{...row,profile:'default'}, {...row,profile:'other'}]}}]})
    qc.setQueryData(home, [row])
    qc.setQueryData(older, {pages: [{sessions:[row]}], pageParams:[60]})
    changeChatName(qc, 'default','walk','New name')
    expect(qc.getQueryData(raw)).toMatchObject({parts:[{page:{sessions:[{title:'New name'}, {title:'Old name'}]}}]})
    tab.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(0)
    const reopened = new QueryClient()
    await keepLists(reopened)
    expect(reopened.getQueryData(home)).toMatchObject([{title:'New name'}])
    expect(reopened.getQueryData(older)).toMatchObject({pages:[{sessions:[{title:'New name'}]}]})
    reopened.clear()
  })

  it('keeps a rename on Home, then lets the next server use a deleted name and chat again', async () => {
    changeChatName(qc, 'default', 'walk', 'New name')
    expect(rosterQuery.initialData()?.[0].lastChat?.title).toBe('New name')
    forgetSaid('default', 'walk')
    await vi.advanceTimersByTimeAsync(0)
    expect((await fetchSaid('default')).said).toEqual({})
    replace('http://second')
    await keepChat({ ...chat, title: 'Another walk' })
    expect((await keptChat('walk', 'default'))?.title).toBe('Another walk')
    expect((await fetchSaid('default')).said).toEqual(answer.said)
  })

  it('drops all pages of the old address without losing another server’s answers', async () => {
    const keys = [['agents','home','env',60], ['home-pages','env',null], ['home-pages','env','default'], [...list,'home']]
    for (const key of keys) qc.setQueryData(key, [row])
    const other = ['home-pages','vps',null]
    qc.setQueryData(other, [row])
    replace('http://second')
    await vi.advanceTimersByTimeAsync(0)
    for (const key of keys) expect(qc.getQueryData(key)).toBeUndefined()
    expect(qc.getQueryData(other)).toEqual([row])
  })

  it('a new address leaves behind even a restore in progress and a pending pagehide save', async () => {
    const loading = new QueryClient()
    const reading = Promise.all([keepLists(loading), findKept('walk', 'default', true)])
    await Promise.resolve()
    fill(qc)
    qc.setQueryData(['week', 'vps~default'], { chats: 5 })
    replace('http://second')
    tab.dispatchEvent(new Event('pagehide'))
    await reading
    expect.soft(getChat('walk')).toBeUndefined()
    expect.soft(loading.getQueryData(lines)).toBeUndefined()
    expect.soft(qc.getQueryData(week)).toBeUndefined()
    expect.soft(qc.getQueryData(['agents'])).not.toEqual([expect.objectContaining({ lastChat: row })])
    expect(qc.getQueryData(['week', 'vps~default'])).toEqual({ chats: 5 })
    const reopened = new QueryClient()
    await keepLists(reopened)
    expect.soft(reopened.getQueryData(week)).toBeUndefined()
    expect(await keptChat('walk', 'default')).toBeUndefined()
    await keepChat({ ...chat, title: 'New server' })
    expect((await keptChat('walk', 'default'))?.title).toBe('New server')
    loading.clear()
    reopened.clear()
  })

  it('restores the saved Home list after a change when its observer has gone away', async () => {
    const queryKey = ['chats', 'default', 'home']
    const observer = new QueryObserver(qc, { queryKey, enabled: false, queryFn: async () => [] })
    const off = observer.subscribe(() => {})
    qc.setQueryData(queryKey, [
      { id: 'walk', title: 'Before' },
      { id: 'b', title: 'Keep me' },
    ])
    tab.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(0)
    expect(store.kept().find((x) => x.queryKey[2] === 'home')?.data).toHaveLength(2)
    off()
    emit({
      type: 'sessions.changed',
      hermes: 'env',
      payload: { changes: [{ profile: 'default', session_ids: ['walk'] }] },
    } as never)
    await vi.advanceTimersByTimeAsync(1600)
    const offline = new QueryClient()
    await keepLists(offline)

    expect(offline.getQueryData(queryKey)).toContainEqual({ id: 'b', title: 'Keep me' })
    offline.clear()
  })

  it('keeps a draft on a newly added server when an older list arrives late', async () => {
    const first = { id: 'env', url: 'http://first' }
    const added = { id: 'new', url: 'http://new' }
    const before = { active: 'env', connections: [first] }
    const after = { ...before, connections: [first, added], connection: added }
    qc.setQueryData(connectionsKey, before)
    const apply = () => applyServers(qc.getQueryData(connectionsKey), qc)
    apply()
    let manager!: ReturnType<typeof useHermesManager>
    function Settings() {
      manager = useHermesManager()
      return null
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Settings)))
    let finish!: (reply: Response) => void
    const pending = new Promise<Response>(resolve => { finish = resolve })
    vi.stubGlobal('fetch', async (_: string, request: RequestInit) =>
      request.method === 'GET' ? pending : Response.json(after))
    const reading = qc.fetchQuery({ queryKey: connectionsKey, queryFn: connectionsApi.list })
    await manager.add.mutateAsync({ url: added.url })
    apply()
    addToDraft(newChatDraft('new~default'), 'Unfinished note')
    expect(localStorage.getItem('murmur@new:draft:default:new')).toBe('Unfinished note')
    finish(Response.json(before))
    await reading
    apply()
    expect(localStorage.getItem('murmur@new:draft:default:new')).toBe('Unfinished note')
    expect(qc.getQueryData(connectionsKey)).toMatchObject({ connections: after.connections })
  })

  it('retires a secondary server removed on a different device', async () => {
    const profile = 'vps~sky'
    await keepChat({ ...chat, id: 'elsewhere', profile })
    await findKept('elsewhere', profile, true)
    expect(getChat('elsewhere')?.profile).toBe(profile)
    qc.setQueryData(['chats', profile, 'home'], [{ id: 'elsewhere', title: 'old title', agent: profile }])
    tab.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(0)
    applyServers({ active: 'env', connections: [{ id: 'env', url: 'http://first' }] as KnownHermes[] }, qc)
    await vi.advanceTimersByTimeAsync(0)
    const offline = new QueryClient()
    await keepLists(offline)

    expect.soft(getChat('elsewhere')).toBeUndefined()
    expect.soft(offline.getQueryData(['chats', profile, 'home'])).toBeUndefined()
    offline.clear()
  })

  it('drops an old group summary kept under the first server on secondary replacement', async () => {
    const rooms = [{ room_id: 'blue', members: [{ profile: 'vps~sky' }], name: 'Old group' }]
    noteAnswer('vps', { rooms })
    qc.setQueryData(['groups'], rooms)
    qc.setQueryData(
      ['group-summaries'],
      [{ room: rooms[0], head: 'old title', events: [{ content: 'old server words' }] }],
    )
    tab.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(0)
    expect(store.kept().some((row) => row.queryKey[0] === 'group-summaries')).toBe(true)
    qc.setQueryData(['chats', 'vps~sky'], [{ id: 'old' }])
    tab.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(0)
    expect(store.kept().some((row) => row.queryKey[1] === 'vps~sky')).toBe(true)
    replace('http://first', 'http://replacement')
    await vi.advanceTimersByTimeAsync(0)
    const offline = new QueryClient()
    await keepLists(offline)
    expect(offline.getQueryData(['chats', 'vps~sky'])).toBeUndefined()

    expect(offline.getQueryData(['groups'])).toBeUndefined()
    expect(offline.getQueryData(['group-summaries'])).toBeUndefined()
    offline.clear()
  })
})
