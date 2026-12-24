import { describe, expect, it } from 'vitest'
import { chatsElsewhere, groupsMoved } from './moved'

const group = (id: string, unread: boolean, live = false) => ({ id, unread, live })

describe('chats the way back can count', () => {
  const chats = [{ id: 'tomatoes', agent: 'atlas', at: 1 }, { id: 'lisbon', agent: 'atlas', at: 2 }, { id: 'lisbon', agent: 'wren', at: 3 }]

  it('are all but the one on screen, whose twin on another agent still counts', () => {
    expect(chatsElsewhere(chats, { id: 'lisbon', agent: 'atlas' })).toEqual([chats[0], chats[2]])
  })

  it('are one agent’s when that’s whose page it leads to', () => {
    expect(chatsElsewhere(chats, { id: 'tomatoes', agent: 'atlas' }, 'atlas')).toEqual([chats[1]])
    expect(chatsElsewhere(chats, {}, 'wren')).toEqual([chats[2]])
  })
})

describe('groups that moved elsewhere', () => {
  it('counts the unread ones', () => {
    expect(groupsMoved([group('lisbon', true), group('garden', false), group('book club', true)])).toBe(2)
  })

  it('leaves out one that’s talking right now', () => {
    expect(groupsMoved([group('lisbon', true, true), group('garden', true)])).toBe(1)
  })

  it('never counts the group on screen', () => {
    expect(groupsMoved([group('lisbon', true), group('garden', true)], 'lisbon')).toBe(1)
    expect(groupsMoved([group('lisbon', true)], 'lisbon')).toBe(0)
  })

  it('is nothing until the groups are known', () => {
    expect(groupsMoved(undefined, 'lisbon')).toBe(0)
  })
})
