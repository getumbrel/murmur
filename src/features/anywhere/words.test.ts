import { describe, expect, it } from 'vitest'
import type { Anywhere, Phone } from '@/state/anywhere'
import { addedWords, anywhereDetail, arrived, codeWords, phoneWords, WHAT_IT_IS, whatItIs } from './words'

const NBSP = ' '
const phone = (id: string, over: Partial<Phone> = {}): Phone => ({ id, name: 'Craig’s iPhone', added: 1000, seen: null, here: false, ...over })
const on = (phones: Phone[] = []): Anywhere => ({ available: true, on: true, id: 'f'.repeat(64), relay: null, port: 3000, phones })

describe('beside Devices in Settings', () => {
  it('says nothing until there’s a device, or where it can’t be had', () => {
    expect(anywhereDetail(undefined)).toBeUndefined()
    expect(anywhereDetail({ available: false })).toBeUndefined()
    expect(anywhereDetail({ available: true, on: false, relay: null, port: 3000, phones: [phone('a')] })).toBeUndefined()
    expect(anywhereDetail(on())).toBeUndefined()
  })

  it('says how many', () => {
    expect(anywhereDetail(on([phone('a')]))).toBe(`1${NBSP}device`)
    expect(anywhereDetail(on([phone('a'), phone('b'), phone('c')]))).toBe(`3${NBSP}devices`)
  })
})

describe('when a phone was added', () => {
  const now = new Date(2026, 11, 8, 15, 0).getTime()
  const at = (month: number, date: number, hour = 12, year = 2026) => new Date(year, month, date, hour).getTime()

  it('is today or yesterday by the calendar, not by the hour', () => {
    expect(addedWords(now, now)).toBe('Added today')
    expect(addedWords(at(11, 8, 0), now)).toBe('Added today')
    expect(addedWords(at(11, 7, 23), now)).toBe('Added yesterday')
    // A clock that's a little ahead of this one is still today.
    expect(addedWords(now + 60_000, now)).toBe('Added today')
  })

  it('is the date after that, with the year once it’s another one', () => {
    const date = (ms: number, year?: 'numeric') => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year })
    expect(addedWords(at(11, 6), now)).toBe(`Added ${date(at(11, 6))}`)
    expect(addedWords(at(9, 12), now)).toBe(`Added ${date(at(9, 12))}`)
    expect(addedWords(at(9, 12, 12, 2025), now)).toBe(`Added ${date(at(9, 12, 12, 2025), 'numeric')}`)
    expect(addedWords(at(9, 12, 12, 2025), now)).toContain('2025')
  })
})

describe('the line under a phone', () => {
  const now = 5000
  it('says when it was added, and that it’s here when it is', () => {
    expect(phoneWords(phone('a'), { now })).toEqual({ rest: 'Added today' })
    expect(phoneWords(phone('a', { here: true }), { now })).toEqual({ lead: 'Here now', rest: 'Added today', here: true })
  })

  it('names the device this is running on, in the app’s word for it', () => {
    expect(phoneWords(phone('a', { here: true }), { now, mine: 'this iPhone' })).toEqual({ lead: 'This iPhone', rest: 'Added today' })
    expect(phoneWords(phone('a'), { now, mine: 'this iPad' })).toEqual({ lead: 'This iPad', rest: 'Added today' })
    expect(phoneWords(phone('a', { here: true }), { now, mine: 'this phone' })).toEqual({ lead: 'This phone', rest: 'Added today' })
    expect(phoneWords(phone('a'), { now, mine: 'this tablet' })).toEqual({ lead: 'This tablet', rest: 'Added today' })
  })
})

describe('how long a code works', () => {
  it('counts down a minute at a time, and stops at nothing', () => {
    const now = 1_000_000
    expect(codeWords(now + 10 * 60_000, now)).toBe('Works for 10 minutes')
    expect(codeWords(now + 9 * 60_000 + 1, now)).toBe('Works for 10 minutes')
    expect(codeWords(now + 2 * 60_000, now)).toBe('Works for 2 minutes')
    expect(codeWords(now + 60_000, now)).toBe('Works for 1 more minute')
    expect(codeWords(now + 1, now)).toBe('Works for 1 more minute')
    expect(codeWords(now, now)).toBeNull()
    expect(codeWords(now - 5000, now)).toBeNull()
  })
})

describe('the phone a code brought', () => {
  it('is one that wasn’t there when the code was made', () => {
    const before = [phone('a')]
    expect(arrived(before, [phone('a')])).toBeUndefined()
    expect(arrived(before, [phone('a'), phone('b', { name: 'New' })])?.name).toBe('New')
    expect(arrived([], [phone('a')])?.id).toBe('a')
  })

  it('or one that was, added again since', () => {
    expect(arrived([phone('a')], [phone('a', { added: 2000, name: 'Back' })])?.name).toBe('Back')
    // Coming and going isn't arriving.
    expect(arrived([phone('a')], [phone('a', { here: true, seen: 3000 })])).toBeUndefined()
  })
})

describe('what it is', () => {
  it('names both apps, and what they’re for', () => {
    expect(WHAT_IT_IS).toBe('Murmur’s app for iPhone and Android connects to this Murmur and works from anywhere, on any network. Nothing in between can read what’s said.')
    expect(whatItIs(undefined)).toBe(WHAT_IT_IS)
  })

  it('says when, in the desktop app: only while the computer is awake and Murmur is open', () => {
    expect(whatItIs('darwin')).toBe(
      'Murmur’s app for iPhone and Android connects to this Murmur and works from anywhere, on any network, while this Mac is awake and Murmur is open. Nothing in between can read what’s said.',
    )
    for (const platform of ['win32', 'linux'] as const) {
      expect(whatItIs(platform)).toBe(
        'Murmur’s app for iPhone and Android connects to this Murmur and works from anywhere, on any network, while this computer is awake and Murmur is open. Nothing in between can read what’s said.',
      )
    }
  })

  it('names only the phones the app is out for, and none before it is (someone on a test build)', () => {
    expect(whatItIs(undefined, ['ios'])).toBe('Murmur’s app for iPhone connects to this Murmur and works from anywhere, on any network. Nothing in between can read what’s said.')
    expect(whatItIs(undefined, ['android'])).toBe('Murmur’s app for Android connects to this Murmur and works from anywhere, on any network. Nothing in between can read what’s said.')
    expect(whatItIs(undefined, ['ios', 'android'])).toBe(WHAT_IT_IS)
    expect(whatItIs(undefined, [])).toBe('Murmur’s app connects to this Murmur and works from anywhere, on any network. Nothing in between can read what’s said.')
    expect(whatItIs('darwin', ['android'])).toBe(
      'Murmur’s app for Android connects to this Murmur and works from anywhere, on any network, while this Mac is awake and Murmur is open. Nothing in between can read what’s said.',
    )
  })
})

describe('what it never says', () => {
  it('keeps to Murmur’s words', () => {
    for (const words of [WHAT_IT_IS, whatItIs('darwin'), whatItIs('win32'), codeWords(Date.now() + 60_000)!]) {
      expect(words).not.toMatch(/iroh|relay|tunnel|endpoint|node|\bkey\b|peer|p2p|nat\b|\bport\b|session|token|server|\bhost\b|\bqr\b|pairing/i)
    }
  })
})
