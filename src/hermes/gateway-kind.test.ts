import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeSocket, tick } from './fake-socket'
import { GatewayTransportError } from './vendor/gateway-failure'

// Each connection's first frame says where that Hermes keeps its chats; calls
// wait for it, and go in that kind's words. A Hermes restarted the other way
// is heard as a change, and nothing of one kind's is sent to the other.

const { gateway, openChats, rpc, startGateway, chatModel } = await import('./gateway')

// It says where its chats are only when a test has it say so.
FakeSocket.silent = true
startGateway()
const [socket] = FakeSocket.all

/** Hermes restarting: the socket drops, and comes back saying where its chats are now. */
async function restart(session_authority: boolean) {
  socket.set('closed')
  socket.set('open')
  socket.ready(session_authority)
  await tick()
}

const heard: [string, string | undefined][] = []
gateway.onModel((model, _hermes, was) => heard.push([model, was]))

beforeEach(() => {
  socket.calls.length = 0
})

describe('a Hermes that keeps its chats in its dashboard', () => {
  it('is asked nothing until it says so, then in Murmur’s own words', async () => {
    const asking = rpc('config.set', { session_id: 'rt-1', key: 'yolo', value: '1', scope: 'session' })
    await tick()
    expect(socket.calls).toEqual([])
    socket.ready(false)
    await asking
    expect(socket.calls).toEqual([['config.set', { session_id: 'rt-1', key: 'yolo', value: '1', scope: 'session' }]])
    expect(chatModel(null)).toBe('legacy')
    expect(heard).toEqual([['legacy', undefined]])
  })

  it('is asked for a chat in a project by the project’s folder', async () => {
    await rpc('session.create', { profile: 'default', project_id: 'p1', cwd: '/launch' })
    expect(socket.calls).toEqual([['session.create', { profile: 'default', cwd: '/launch', cwd_explicit: true }]])
  })

  it('is asked to undo by name, as it always was', async () => {
    await rpc('session.undo', { session_id: 'rt-1' })
    expect(socket.calls).toEqual([['session.undo', { session_id: 'rt-1' }]])
  })
})

describe('restarted to keep them in its gateway', () => {
  it('is heard as a change', async () => {
    await restart(true)
    expect(chatModel(null)).toBe('gateway')
    expect(heard.at(-1)).toEqual(['gateway', 'legacy'])
  })

  it('is asked in the gateway’s words', async () => {
    await rpc('config.set', { session_id: 's1', key: 'yolo', value: '1', scope: 'session' })
    expect(socket.calls).toEqual([['config.set', { session_id: 's1', key: 'yolo', value: '1' }]])
    await expect(rpc('session.undo', { session_id: 's1' })).rejects.toMatchObject({ code: -32601 })
  })

  it.each([true, false])('checks the original destination again before resending (still there: %s)', async (same) => {
    let valid = true
    const request = vi.spyOn(socket, 'request').mockImplementationOnce(async () => {
      socket.set('closed')
      throw new GatewayTransportError('disconnected', 'Lost connection to Hermes')
    })
    try {
      const pending = rpc('prompt.submit', { session_id: 's1', text: 'Tea' }, undefined, null, () => valid)
      await tick()
      expect(request).toHaveBeenCalledTimes(1)
      valid = same
      socket.set('open')
      socket.ready(true)
      if (same) {
        await pending
        expect(request.mock.calls[1]).toEqual(request.mock.calls[0])
      } else {
        await expect(pending).rejects.toThrow()
        expect(request).toHaveBeenCalledTimes(1)
      }
    } finally {
      request.mockRestore()
    }
  })

  it('hands the agent’s questions to the app as the requests it answers, and the answer back by id', async () => {
    const asked: { method: string; params: Record<string, unknown>; respond: (r: unknown) => void }[] = []
    const off = gateway.onRequest((req) => void asked.push(req as never))
    socket.emit('approval.request', { kind: 'approval', prompt_id: 'p1', execution_generation: 3, command: 'ls', choices: ['once', 'deny'] }, 's1')
    off()
    expect(asked).toMatchObject([{ method: 'approval', params: { request_id: 'p1', command: 'ls' } }])
    asked[0].respond({ choice: 'once' })
    await tick()
    expect(socket.calls).toEqual([['approval.respond', { session_id: 's1', prompt_id: 'p1', execution_generation: 3, choice: 'once' }]])
  })

  it('has a chat look for apps connected elsewhere before the first message once you’re back at the page', async () => {
    socket.answers['session.resume'] = { session_id: 's1', subscription_id: 'here' }
    socket.answers['reload.mcp'] = { session: 'unchanged' }
    await rpc('session.resume', { session_id: 's1' })
    const asked = async () => {
      socket.calls.length = 0
      await rpc('prompt.submit', { session_id: 's1', text: 'Tea' })
      return socket.calls.map(([method]) => method)
    }
    window.dispatchEvent(new Event('focus'))
    expect(await asked()).toEqual(['config.get', 'reload.mcp', 'prompt.submit'])
    expect(await asked()).toEqual(['prompt.submit'])
  })
})

describe('restarted back to its dashboard', () => {
  it('is heard as a change, and sent nothing of the gateway’s', async () => {
    await restart(false)
    expect(heard.at(-1)).toEqual(['legacy', 'gateway'])
    await rpc('prompt.submit', { session_id: 'rt-2', text: 'Hello again' })
    expect(socket.calls).toEqual([['prompt.submit', { session_id: 'rt-2', text: 'Hello again' }]])
  })

  it('a redial that says the same changes nothing', async () => {
    const before = heard.length
    await restart(false)
    expect(heard).toHaveLength(before)
  })

  it('knows whose chats are open on this connection, for as long as it lasts', async () => {
    socket.answers['session.create'] = { session_id: 'rt-3' }
    await rpc('session.create', { profile: 'atlas' })
    socket.answers['session.resume'] = { session_id: 'rt-4' }
    await rpc('session.resume', { session_id: 'stored-4', profile: 'atlas' })
    socket.answers['session.resume'] = { session_id: 'rt-5' }
    await rpc('session.resume', { session_id: 'stored-5' })
    expect(openChats(null, 'atlas')).toEqual(['rt-3', 'rt-4'])
    expect(openChats(null, 'default')).toEqual(['rt-5'])
    await rpc('session.close', { session_id: 'rt-3' })
    expect(openChats(null, 'atlas')).toEqual(['rt-4'])
    // (Its chats end with it.)
    await restart(false)
    expect(openChats(null, 'atlas')).toEqual([])
    delete socket.answers['session.create']
    delete socket.answers['session.resume']
  })
})

describe('a Hermes that never says where its chats are', () => {
  it('is taken to keep its chats in its dashboard, after a wait', async () => {
    vi.useFakeTimers()
    try {
      socket.set('closed')
      socket.set('open')
      const asking = rpc('session.list', { scope: 'stored' })
      await vi.advanceTimersByTimeAsync(65_000)
      await asking
      expect(socket.calls).toEqual([['session.list', { scope: 'stored' }]])
      // And the next call doesn't wait again.
      const next = rpc('session.list', {})
      await vi.advanceTimersByTimeAsync(0)
      await next
      expect(socket.calls).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for the next connection when a dashboard closes one while its gateway comes up', async () => {
    vi.useFakeTimers()
    try {
      // A dashboard holds a connection while it waits for its gateway, and may
      // give up on it: that one said nothing, but the next one may.
      socket.set('closed')
      socket.set('open')
      const asking = rpc('session.list', { scope: 'stored' })
      await vi.advanceTimersByTimeAsync(43_000)
      socket.set('closed')
      socket.set('open')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(socket.calls).toEqual([])
      socket.ready(true)
      await asking
      expect(socket.calls.length).toBeGreaterThan(0)
      expect(chatModel()).toBe('gateway')
    } finally {
      vi.useRealTimers()
    }
  })
})
