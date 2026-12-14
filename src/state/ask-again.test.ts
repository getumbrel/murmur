import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askAgainAt, dontAskAgain, isKept, refreshAskAgain, tryKept, useAskAgain, waitKey } from './ask-again'

// What the app shows of the questions Murmur's server is keeping: taken at
// once, taken back when the server didn't agree, and the server's word after.

const calls: { method: string; path: string; body?: unknown }[] = []
let answer: (path: string) => { status: number; body: unknown }

beforeEach(() => {
  calls.length = 0
  useAskAgain.setState({ held: {} })
  answer = () => ({ status: 200, body: { ok: true, id: 'w' } })
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    calls.push({ method: init.method ?? 'GET', path, body: init.body ? JSON.parse(String(init.body)) : undefined })
    const { status, body } = answer(path)
    return new Response(JSON.stringify(body), { status })
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('a question kept for when the model is back', () => {
  it('shows as kept at once, and tells the server which chat, agent and when', async () => {
    const asking = askAgainAt('default', 'chat1', 5000, 7)
    expect(useAskAgain.getState().held).toEqual({ [waitKey('default', 'chat1')]: { at: 5000, row: 7, pending: true } })
    await asking
    expect(useAskAgain.getState().held).toEqual({ [waitKey('default', 'chat1')]: { at: 5000, row: 7, wait: { id: 'w' } } })
    expect(calls).toEqual([{ method: 'POST', path: '/murmur/ask-again', body: { profile: 'default', chat: 'chat1', at: 5000, row: 7 } }])
  })

  it('isn’t shown as kept when the server didn’t take it', async () => {
    answer = () => ({ status: 422, body: { error: 'There’s nothing to ask again in that chat.' } })
    await expect(askAgainAt('default', 'chat1', 5000)).rejects.toThrow()
    expect(useAskAgain.getState().held).toEqual({})
  })

  it('is let go on Cancel, and stays if the server couldn’t be told', async () => {
    useAskAgain.setState({ held: { [waitKey('default', 'chat1')]: { at: 5000 } } })
    answer = () => ({ status: 502, body: null })
    await expect(dontAskAgain('default', 'chat1')).rejects.toThrow()
    expect(useAskAgain.getState().held).toEqual({ [waitKey('default', 'chat1')]: { at: 5000 } })
    answer = () => ({ status: 200, body: { ok: true, id: 'w' } })
    await dontAskAgain('default', 'chat1')
    expect(useAskAgain.getState().held).toEqual({})
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/murmur/ask-again/cancel', body: { chat: 'chat1', at: 5000 } })
    // Nothing kept: nothing to tell the server.
    await dontAskAgain('default', 'chat1')
    expect(calls).toHaveLength(2)
  })

  it('follows the server: asked or let go there, it stops showing here; other chats stay as they were', async () => {
    useAskAgain.setState({ held: { [waitKey('default', 'chat1')]: { at: 5000 }, [waitKey('default', 'chat2')]: { at: 6000 }, [waitKey('default', 'elsewhere')]: { at: 7000 } } })
    answer = () => ({ status: 200, body: { held: [{ profile: 'default', chat: 'chat2', id: 'read', at: 9000, row: 4 }] } })
    await refreshAskAgain('default', ['chat1', 'chat2'])
    expect(useAskAgain.getState().held).toEqual({ [waitKey('default', 'chat2')]: { at: 9000, row: 4, wait: { id: 'read' } }, [waitKey('default', 'elsewhere')]: { at: 7000 } })
    // A blip changes nothing.
    answer = () => ({ status: 502, body: null })
    await refreshAskAgain('default', ['chat2'])
    expect(useAskAgain.getState().held).toEqual({ [waitKey('default', 'chat2')]: { at: 9000, row: 4, wait: { id: 'read' } }, [waitKey('default', 'elsewhere')]: { at: 7000 } })
  })

  it('stays kept when a look at the server crosses the tap: the server takes a moment to keep it', async () => {
    // The server reads the chat before it keeps the question, so a look started meanwhile finds nothing yet.
    let took!: () => void
    const taken = new Promise<void>((r) => (took = r))
    vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
      if (init.method === 'POST') await taken
      return new Response(JSON.stringify(init.method === 'POST' ? { ok: true, id: 'w' } : { held: [] }), { status: 200 })
    })
    const asking = askAgainAt('default', 'chat1', 5000, 7)
    await refreshAskAgain('default', ['chat1'])
    expect(useAskAgain.getState().held).toEqual({ [waitKey('default', 'chat1')]: { at: 5000, row: 7, pending: true } })
    // And one that set off before the server had it, but came back after.
    const look = refreshAskAgain('default', ['chat1'])
    took()
    await asking
    await look
    expect(useAskAgain.getState().held).toEqual({ [waitKey('default', 'chat1')]: { at: 5000, row: 7, wait: { id: 'w' } } })
    // A look after that is the server's word again.
    await refreshAskAgain('default', ['chat1'])
    expect(useAskAgain.getState().held).toEqual({})
  })

  it('is this message’s only: a later one that stopped the same way is offered afresh', () => {
    expect(isKept({ at: 5000, row: 4 }, 4)).toBe(true)
    expect(isKept({ at: 5000, row: 4 }, 9)).toBe(false)
    // (The server didn't say which: the chat's last, then.)
    expect(isKept({ at: 5000 }, 9)).toBe(true)
    expect(isKept(undefined, 4)).toBe(false)
  })
})

it('does not resurrect a cancelled wait when the earlier read arrives last', async () => {
  let finish!: (res: Response) => void
  vi.stubGlobal('fetch', vi.fn()
    .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
    .mockResolvedValueOnce(Response.json({ held: [] })))
  const before = refreshAskAgain('default', ['chat1'])
  await refreshAskAgain('default', ['chat1'])
  finish(Response.json({ held: [{ chat: 'chat1', profile: 'default', at: 7000, row: 4 }] }))
  await before
  expect(useAskAgain.getState().held).toEqual({})
})

it('names the wait the page saw, even when another was kept for the same time', async () => {
  await askAgainAt('default', 'chat1', 5000)
  answer = () => ({ status: 200, body: { result: 'stale' } })
  await expect(tryKept('default', 'chat1')).rejects.toThrow()
  expect(calls.at(-1)?.body).toEqual({ chat: 'chat1', id: 'w' })
  answer = () => ({ status: 200, body: { held: [{ chat: 'chat1', profile: 'default', at: 5000, id: 'new' }] } })
  await refreshAskAgain('default', ['chat1'])
  answer = () => ({ status: 200, body: { ok: true } })
  await dontAskAgain('default', 'chat1')
  expect(calls.at(-1)?.body).toEqual({ chat: 'chat1', id: 'new' })
})

it('keeps Cancel alone on a dashboard wait, here and on another page', async () => {
  answer = () => ({ status: 200, body: { ok: true, id: 'legacy', now: false } })
  await askAgainAt('default', 'chat1', 5000, 7)
  expect(useAskAgain.getState().held[waitKey('default', 'chat1')].wait?.now).toBe(false)
  useAskAgain.setState({ held: {} })
  answer = () => ({ status: 200, body: { held: [{ chat: 'chat1', profile: 'default', at: 5000, row: 7, id: 'legacy', now: false }] } })
  await refreshAskAgain('default', ['chat1'])
  await expect(tryKept('default', 'chat1')).rejects.toThrow()
  expect(calls).toHaveLength(2)
})

it('remembers Cancel before the hold returns and uses the resulting id', async () => {
  const hold = askAgainAt('default', 'c', 6000)
  const cancel = dontAskAgain('default', 'c')
  expect(useAskAgain.getState().held).toEqual({})
  await Promise.all([hold, cancel])
  expect(calls.at(-1)?.body).toEqual({ chat: 'c', id: 'w' })
  expect(useAskAgain.getState().held).toEqual({})
})

it('never refreshes another profile with the same id', async () => {
  await askAgainAt('default', 'c', 6000)
  await askAgainAt('other', 'c', 7000)
  answer = () => ({ status: 200, body: { held: [{ chat: 'c', profile: 'default', at: 9000, id: 'w' }] } })
  await refreshAskAgain('other', ['c'])
  expect(Object.values(useAskAgain.getState().held).map((h) => h.at)).toEqual([6000])
})

describe('following one press', () => {
  const c = 'cancel'
  const held = () => useAskAgain.getState().held[waitKey('default', c)]
  const row = { chat: c, profile: 'default', at: 6000, row: 7, id: 'first' }
  it.each(['kept', 'replaced', 'missed', 'tooLate'])('follows a lost hold reply through Cancel (%s)', async (stage) => {
    const sent: string[] = []
    let operation: string | undefined
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      const token = new Headers(init.headers).get('murmur-operation')
      if (init.method === 'GET') {
        expect(token).toBeTruthy()
        const held = stage === 'replaced' ? [{ ...row, id: 'new' }] : stage === 'tooLate' && operation !== token ? [] : [row]
        return Response.json({ held, outcome: operation === token ? { ok: true, id: row.id } : undefined })
      }
      if (path.endsWith('/cancel')) {
        sent.push(JSON.parse(String(init.body)).id)
        if (stage === 'missed') throw Error('offline')
        return Response.json(stage === 'tooLate' ? { ok: false, result: stage } : { ok: true, result: 'cancelled' })
      }
      operation = token ?? undefined
      throw Error('lost')
    })
    const hold = askAgainAt('default', c, 6000, 7)
    const cancel = dontAskAgain('default', c)
    expect(held()).toBeUndefined()
    const results = await Promise.allSettled([hold, cancel])
    expect(results[0].status).toBe('fulfilled')
    expect(results[1].status).toBe(stage === 'kept' ? 'fulfilled' : 'rejected')
    expect(sent).toEqual(stage === 'replaced' ? [] : stage === 'missed' ? ['first', 'first'] : ['first'])
    expect(held()?.wait?.id).toBe(stage === 'missed' ? 'first' : stage === 'replaced' ? 'new' : undefined)
  })

  it('does not mistake confirmation of a hold for cancellation', async () => {
    await askAgainAt('default', c, 6000, 7)
    answer = (path) => path.endsWith('/cancel') ? { status: 502, body: null }
      : { status: 200, body: { held: [{ ...row, id: 'w' }], outcome: { ok: true, id: 'w' } } }
    await expect(dontAskAgain('default', c)).rejects.toThrow()
    expect(held()?.wait?.id).toBe('w')
  })

  it.each(['cancel', 'now'])('checks the receipt of a lost %s without another POST', async (which) => {
    await askAgainAt('default', c, 6000, 7)
    const operations: (string | null)[] = []
    const prefer: (string | null)[] = []
    vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
      operations.push(new Headers(init.headers).get('murmur-operation'))
      prefer.push(new Headers(init.headers).get('prefer'))
      if (init.method === 'POST') throw Error('lost')
      return Response.json({ held: [], outcome: which === 'now' ? { result: 'accepted' } : { ok: true, result: 'cancelled' } })
    })
    const press = () => which === 'now' ? tryKept('default', c) : dontAskAgain('default', c)
    await Promise.all([press(), press()])
    expect(operations).toEqual([expect.any(String), operations[0]])
    expect(prefer).toEqual(['return=minimal', null])
    expect(held()).toBeUndefined()
  })
})

describe('one missing request or response', () => {
  const row = { chat: 'c', profile: 'default', at: 6000, row: 7, id: 'w' }
  const kept = () => useAskAgain.getState().held[waitKey('default', 'c')]
  for (const when of ['before', 'after']) {
    it.each(['hold', 'now', 'cancel'])('recovers %s lost ' + when + ' the server acts', async (action) => {
      const hold = () => askAgainAt('default', 'c', 6000, 7)
      if (action !== 'hold') await hold()
      const requests: string[] = []
      let processed = 0
      let outcome: unknown
      vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
        const operation = new Headers(init.headers).get('murmur-operation')
        if (init.method === 'GET') {
          expect(operation).toBe(requests[0])
          return Response.json({ held: (action === 'hold') === !!processed ? [row] : [], outcome })
        }
        expect(operation).toBeTruthy()
        requests.push(operation!)
        if (when === 'before' && requests.length === 1) throw Error('missing request')
        processed++
        outcome = path.endsWith('/now') ? { result: 'accepted' }
          : path.endsWith('/cancel') ? { ok: true, result: 'cancelled' } : { ok: true, id: row.id }
        if (when === 'after') throw Error('missing response')
        return Response.json(outcome)
      })
      await (action === 'hold' ? hold() : action === 'now' ? tryKept('default', 'c') : dontAskAgain('default', 'c'))
      expect(requests).toEqual(when === 'before' ? [requests[0], requests[0]] : [requests[0]])
      expect(processed).toBe(1)
      expect(kept()?.wait?.id).toBe(action === 'hold' ? row.id : undefined)
    })
  }

  it.each(['hold', 'now', 'cancel'])('leaves a successor alone after a missing %s', async (action) => {
    const hold = () => askAgainAt('default', 'c', 6000, 7)
    if (action !== 'hold') await hold()
    let posts = 0
    vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
      if (init.method === 'GET') return Response.json({ held: [{ ...row, id: 'next' }] })
      posts++
      throw Error('lost')
    })
    await expect(action === 'hold' ? hold() : action === 'now' ? tryKept('default', 'c') : dontAskAgain('default', 'c')).rejects.toThrow()
    expect(posts).toBe(1)
    expect(kept()?.wait?.id).toBe('next')
  })
})

describe('a control still in flight after eight seconds', () => {
  const row = { chat: 'c', profile: 'default', at: 6000, row: 7, id: 'w' }
  const kept = () => useAskAgain.getState().held[waitKey('default', 'c')]
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  for (const present of [true, false]) {
    it.each(['hold', 'now', 'cancel'])('shows the current wait (' + present + ') during a slow %s and applies its own receipt', async (action) => {
      const hold = () => askAgainAt('default', 'c', 6000, 7)
      if (action !== 'hold') await hold()
      let finish!: (res: Response) => void
      const requests: RequestInit[] = []
      vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
        requests.push(init)
        if (init.method === 'GET') return Response.json({ held: present ? [row] : [] })
        return new Promise<Response>((resolve) => { finish = resolve })
      })
      const done = action === 'hold' ? hold() : action === 'now' ? tryKept('default', 'c') : dontAskAgain('default', 'c')
      await vi.advanceTimersByTimeAsync(7999)
      expect(requests).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect.soft(requests.map((r) => r.method)).toEqual(['POST', 'GET'])
      expect.soft(new Headers(requests[1]?.headers).has('murmur-operation')).toBe(false)
      expect.soft(kept()?.wait?.id).toBe(present ? row.id : undefined)
      expect.soft(kept()?.pending).toBeUndefined()
      expect.soft(requests[0].signal?.aborted).toBeFalsy()
      finish(Response.json(action === 'hold' ? { ok: true, id: row.id }
        : action === 'now' ? { result: 'accepted' } : { ok: true, result: 'cancelled' }))
      await done
      expect(kept()?.wait?.id).toBe(action === 'hold' ? row.id : undefined)
    })
  }

  it('ignores the deadline read when it trails confirmation', async () => {
    let answer!: (res: Response) => void
    let read!: (res: Response) => void
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { read = resolve })))
    const done = askAgainAt('default', 'c', 6000, 7)
    await vi.advanceTimersByTimeAsync(8000)
    answer(Response.json({ ok: true, id: row.id }))
    await done
    read(Response.json({ held: [] }))
    await vi.advanceTimersByTimeAsync(0)
    expect(kept()?.wait?.id).toBe(row.id)
  })

  it('does not bring back a hold cancelled after the independent read', async () => {
    let finish!: (res: Response) => void
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve }))
      .mockResolvedValueOnce(Response.json({ held: [row] }))
      .mockResolvedValueOnce(Response.json({ ok: true, result: 'cancelled' })))
    const done = askAgainAt('default', 'c', 6000, 7)
    await vi.advanceTimersByTimeAsync(8000)
    expect(kept()?.wait?.id).toBe(row.id)
    await dontAskAgain('default', 'c')
    finish(Response.json({ ok: true, id: row.id }))
    await done
    expect(kept()).toBeUndefined()
  })
})
