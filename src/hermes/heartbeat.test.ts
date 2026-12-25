import { beforeEach, expect, it, vi } from 'vitest'

// Hermes's own client and its heartbeat, over a stand-in for the browser's socket. (The gateway's other tests have one
// for the client itself: fake-socket.ts.) A photo goes up in one message, and what's asked after it waits behind it.

class Socket extends EventTarget {
  static OPEN = 1
  static all: Socket[] = []
  readyState = 1
  /** Open as far as this side can tell: whatever goes up it never gets there, and nobody says so. */
  dead = false
  /** How long a photo takes to go up, and when what's been sent so far is through. */
  slow = 0
  private through = 0
  constructor() {
    super()
    Socket.all.push(this)
    queueMicrotask(() => {
      this.dispatchEvent(new Event('open'))
      this.say({ method: 'event', params: { type: 'gateway.ready', payload: { heartbeat: true } } })
    })
  }
  say(frame: object) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }))
  }
  send(text: string) {
    const { id, method } = JSON.parse(text)
    this.through = Math.max(this.through, Date.now()) + (method === 'image.attach_bytes' ? this.slow : 0)
    setTimeout(() => this.dead || this.say({ id, result: {} }), this.through - Date.now())
  }
  close() {
    this.readyState = 3
  }
}
vi.stubGlobal('WebSocket', Socket)
vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:5173', search: '' })
vi.stubGlobal('document', Object.assign(new EventTarget(), { cookie: '', visibilityState: 'visible' }))
vi.stubGlobal('window', new EventTarget())
vi.useFakeTimers()

const { setHermesIds } = await import('./instance')
const { rpc, startGateway, untilThere, whenOpen } = await import('./gateway')
setHermesIds(['env'])
startGateway()

const photo = (ms?: number) =>
  untilThere('env', () => rpc('image.attach_bytes', { session_id: 's1', content_base64: 'AAA' }, ms, 'env'))

beforeEach(async () => {
  await whenOpen('env')
  Socket.all = Socket.all.slice(-1)
})

it.each([
  ['the phone slept', 90_000, undefined, 6000],
  ['someone was away a moment', 5000, undefined, 36_000],
  ['its time is up', 0, 10_000, 10_000],
])('a photo on a connection that died without a word goes again over the next once %s', async (_, away, limit, soon) => {
  Socket.all[0].dead = true
  const sent = photo(limit)
  await vi.advanceTimersByTimeAsync(1000)
  // (Asleep, no timer runs.)
  vi.setSystemTime(Date.now() + away)
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(soon)
  expect(Socket.all).toHaveLength(2)
  expect(await sent).toEqual({})
})

it('a photo that takes its time over a slow connection gets there, and only then is a silence taken for the end', async () => {
  const [socket] = Socket.all
  socket.slow = 100_000
  const sent = photo()
  await vi.advanceTimersByTimeAsync(100_000)
  expect(await sent).toEqual({})
  expect(Socket.all).toHaveLength(1)
  socket.dead = true
  await vi.advanceTimersByTimeAsync(61_000)
  expect(Socket.all).toHaveLength(2)
})
