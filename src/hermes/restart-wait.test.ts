import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeSocket, settled } from './fake-socket'

// A send waits for a restart under way (state/chats.ts deliver). Asked for, a restart takes
// Hermes's connection down a second or two later: a message sent before then would be cut off
// with it, so it waits until the connection's gone and back. A restart that never takes it down
// (Hermes refused, or restarted without dropping this page) isn't waited on past a few seconds.

const { setHermesIds } = await import('./instance')
const { startGateway, whenOpen, whenRestarted, RESTART_GRACE_MS } = await import('./gateway')
const { isRestarting, noteRestart } = await import('./restarts')

setHermesIds(['env'])
startGateway()
await whenOpen('env')
const socket = FakeSocket.all.find((s) => s.url)!

afterEach(() => vi.useRealTimers())
// (Each restart later than the connection last opened: one from before then is over.)
let later = 0
const restartNow = () => {
  vi.useFakeTimers({ now: Date.now() + (later += 3_600_000) })
  noteRestart('env')
}

describe('a message sent with no restart under way', () => {
  it('goes at once', async () => {
    expect(isRestarting('env')).toBe(false)
    await expect(whenRestarted('env')).resolves.toBeUndefined()
  })
})

describe('a message sent just after a restart was asked for', () => {
  it('waits while the connection is still up, and while it’s down, and goes once it’s back', async () => {
    restartNow()
    const isSent = settled(whenRestarted('env'))
    await vi.advanceTimersByTimeAsync(1500)
    expect(isSent()).toBe(false)
    // SIGTERM: the connection goes…
    FakeSocket.down = () => true
    socket.set('closed')
    // …and stays down past the grace a connection that never drops gets.
    await vi.advanceTimersByTimeAsync(RESTART_GRACE_MS + 5000)
    expect(isSent()).toBe(false)
    // Back: the next redial gets through.
    FakeSocket.down = () => false
    await vi.advanceTimersByTimeAsync(30_000)
    expect(isSent()).toBe(true)
    expect(isRestarting('env')).toBe(false)
  })

  it('goes after a few seconds when the restart never takes the connection down', async () => {
    restartNow()
    const isSent = settled(whenRestarted('env'))
    await vi.advanceTimersByTimeAsync(RESTART_GRACE_MS - 100)
    expect(isSent()).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    expect(isSent()).toBe(true)
    // Nothing goes on saying Hermes is restarting.
    expect(isRestarting('env')).toBe(false)
  })
})

describe('a restart where Hermes keeps its dashboard apart', () => {
  it('lasts until the connection, open again at once, says Hermes is back', async () => {
    restartNow()
    const isSent = settled(whenRestarted('env'))
    FakeSocket.silent = true
    socket.set('closed')
    await vi.advanceTimersByTimeAsync(RESTART_GRACE_MS + 2000)
    // Open, but silent: Hermes isn't back yet.
    expect(socket.connectionState).toBe('open')
    expect(isRestarting('env')).toBe(true)
    expect(isSent()).toBe(false)
    FakeSocket.silent = false
    socket.ready()
    await vi.advanceTimersByTimeAsync(0)
    expect(isRestarting('env')).toBe(false)
    expect(isSent()).toBe(true)
  })
})

describe('a connection that drops for a restart Murmur’s server knows of', () => {
  it('says so at once, though this page never asked for it (another page did, or the server)', async () => {
    vi.useFakeTimers({ now: Date.now() + (later += 3_600_000) })
    const asked: string[] = []
    const fetching = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      asked.push(String(url))
      return new Response(JSON.stringify({ restarting: { env: 40 } }))
    })
    try {
      expect(isRestarting('env')).toBe(false)
      FakeSocket.down = () => true
      socket.set('closed')
      await vi.advanceTimersByTimeAsync(0)
      expect(asked).toEqual(['/murmur/session'])
      expect(isRestarting('env')).toBe(true)
      // Back: over.
      FakeSocket.down = () => false
      await vi.advanceTimersByTimeAsync(30_000)
      expect(isRestarting('env')).toBe(false)
    } finally {
      fetching.mockRestore()
    }
  })
})
