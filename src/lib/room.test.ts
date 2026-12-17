import { beforeEach, describe, expect, it, vi } from 'vitest'

const kept = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
})

/** The app opened again: nothing in memory, only what the device kept. */
const opened = async () => {
  vi.resetModules()
  return import('./room')
}

describe('the room things take', () => {
  beforeEach(() => {
    kept.clear()
    vi.useFakeTimers()
  })

  it('is known from the second showing on, across opening the app again', async () => {
    const first = await opened()
    expect(first.roomOf('/tmp/cat.png')).toBeUndefined()
    first.keepRoom('/tmp/cat.png', 1024, 768)
    expect(first.roomOf('/tmp/cat.png')).toEqual({ w: 1024, h: 768 })
    vi.runAllTimers()
    expect((await opened()).roomOf('/tmp/cat.png')).toEqual({ w: 1024, h: 768 })
  })

  it('says nothing of what it was', async () => {
    const { keepRoom } = await opened()
    keepRoom('/home/me/private.png', 10, 10)
    vi.runAllTimers()
    expect([...kept.values()].join()).not.toContain('private')
  })

  it('forgets the ones longest unseen, and takes no size that isn’t one', async () => {
    const { keepRoom, roomOf } = await opened()
    keepRoom('broken', 0, 10)
    expect(roomOf('broken')).toBeUndefined()
    for (let i = 0; i < 900; i++) {
      keepRoom(`p${i}`, 10, 10)
      keepRoom('seen often', 20, 20)
    }
    expect(roomOf('p0')).toBeUndefined()
    expect(roomOf('p899')).toBeDefined()
    expect(roomOf('seen often')).toEqual({ w: 20, h: 20 })
  })

  it('starts afresh when what was kept can’t be read', async () => {
    kept.set('murmur:room', '{nope')
    expect((await opened()).roomOf('x')).toBeUndefined()
  })
})
