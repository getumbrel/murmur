import { afterEach, describe, expect, it } from 'vitest'
import { byDay, dayOf, rowTime } from './days'

// Days are the device's own: each test says which zone it's in.
const zone = process.env.TZ
const inZone = (tz: string) => void (process.env.TZ = tz)
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

const at = (y: number, m: number, d: number, h = 0, min = 0, s = 0, ms = 0) =>
  new Date(y, m - 1, d, h, min, s, ms).getTime()

describe('the shelf a chat is on', () => {
  it('goes by the calendar, not by hours', () => {
    inZone('UTC')
    const now = at(2026, 12, 11, 0, 5)
    // Six minutes ago was yesterday.
    expect(dayOf(at(2026, 12, 10, 23, 59), now)).toBe('yesterday')
    expect(dayOf(at(2026, 12, 11, 0, 1), now)).toBe('today')
    // Nearly two days ago by the clock is still yesterday at the end of today.
    expect(dayOf(at(2026, 12, 10, 0, 0), at(2026, 12, 11, 23, 59))).toBe('yesterday')
  })

  it('puts a chat at midnight exactly on the day that’s starting', () => {
    inZone('UTC')
    const now = at(2026, 12, 11, 15)
    expect(dayOf(at(2026, 12, 11, 0, 0, 0, 0), now)).toBe('today')
    expect(dayOf(at(2026, 12, 11, 0, 0, 0, 0) - 1, now)).toBe('yesterday')
    expect(dayOf(at(2026, 12, 10, 0, 0, 0, 0), now)).toBe('yesterday')
    expect(dayOf(at(2026, 12, 10, 0, 0, 0, 0) - 1, now)).toBe('week')
    // And midnight itself is today's first moment.
    expect(dayOf(at(2026, 12, 11), at(2026, 12, 11))).toBe('today')
    expect(dayOf(at(2026, 12, 11) - 1, at(2026, 12, 11))).toBe('yesterday')
  })

  it('counts the previous seven days as the five before yesterday', () => {
    inZone('UTC')
    const now = at(2026, 12, 11, 9)
    expect(dayOf(at(2026, 12, 9, 23, 59), now)).toBe('week')
    expect(dayOf(at(2026, 12, 5, 0, 0), now)).toBe('week')
    expect(dayOf(at(2026, 12, 5, 0, 0) - 1, now)).toBe('earlier')
    expect(dayOf(at(2025, 12, 11), now)).toBe('earlier')
  })

  it('keeps a clock that runs a little ahead on today', () => {
    inZone('UTC')
    expect(dayOf(at(2026, 12, 12, 0, 30), at(2026, 12, 11, 23, 50))).toBe('today')
  })

  it('holds on the day the clocks go forward (a 23-hour day)', () => {
    inZone('America/New_York')
    // 8 March 2026: 02:00 becomes 03:00.
    const now = at(2026, 3, 9, 0, 30)
    expect(dayOf(at(2026, 3, 8, 23, 59), now)).toBe('yesterday')
    expect(dayOf(at(2026, 3, 8, 0, 0), now)).toBe('yesterday')
    expect(dayOf(at(2026, 3, 7, 23, 59), now)).toBe('week')
    expect(dayOf(at(2026, 3, 8, 1, 59), at(2026, 3, 8, 23, 30))).toBe('today')
    // Six days back is still on the week's shelf, across the change.
    expect(dayOf(at(2026, 3, 3, 0, 0), now)).toBe('week')
    expect(dayOf(at(2026, 3, 2, 23, 59), now)).toBe('earlier')
  })

  it('holds on the day the clocks go back (a 25-hour day)', () => {
    inZone('America/New_York')
    // 1 November 2026: 02:00 becomes 01:00.
    const now = at(2026, 11, 2, 0, 30)
    expect(dayOf(at(2026, 11, 1, 23, 59), now)).toBe('yesterday')
    expect(dayOf(at(2026, 11, 1, 0, 0), now)).toBe('yesterday')
    expect(dayOf(at(2026, 11, 1, 0, 0) - 1, now)).toBe('week')
    expect(dayOf(at(2026, 11, 1, 0, 30), at(2026, 11, 1, 23, 59))).toBe('today')
    expect(dayOf(at(2026, 10, 27, 0, 0), now)).toBe('week')
    expect(dayOf(at(2026, 10, 26, 23, 59), now)).toBe('earlier')
  })

  it('holds where midnight itself is skipped', () => {
    // Beirut's clocks go from 00:00 straight to 01:00 (29 March 2026): the day starts at 01:00.
    inZone('Asia/Beirut')
    const now = at(2026, 3, 29, 12)
    expect(dayOf(at(2026, 3, 29, 1, 0), now)).toBe('today')
    expect(dayOf(at(2026, 3, 28, 23, 59), now)).toBe('yesterday')
    expect(dayOf(at(2026, 3, 27, 23, 59), now)).toBe('week')
  })
})

describe('chats on their shelves', () => {
  it('keeps the order given, and only the shelves that hold something', () => {
    inZone('UTC')
    const now = at(2026, 12, 11, 15)
    const chats = [
      { id: 'a', at: at(2026, 12, 11, 14) },
      { id: 'b', at: at(2026, 12, 11, 0) },
      { id: 'c', at: at(2026, 12, 8, 9) },
      { id: 'd', at: at(2026, 12, 7, 9) },
      { id: 'e', at: at(2026, 10, 1, 9) },
    ]
    expect(byDay(chats, now).map((g) => [g.day, g.items.map((c) => c.id).join('')])).toEqual([
      ['today', 'ab'],
      ['week', 'cd'],
      ['earlier', 'e'],
    ])
    expect(byDay([], now)).toEqual([])
  })
})

describe('when a row last moved', () => {
  const now = () => at(2026, 12, 11, 15)

  it('is how long ago today, as every list writes it', () => {
    inZone('UTC')
    expect(rowTime(now() - 20_000, { now: now() })).toBe('now')
    expect(rowTime(at(2026, 12, 11, 14, 22), { shelved: true, now: now() })).toBe('38m')
    expect(rowTime(at(2026, 12, 11, 8, 20), { shelved: true, now: now() })).toBe('6h')
  })

  it('is the time of day under Yesterday, where the shelf has said the day', () => {
    inZone('UTC')
    expect(rowTime(at(2026, 12, 10, 18, 12), { shelved: true, now: now() })).toMatch(/6:12|18:12/)
  })

  it('is the word for yesterday where no shelf says so', () => {
    inZone('UTC')
    expect(rowTime(at(2026, 12, 10, 18, 12), { now: now() })).toBe('Yesterday')
  })

  it('is the weekday this week, then the date, with the year once it isn’t this one', () => {
    inZone('UTC')
    expect(rowTime(at(2026, 12, 7, 9), { now: now() })).toMatch(/^\p{L}+\.?$/u)
    expect(rowTime(at(2026, 12, 2, 9), { now: now() })).toMatch(/2/)
    expect(rowTime(at(2026, 12, 2, 9), { now: now() })).not.toMatch(/2026/)
    expect(rowTime(at(2025, 12, 2, 9), { now: now() })).toMatch(/2025/)
  })

  it('is nothing for a chat that doesn’t say', () => {
    expect(rowTime(0)).toBe('')
  })
})
