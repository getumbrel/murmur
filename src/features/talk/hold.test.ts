import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { holdAudio } from './hold'

const made: { src: string; loop: boolean; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> }[] = []

beforeEach(() => {
  made.length = 0
  vi.stubGlobal(
    'Audio',
    class {
      loop = false
      play = vi.fn(() => Promise.resolve())
      pause = vi.fn()
      load = vi.fn()
      removeAttribute = vi.fn()
      constructor(public src: string) {
        made.push(this)
      }
    },
  )
})
afterEach(() => vi.unstubAllGlobals())

const on = (userAgent: string) => vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 0 })

describe('the silence a call holds on an iPhone', () => {
  it('loops until it’s let go', () => {
    on('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)')
    const letGo = holdAudio()
    expect(made).toHaveLength(1)
    expect(made[0].loop).toBe(true)
    expect(made[0].play).toHaveBeenCalledOnce()
    expect(made[0].pause).not.toHaveBeenCalled()
    letGo()
    expect(made[0].pause).toHaveBeenCalledOnce()
  })

  it('is a real WAV, silent, and too short for Now Playing', () => {
    on('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)')
    holdAudio()
    const bytes = Uint8Array.from(atob(made[0].src.split(',')[1]), (c) => c.charCodeAt(0))
    const view = new DataView(bytes.buffer)
    expect(view.getUint32(4, true)).toBe(bytes.length - 8)
    expect(view.getUint32(40, true)).toBe(bytes.length - 44)
    expect((bytes.length - 44) / view.getUint32(28, true)).toBeLessThan(0.95)
    expect(bytes.subarray(44).every((b) => b === 128)).toBe(true)
  })

  it('is nothing anywhere else', () => {
    on('Mozilla/5.0 (Linux; Android 16) Chrome/140')
    holdAudio()()
    expect(made).toHaveLength(0)
  })
})
