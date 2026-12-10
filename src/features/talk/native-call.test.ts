import { beforeEach, describe, expect, it, vi } from 'vitest'

// The call, as a store of its own: only what the island reads, and the two buttons it presses.
const talk = vi.hoisted(() => ({ endCall: vi.fn(), setMuted: vi.fn() }))
vi.mock('./talk', async () => {
  const { create } = await import('zustand')
  return {
    useTalk: create(() => ({ open: false, profile: undefined as string | undefined, phase: 'connecting', startedAt: 0, muted: false, level: 0 })),
    endCall: talk.endCall,
    setMuted: talk.setMuted,
  }
})

const { callState, nowFor, watchCall } = await import('./native-call')
const { useTalk } = await import('./talk')

const basil = { id: 'basil', name: 'Basil', hue: 28, seed: 'basil' }

describe('the call in the island', () => {
  beforeEach(() => {
    useTalk.setState({ open: false, profile: undefined, phase: 'connecting', startedAt: 0, muted: false, level: 0 })
    talk.endCall.mockClear()
    talk.setMuted.mockClear()
  })

  it('puts every phase of the call into one of five words', () => {
    expect(callState('connecting')).toBe('connecting')
    expect(callState('listening')).toBe('listening')
    expect(callState('hearing')).toBe('listening')
    expect(callState('transcribing')).toBe('thinking')
    expect(callState('thinking')).toBe('thinking')
    expect(callState('waiting')).toBe('thinking')
    expect(callState('speaking')).toBe('speaking')
    expect(callState('ended')).toBe('ended')
  })

  it('says nothing for a call with another agent, or none', () => {
    const call = { open: true, profile: 'scout', phase: 'listening' as const, startedAt: 5, muted: false }
    expect(nowFor(call, basil)).toBeNull()
    expect(nowFor({ ...call, profile: 'basil', open: false }, basil)).toBeNull()
    expect(nowFor({ ...call, profile: 'basil' }, undefined)).toBeNull()
    expect(nowFor({ ...call, profile: 'basil' }, basil)).toEqual({ agent: basil, state: 'listening', since: 5, muted: false })
  })

  it('speaks only when what the island shows changes, then null once the call is gone', () => {
    const call = vi.fn()
    const events = new EventTarget()
    const watch = watchCall({ call }, events)
    useTalk.setState({ open: true, profile: 'basil', phase: 'connecting', startedAt: 1000 })
    watch.with(basil)
    expect(call).toHaveBeenLastCalledWith({ agent: basil, state: 'connecting', since: 1000, muted: false })
    useTalk.setState({ phase: 'listening' })
    // Your voice, many times a second: nothing the island shows.
    for (let i = 0; i < 50; i++) useTalk.setState({ level: i / 50 })
    useTalk.setState({ phase: 'hearing' })
    expect(call).toHaveBeenCalledTimes(2)
    useTalk.setState({ muted: true })
    useTalk.setState({ phase: 'thinking' })
    useTalk.setState({ phase: 'transcribing' })
    useTalk.setState({ phase: 'speaking' })
    useTalk.setState({ phase: 'ended' })
    expect(call.mock.calls.map(([now]) => now && `${now.state}${now.muted ? ' muted' : ''}`)).toEqual([
      'connecting',
      'listening',
      'listening muted',
      'thinking muted',
      'speaking muted',
      'ended muted',
    ])
    useTalk.setState({ open: false })
    expect(call).toHaveBeenLastCalledWith(null)
    useTalk.setState({ level: 0 })
    expect(call).toHaveBeenCalledTimes(7)
    watch.stop()
  })

  it('ends and mutes through the call’s own buttons when the island asks', () => {
    const events = new EventTarget()
    const watch = watchCall({ call: vi.fn() }, events)
    const press = (action: string) => events.dispatchEvent(new CustomEvent('murmur:call', { detail: { action } }))
    // No call: nothing to do.
    press('end')
    expect(talk.endCall).not.toHaveBeenCalled()
    useTalk.setState({ open: true, profile: 'basil' })
    press('mute')
    press('unmute')
    press('end')
    press('something else')
    expect(talk.setMuted.mock.calls).toEqual([[true], [false]])
    expect(talk.endCall).toHaveBeenCalledTimes(1)
    watch.stop()
    press('end')
    expect(talk.endCall).toHaveBeenCalledTimes(1)
  })

  it('clears an active call on pagehide so a reload never leaves a zombie Live Activity', () => {
    const call = vi.fn()
    const events = new EventTarget()
    const watch = watchCall({ call }, events)
    // No active call: pagehide says nothing.
    events.dispatchEvent(new Event('pagehide'))
    expect(call).not.toHaveBeenCalled()
    // Active call: pagehide clears it once.
    useTalk.setState({ open: true, profile: 'basil', phase: 'listening', startedAt: 1000 })
    watch.with(basil)
    expect(call).toHaveBeenCalledTimes(1)
    events.dispatchEvent(new Event('pagehide'))
    expect(call).toHaveBeenLastCalledWith(null)
    expect(call).toHaveBeenCalledTimes(2)
    // Already cleared: a second pagehide does nothing.
    events.dispatchEvent(new Event('pagehide'))
    expect(call).toHaveBeenCalledTimes(2)
    // Stopped: pagehide listener is removed.
    useTalk.setState({ phase: 'speaking' })
    expect(call).toHaveBeenCalledTimes(3)
    watch.stop()
    events.dispatchEvent(new Event('pagehide'))
    expect(call).toHaveBeenCalledTimes(3)
  })
})
