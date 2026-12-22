import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())

it('drops a sound still loading when its call ended and the next one began', async () => {
  const sources: unknown[] = []
  class FakeContext {
    destination = {}
    currentTime = 0
    resume = async () => {}
    close = async () => {}
    decodeAudioData = async () => ({})
    createGain = () => ({ gain: { value: 0, setTargetAtTime() {} }, connect() {} })
    createBufferSource = () => {
      const source = { connect() {}, start: () => sources.push(this), stop() {} }
      return source
    }
  }
  vi.stubGlobal('AudioContext', FakeContext)
  vi.stubGlobal('fetch', async () => ({ arrayBuffer: async () => new ArrayBuffer(0) }))
  const { audioContext, closeSounds, loopSound, playSound, unlockSounds } = await import('./sounds')
  unlockSounds()
  playSound('disconnect')
  closeSounds()
  unlockSounds()
  const now = audioContext()
  loopSound('recording')
  await new Promise((done) => setTimeout(done, 0))
  expect(sources).toEqual([now])
})
