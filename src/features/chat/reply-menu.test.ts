import { describe, expect, it, vi } from 'vitest'
import { sendChoices, waitingChoices } from './reply-menu'

describe('choices for a message', () => {
  it('keeps Ask next on its own when the reply cannot change course', () => {
    const ask = vi.fn()
    const choices = sendChoices('Sam', ask)
    expect(choices.map((c) => [c.label, c.detail])).toEqual([['Ask next', 'Sends after this reply']])
    choices[0].onSelect()
    expect(ask).toHaveBeenCalledOnce()
  })

  it('names the agent and keeps “stops and” together in the second choice', () => {
    const ask = vi.fn()
    const change = vi.fn()
    const choices = sendChoices('Sam', ask, change)
    expect(choices.map((c) => c.label)).toEqual(['Ask next', 'Change course'])
    expect(choices[1].detail).toBe('Sam stops\u00a0and starts on this')
    choices[1].onSelect()
    expect(change).toHaveBeenCalledOnce()
    expect(ask).not.toHaveBeenCalled()
  })

  it.each([true, false])('keeps both local choices, even with no way to add to a reply (can send: %s)', (canSend) => {
    const pick = vi.fn()
    const choices = waitingChoices(canSend, pick)
    expect(choices.map((c) => c.label)).toEqual([...(canSend ? ['Send now'] : []), 'Edit', 'Take back'])
    choices.forEach((c) => c.onSelect())
    expect(pick.mock.calls.flat()).toEqual([...(canSend ? ['now'] : []), 'edit', 'back'])
  })
})
