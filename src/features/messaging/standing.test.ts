import { describe, expect, it } from 'vitest'
import { atRest, messagingNote, underway, type Messenger, type Standing } from './standing'

const off: Standing = { pending: false, unread: false, live: false, underway: false, line: '', attention: false, waiting: 0 }
const on: Standing = { ...off, live: true }
const all = (each: Partial<Record<Messenger, Partial<Standing>>>): Record<Messenger, Standing> => ({
  telegram: { ...off, ...each.telegram },
  whatsapp: { ...off, ...each.whatsapp },
  matrix: { ...off, ...each.matrix },
})

describe('messagingNote', () => {
  it('counts the apps it answers on', () => {
    expect(messagingNote(all({}))).toBe('Off')
    expect(messagingNote(all({ telegram: on }))).toBe('1 on')
    expect(messagingNote(all({ telegram: on, matrix: on }))).toBe('2 on')
  })

  it('waits for every app before counting', () => {
    expect(messagingNote(all({ telegram: on, whatsapp: { pending: true } }))).toBeUndefined()
  })

  it('never says it’s off when nobody could say', () => {
    const unread = { unread: true }
    expect(messagingNote(all({ telegram: unread, whatsapp: unread, matrix: unread }))).toBe('Open')
    expect(messagingNote(all({ telegram: on, matrix: unread }))).toBe('1 on')
  })

  it('puts a setup on its way first, even while another is still loading', () => {
    expect(messagingNote(all({ matrix: { step: 'Invite sent' }, whatsapp: { pending: true } }))).toBe('Invite sent')
    expect(messagingNote(all({ telegram: { ...on, waiting: 2 }, whatsapp: { step: 'Linking' } }))).toBe('Linking')
  })

  it('says how many people are waiting, across apps, before how many are on', () => {
    expect(messagingNote(all({ telegram: { ...on, waiting: 1 }, whatsapp: { ...on, waiting: 2 } }))).toBe('3 waiting')
  })
})

describe('atRest', () => {
  it('offers to set an app up only once it’s known to be off', () => {
    expect(atRest(undefined)).toBe('checking')
    expect(atRest({ state: 'off' })).toBe('intro')
    expect(['connected', 'starting', 'problem'].map((state) => atRest({ state }))).toEqual(Array(3).fill('connected'))
  })
})

describe('underway', () => {
  it('opens Messaging where a setup was left, else on its list', () => {
    expect(underway(all({}))).toBeUndefined()
    expect(underway(all({ matrix: { underway: true } }))).toBe('matrix')
  })
})
