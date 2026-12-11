import { describe, expect, it } from 'vitest'
import { groupsMoved } from './moved'

const group = (id: string, unread: boolean, live = false) => ({ id, unread, live })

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
