import { describe, expect, it } from 'vitest'
import { keepSame } from './keep-same'

describe('a list made again, with what hasn’t changed left as it was', () => {
  type Chat = { id: string; title: string; at: number; busy?: string }
  const a: Chat = { id: 'a', title: 'Kyoto', at: 1 }
  const b = { id: 'b', title: 'Sourdough', at: 2 }
  const c = { id: 'c', title: 'Bike tire', at: 3 }

  it('is the list it was when nothing in it has changed', () => {
    const prev = [a, b, c]
    expect(keepSame(prev, [{ ...a }, { ...b }, { ...c }])).toBe(prev)
  })

  it('hands back the very chats that are as they were, and only the changed one anew', () => {
    const next = keepSame([a, b, c], [{ ...a }, { ...b, title: 'Why sourdough needs a starter' }, { ...c }])
    expect(next[0]).toBe(a)
    expect(next[1]).not.toBe(b)
    expect(next[1].title).toBe('Why sourdough needs a starter')
    expect(next[2]).toBe(c)
  })

  it('knows a chat by its id, wherever in the list it now is', () => {
    const d = { id: 'd', title: 'New chat', at: 4 }
    const next = keepSame([a, b, c], [d, { ...c }, { ...a }])
    expect(next).toEqual([d, c, a])
    expect(next[1]).toBe(c)
    expect(next[2]).toBe(a)
  })

  it('takes a field that came or went as a change', () => {
    const busy: Chat = { ...a, busy: 'working' }
    expect(keepSame([a], [busy])[0]).toBe(busy)
    expect(keepSame([busy], [{ ...a }])[0]).not.toBe(busy)
  })

  it('has nothing to keep the first time', () => {
    const next = [a]
    expect(keepSame(undefined, next)).toBe(next)
  })
})
