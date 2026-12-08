import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/kept', () => ({
  keyForAgent: (prefix: string, agentId: string, rest = '') => `${prefix}${agentId}${rest}`,
  keyForChat: (prefix: string, _id: string, name: string) => `${prefix}${name}`,
}))

const kept = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
})

const { carryDraft, newChatDraft } = await import('./use-draft')

describe('a blank chat that becomes a stored one', () => {
  beforeEach(() => kept.clear())

  it('keeps what was typed in it meanwhile, and the passages it answers', () => {
    kept.set('murmur:draft:default:new', 'And Sunday?')
    kept.set('murmur:draft-quotes:default:new', JSON.stringify(['a long lunch']))
    carryDraft(newChatDraft('default'), 'local-1')
    expect(Object.fromEntries(kept)).toEqual({
      'murmur:draft:local-1': 'And Sunday?',
      'murmur:draft-quotes:local-1': JSON.stringify(['a long lunch']),
    })
  })

  it('leaves the next blank chat empty, and the chat as it was when nothing was typed', () => {
    kept.set('murmur:draft:local-1', 'from before')
    carryDraft(newChatDraft('default'), 'local-1')
    expect(Object.fromEntries(kept)).toEqual({ 'murmur:draft:local-1': 'from before' })
  })
})
