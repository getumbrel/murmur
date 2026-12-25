import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeSocket } from './fake-socket'
import { GatewayTransportError } from './vendor/gateway-failure'

// A phone that slept, or left home, comes back with a socket that still looks open and leads nowhere. The page asks it
// for a sign of life as it comes back, and dials again when there's none, rather than sit in front of a dead one.

const { setHermesIds } = await import('./instance')
const { countWorking, rpc, startGateway, untilThere, useConnection, whenOpen } = await import('./gateway')
const { HermesError } = await import('./rest')

setHermesIds(['env'])
startGateway()
await whenOpen('env')
const socket = FakeSocket.all.find((s) => s.url)!

const pings = () => socket.calls.filter(([method]) => method === 'gateway.ping').length
const back = () => {
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(new Event('online'))
}
let went = 0
socket.onState((state) => void (state === 'closed' && went++))

beforeEach(() => {
  vi.useFakeTimers()
  socket.calls = []
  socket.answers = {}
  went = 0
})
afterEach(async () => {
  countWorking(() => 0)
  await vi.advanceTimersByTimeAsync(60_000)
  vi.useRealTimers()
})

describe('a connection that still looks open as the page comes back', () => {
  it('is asked once, and left alone if it answers', async () => {
    back()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(pings()).toBe(1)
    expect(went).toBe(0)
  })

  it('is alive to a Hermes that doesn’t know the question', async () => {
    socket.answers['gateway.ping'] = Promise.reject(Object.assign(new Error('Method not found'), { code: -32601 }))
    back()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(went).toBe(0)
  })

  it('is dropped and dialed again after five seconds without a word', async () => {
    socket.lost = true
    back()
    await vi.advanceTimersByTimeAsync(4900)
    expect(socket.connectionState).toBe('open')
    await vi.advanceTimersByTimeAsync(200)
    expect(socket.connectionState).toBe('closed')
    await vi.advanceTimersByTimeAsync(700)
    expect(socket.connectionState).toBe('open')
    expect(went).toBe(1)
  })

  it('gets a second chance in the middle of a reply, when Hermes can be slow to answer for itself', async () => {
    countWorking((hermes) => (hermes === 'env' ? 1 : 0))
    socket.lost = true
    back()
    await vi.advanceTimersByTimeAsync(7000)
    expect(went).toBe(0)
    await vi.advanceTimersByTimeAsync(6100)
    expect(pings()).toBe(2)
    expect(went).toBe(1)
  })

  it('isn’t asked while a photo goes up it, which any answer would wait behind', async () => {
    let arrived = (_: object) => {}
    socket.answers['image.attach_bytes'] = new Promise((resolve) => void (arrived = resolve))
    const photo = rpc('image.attach_bytes', { session_id: 's1', content_base64: 'AAA' }, undefined, 'env')
    await vi.advanceTimersByTimeAsync(0)
    back()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(pings()).toBe(0)
    arrived({ path: '/a.jpg' })
    await photo
    back()
    await vi.advanceTimersByTimeAsync(0)
    expect(pings()).toBe(1)
  })

  it('isn’t judged by a question put to the one before it', async () => {
    socket.lost = true
    back()
    await vi.advanceTimersByTimeAsync(2000)
    // It drops by itself, and the next is there before the question has run out of time.
    socket.invalidate()
    await vi.advanceTimersByTimeAsync(700)
    expect(socket.connectionState).toBe('open')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(went).toBe(1)
  })
})

describe('a photo or a file cut off with its connection', () => {
  const lost = () => new GatewayTransportError('disconnected', 'Lost connection to Hermes')

  it('goes again over the next', async () => {
    let cut = (_: Error) => {}
    socket.answers['image.attach_bytes'] = new Promise((_, reject) => void (cut = reject))
    const sent = untilThere('env', () => rpc('image.attach_bytes', { session_id: 's1', content_base64: 'AAA' }, undefined, 'env'))
    await vi.advanceTimersByTimeAsync(0)
    socket.answers['image.attach_bytes'] = { path: '/a.jpg' }
    socket.invalidate()
    cut(lost())
    await vi.advanceTimersByTimeAsync(700)
    expect(await sent).toEqual({ path: '/a.jpg' })
    expect(socket.calls.filter(([method]) => method === 'image.attach_bytes')).toHaveLength(2)
    expect(went).toBe(1)
  })

  it('first asks a socket that still looks open, in case it leads nowhere too', async () => {
    socket.lost = true
    const file = vi.fn().mockRejectedValueOnce(new HermesError(0, 'Can’t reach Hermes.')).mockResolvedValue('/a.pdf')
    const sent = untilThere('env', file)
    await vi.advanceTimersByTimeAsync(4900)
    expect(file).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(900)
    expect(await sent).toBe('/a.pdf')
    expect(went).toBe(1)
  })

  it('goes three times in all, and once when Hermes itself says no', async () => {
    const file = vi.fn().mockRejectedValue(lost())
    await expect(untilThere('env', file)).rejects.toThrow('Lost connection to Hermes')
    expect(file).toHaveBeenCalledTimes(3)
    const refused = vi.fn().mockRejectedValue(new HermesError(413, 'That file is too large to send.'))
    await expect(untilThere('env', refused)).rejects.toThrow('That file is too large to send.')
    expect(refused).toHaveBeenCalledTimes(1)
  })
})

describe('while the page is out of sight', () => {
  const onScreen = (visible: boolean) => {
    Object.assign(document, { visibilityState: visible ? 'visible' : 'hidden' })
    back()
  }
  const drop = () => {
    FakeSocket.down = () => true
    socket.invalidate()
  }
  /** Its agents get a moment to be back once someone looks. */
  const awayAMomentLater = async () => {
    const away = () => useConnection.getState('env').away
    expect(away()).toBe(false)
    onScreen(true)
    await vi.advanceTimersByTimeAsync(3900)
    expect(away()).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    expect(away()).toBe(true)
  }
  afterEach(() => {
    onScreen(true)
    FakeSocket.down = () => false
  })

  it('asks nothing', async () => {
    onScreen(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(pings()).toBe(0)
  })

  it.each([1000, 60_000])('doesn’t call a Hermes away that went %i ms before someone looks', async (ms) => {
    onScreen(false)
    drop()
    await vi.advanceTimersByTimeAsync(ms)
    await awayAMomentLater()
  })

  it('doesn’t call one away that went just before', async () => {
    drop()
    await vi.advanceTimersByTimeAsync(1000)
    onScreen(false)
    await vi.advanceTimersByTimeAsync(60_000)
    await awayAMomentLater()
  })
})
