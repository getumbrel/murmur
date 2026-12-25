import { describe, expect, it } from 'vitest'
import { addedAt, AGAIN, askable, keepAsked, onComputer, readAsked, SETTLED, settledIn } from './rate'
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

describe('when a rating, or a star, is asked for', () => {
  it('waits until the phone has had Murmur a week, and never asks when that can’t be said', () => {
    expect(settledIn(now - SETTLED + 1, now)).toBe(false)
    expect(settledIn(now - SETTLED, now)).toBe(true)
    expect(settledIn(undefined, now)).toBe(false)
  })

  it('asks again only months after a "not now" or feedback, and never once the person chose to rate', () => {
    expect(askable(null, now)).toBe(true)
    for (const answer of ['later', 'feedback'] as const) {
      expect(askable({ at: now - AGAIN + 1, answer }, now)).toBe(false)
      expect(askable({ at: now - AGAIN, answer }, now)).toBe(true)
    }
    expect(askable({ at: now - 5 * 365 * DAY, answer: 'rate' }, now)).toBe(false)
  })

  it('counts as a computer the desktop app, or a browser with a mouse', () => {
    const on = (query: string | null) => (q: string) => q === query
    expect(onComputer(true, on(null))).toBe(true)
    expect(onComputer(false, on('(hover: hover) and (pointer: fine)'))).toBe(true)
    expect(onComputer(false, on(null))).toBe(false)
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
    for (const answer of ['rate', 'later', 'feedback'] as const) {
      keepAsked({ at: now, answer }, store)
      expect(readAsked(store)).toEqual({ at: now, answer })
    }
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
