import { describe, expect, it } from 'vitest'
import { addedAt, AGAIN, keepAsked, onComputer, rateDue, readAsked, SETTLED, starDue, type Asked } from './rate'
import type { Anywhere } from '@/state/anywhere'

const DAY = 24 * 60 * 60 * 1000
const now = Date.UTC(2027, 0, 15)
const ME = 'a'.repeat(64)
const phone = (id: string, added: number) => ({ id, name: 'iPhone', added, seen: null, here: true })
const anywhere = (...phones: ReturnType<typeof phone>[]): Anywhere => ({
  available: true,
  on: true,
  relay: null,
  port: 1,
  phones,
})
const due = (over: Partial<Parameters<typeof rateDue>[0]> = {}) =>
  rateDue({ can: true, added: now - 30 * DAY, asked: null, now, ...over })

describe('when a rating is asked for', () => {
  it('asks a phone that has had this Murmur a while', () => {
    expect(due()).toBe(true)
  })

  it('never asks where the app can’t put the question', () => {
    expect(due({ can: false })).toBe(false)
  })

  it('waits until the phone has had Murmur a week', () => {
    expect(due({ added: now - SETTLED + 1 })).toBe(false)
    expect(due({ added: now - SETTLED })).toBe(true)
  })

  it('doesn’t ask when it can’t say how long the phone has had it', () => {
    expect(due({ added: undefined })).toBe(false)
  })

  it('never asks again once the person chose to rate', () => {
    expect(due({ asked: { at: now - 5 * 365 * DAY, answer: 'rate' } })).toBe(false)
  })

  it('asks again only months after a "not now" or feedback', () => {
    for (const answer of ['later', 'feedback'] as const) {
      expect(due({ asked: { at: now - AGAIN + 1, answer } })).toBe(false)
      expect(due({ asked: { at: now - AGAIN, answer } })).toBe(true)
    }
  })
})

describe('when this phone was added', () => {
  it('is what Settings › Devices says of it', () => {
    expect(addedAt(anywhere(phone('b'.repeat(64), 1), phone(ME, 2)), ME)).toBe(2)
  })

  it('can’t be said for a phone that isn’t listed, or a Murmur without devices', () => {
    expect(addedAt(anywhere(phone('b'.repeat(64), 1)), ME)).toBeUndefined()
    expect(addedAt({ available: false }, ME)).toBeUndefined()
    expect(addedAt(undefined, ME)).toBeUndefined()
    expect(addedAt(anywhere(phone(ME, 2)), undefined)).toBeUndefined()
  })
})

describe('what the device keeps', () => {
  const storage = () => {
    const kept = new Map<string, string>()
    return {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    }
  }

  it('reads back what was answered', () => {
    const store = storage()
    const asked: Asked = { at: now, answer: 'later' }
    keepAsked(asked, store)
    expect(readAsked(store)).toEqual(asked)
  })

  it('takes anything else for never asked', () => {
    const store = storage()
    expect(readAsked(store)).toBeNull()
    for (const junk of ['{', '"rate"', '{"at":"soon","answer":"rate"}', '{"at":1,"answer":"maybe"}']) {
      store.setItem('murmur:rate', junk)
      expect(readAsked(store)).toBeNull()
    }
  })

  it('survives storage that can’t be used', () => {
    const broken = {
      getItem: () => {
        throw new Error('no storage')
      },
      setItem: () => {
        throw new Error('no storage')
      },
    }
    expect(readAsked(broken)).toBeNull()
    expect(() => keepAsked({ at: now, answer: 'rate' }, broken)).not.toThrow()
  })
})

describe('when a star on GitHub is asked for', () => {
  const on = (query: string | null) => (q: string) => q === query
  it('is a computer in the desktop app, or in a browser with a mouse', () => {
    expect(onComputer(true, on(null))).toBe(true)
    expect(onComputer(false, on('(hover: hover) and (pointer: fine)'))).toBe(true)
    expect(onComputer(false, on(null))).toBe(false)
  })
  it('asks on a computer, never twice of someone who went to star it, and not for months after not now', () => {
    expect(starDue({ can: true, asked: null, now })).toBe(true)
    expect(starDue({ can: false, asked: null, now })).toBe(false)
    expect(starDue({ can: true, asked: { at: now - 400 * DAY, answer: 'rate' }, now })).toBe(false)
    expect(starDue({ can: true, asked: { at: now - AGAIN + 1, answer: 'later' }, now })).toBe(false)
    expect(starDue({ can: true, asked: { at: now - AGAIN, answer: 'feedback' }, now })).toBe(true)
  })
})
