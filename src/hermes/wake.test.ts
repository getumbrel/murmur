import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeSocket } from './fake-socket'

// A phone that slept, or left home, comes back with a socket that still looks open and leads nowhere. The page asks it
// for a sign of life as it comes back, and dials again when there's none, rather than sit in front of a dead one.

const { setHermesIds } = await import('./instance')
const { countWorking, rpc, startGateway, whenOpen } = await import('./gateway')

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

it('asks nothing while the page is out of sight', async () => {
  Object.assign(document, { visibilityState: 'hidden' })
  back()
  await vi.advanceTimersByTimeAsync(1000)
  expect(pings()).toBe(0)
  Object.assign(document, { visibilityState: 'visible' })
})
