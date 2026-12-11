import { describe, expect, it } from 'vitest'
import { afterTap } from './reply-tap'

/** Somewhere a tap landed: inside these (by selector), in the row with this id. */
const spot = (inside: { reply?: boolean; row?: string; own?: boolean }) => ({
  closest: (selector: string) => {
    if (selector === '[data-reply]') return inside.reply ? { getAttribute: () => '' } : null
    if (selector === '[data-row]') return inside.row ? { getAttribute: () => inside.row! } : null
    return inside.own ? { getAttribute: () => null } : null
  },
})

describe('a tap in the thread, on a touch screen', () => {
  it('shows the actions of the reply it lands on', () => {
    expect(afterTap(null, spot({ reply: true, row: 'a1' }), false)).toBe('a1')
  })
  it('moves them to another reply when that one is tapped', () => {
    expect(afterTap('a1', spot({ reply: true, row: 'a2' }), false)).toBe('a2')
  })
  it('puts them away on a second tap, and on a tap anywhere else', () => {
    expect(afterTap('a1', spot({ reply: true, row: 'a1' }), false)).toBeNull()
    expect(afterTap('a1', spot({ row: 'u1' }), false)).toBeNull()
    expect(afterTap('a1', spot({}), false)).toBeNull()
  })
  it('leaves things alone when the tap was for a link, a button or a picture', () => {
    expect(afterTap('a1', spot({ reply: true, row: 'a2', own: true }), false)).toBeUndefined()
    expect(afterTap(null, spot({ reply: true, row: 'a2', own: true }), false)).toBeUndefined()
  })
  it('leaves things alone when the tap was about selected words', () => {
    expect(afterTap(null, spot({ reply: true, row: 'a1' }), true)).toBeUndefined()
    expect(afterTap('a1', spot({ row: 'u1' }), true)).toBeUndefined()
  })
})
