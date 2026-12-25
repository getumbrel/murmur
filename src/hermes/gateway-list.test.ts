import { describe, expect, it } from 'vitest'
import { FakeSocket, settled, tick } from './fake-socket'

// A first visit whose page didn't come from Murmur's server (development, where
// Vite serves it) carries no list of Hermes: until the server's first answer
// names them, a call goes to a stand-in for "the first". Nothing dials that
// stand-in once the list is in, so a call still waiting on it must fail (and be
// asked again, of the Hermes that's really there) rather than wait for ever:
// that wait was a first load stuck on the splash.

const { hermesIds, setHermesIds } = await import('./instance')
const { openSoon, rpc, startGateway, whenOpen } = await import('./gateway')

// The second Hermes (below) is down.
FakeSocket.down = (url) => url.includes('k3f9')

describe('a call made before the server has named any Hermes', () => {
  // The agent list, asked as the app first draws (by the connection banner, say).
  const asking = rpc('profiles.list', {})
  const isSettled = settled(asking)

  it('waits while there is still no list', async () => {
    expect(hermesIds()).toEqual([])
    await tick()
    expect(isSettled()).toBe(false)
  })

  it('fails once the list names the Hermes there are, rather than wait on a socket nobody dials', async () => {
    // The server's first answer names them (AccessGate takes them).
    expect(setHermesIds(['env'])).toBe(true)
    await expect(asking).rejects.toThrow('Not connected to Hermes')
  })

  it('is answered when asked again, by the Hermes that is really there', async () => {
    startGateway()
    await expect(rpc('profiles.list', {})).resolves.toEqual({})
    const dialed = FakeSocket.all.filter((s) => s.url)
    expect(dialed.map((s) => s.url)).toEqual(['ws://localhost:5173/hermes/api/ws?hermes=env'])
    expect(dialed[0].calls).toEqual([['profiles.list', {}]])
  })
})

describe('a Hermes the app doesn’t have', () => {
  it('is never waited on', async () => {
    await expect(whenOpen('gone')).rejects.toThrow('Not connected to Hermes')
    await expect(whenOpen(null)).rejects.toThrow('Not connected to Hermes')
    await expect(openSoon('gone', 60_000)).resolves.toBe(false)
  })

  it('stops being waited on when it’s removed', async () => {
    expect(setHermesIds(['env', 'k3f9'])).toBe(true)
    // Its socket is down, so a call waits for it to come back…
    const waiting = whenOpen('k3f9')
    const isSettled = settled(waiting)
    await tick()
    expect(isSettled()).toBe(false)
    // …until it's no longer one of the app's.
    expect(setHermesIds(['env'])).toBe(true)
    await expect(waiting).rejects.toThrow('Not connected to Hermes')
  })
})
