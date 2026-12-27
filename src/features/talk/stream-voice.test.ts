import { beforeEach, describe, expect, it, vi } from 'vitest'

// Only the scheduling is under test: a clock, a socket and an AudioContext that write things down.
class FakeContext {
  sampleRate = 44100
  currentTime = 10
  destination = {}
  played: { at: number; frames: number; rate: number }[] = []
  heard: number[] = []
  createGain() {
    return { connect: () => {}, gain: { cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {} } }
  }
  createBuffer(_: number, frames: number, rate: number) {
    return { copyToChannel: (piece: Float32Array) => void this.heard.push(...piece), duration: frames / rate, frames, rate }
  }
  decodeAudioData = async () => ({ sampleRate: 24000, getChannelData: () => new Float32Array(2400) })
  createBufferSource() {
    const played = this.played
    return {
      buffer: undefined as undefined | { frames: number; rate: number },
      connect() {},
      stop() {},
      start(at: number) {
        played.push({ at, frames: this.buffer!.frames, rate: this.buffer!.rate })
      },
    }
  }
}
const ctx = new FakeContext()
vi.mock('./sounds', () => ({ audioContext: () => ctx }))
vi.mock('./voice', () => ({ speakError: (m: string) => m }))
const whole = vi.fn(async () => ({ data_url: 'data:audio/wav;base64,AAAA' }))
vi.mock('@/hermes/rest', async (real) => ({ ...(await real()), api: { post: () => whole() } }))

class FakeSocket {
  static last: FakeSocket
  binaryType = ''
  onmessage?: (m: { data: unknown }) => void
  onclose?: () => void
  onopen?: () => void
  constructor() {
    FakeSocket.last = this
  }
  send() {}
  close() {}
  chunk(ms: number, rate = 24000) {
    this.onmessage?.({ data: new Int16Array(Math.round((rate * ms) / 1000)).buffer })
  }
  event(e: object) {
    this.onmessage?.({ data: JSON.stringify(e) })
  }
}
vi.stubGlobal('WebSocket', FakeSocket)
vi.stubGlobal('location', { protocol: 'https:', host: 'test' })

const { StreamVoice } = await import('./stream-voice')

const say = () => {
  const voice = new StreamVoice('agent')
  voice.unlock()
  voice.say('Hello there.')
  FakeSocket.last.event({ type: 'start', sample_rate: 24000 })
  return { voice, socket: FakeSocket.last }
}

describe('streaming a sentence', () => {
  beforeEach(() => {
    ctx.played = []
    ctx.currentTime = 10
  })

  it('holds a cushion back before it starts', () => {
    const { socket } = say()
    socket.chunk(80)
    socket.chunk(80)
    expect(ctx.played).toEqual([])
    socket.chunk(80)
    expect(ctx.played).toHaveLength(1)
  })

  it('plays at the device’s own rate, so the browser has nothing to resample', () => {
    const { socket } = say()
    for (let i = 0; i < 6; i++) socket.chunk(80)
    expect(ctx.played.every((p) => p.rate === 44100)).toBe(true)
  })

  it('joins every piece to the sample', () => {
    const { socket } = say()
    for (let i = 0; i < 8; i++) socket.chunk(80)
    socket.event({ type: 'end' })
    expect(ctx.played.length).toBeGreaterThan(2)
    for (let i = 1; i < ctx.played.length; i++) {
      const before = ctx.played[i - 1]
      expect(Math.round(ctx.played[i].at * 44100)).toBe(Math.round(before.at * 44100) + before.frames)
    }
  })

  it('sounds the same however the network cuts it up', () => {
    const sound = Int16Array.from({ length: 12000 }, (_, i) => 8000 * Math.sin(i / 20)).buffer
    const heard = (size: number) => {
      ctx.heard = []
      const { socket } = say()
      for (let at = 0; at < sound.byteLength; at += size) socket.onmessage?.({ data: sound.slice(at, at + size) })
      socket.event({ type: 'end' })
      return ctx.heard
    }
    const whole = heard(sound.byteLength)
    expect(whole.length).toBeGreaterThan(22000)
    // An odd length ends halfway through a sample.
    expect(heard(961)).toEqual(whole)
  })

  it('doesn’t wait for a cushion a short sentence will never fill', () => {
    const { socket } = say()
    socket.chunk(80)
    socket.event({ type: 'end' })
    expect(ctx.played).toHaveLength(1)
  })

  it('says one it can’t stream once, fetched whole', async () => {
    const voice = new StreamVoice('agent')
    voice.say('Hello there.')
    // Hermes says so, and then hangs up.
    FakeSocket.last.event({ type: 'fallback' })
    FakeSocket.last.onclose?.()
    await vi.waitFor(() => expect(ctx.played).toHaveLength(1))
    await new Promise((settle) => setTimeout(settle))
    expect(whole).toHaveBeenCalledTimes(1)
    expect(ctx.played).toHaveLength(1)
  })

  it('never holds a piece back while speech is playing', () => {
    const { socket } = say()
    for (let i = 0; i < 3; i++) socket.chunk(80)
    // Nearly through what it has: the next piece goes on the end at once, however little there is.
    const { at, frames } = ctx.played[0]
    ctx.currentTime = at + frames / 44100 - 0.05
    socket.chunk(80)
    expect(ctx.played).toHaveLength(2)
    expect(Math.round(ctx.played[1].at * 44100)).toBe(Math.round(at * 44100) + frames)
  })

  it('holds back more after running dry', () => {
    const { socket } = say()
    for (let i = 0; i < 3; i++) socket.chunk(80)
    expect(ctx.played).toHaveLength(1)
    // Everything scheduled has played, and the model is late.
    ctx.currentTime += 5
    for (let i = 0; i < 4; i++) socket.chunk(80)
    expect(ctx.played).toHaveLength(1)
    socket.chunk(80)
    expect(ctx.played).toHaveLength(2)
  })
})
