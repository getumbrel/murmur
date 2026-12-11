import { describe, expect, it } from 'vitest'
import { clockTime, shortTime, sinceWords } from './time'

describe('when something was last seen, as you’d say it', () => {
  const now = new Date(2026, 10, 11, 18, 0).getTime()
  const ago = (minutes: number) => now - minutes * 60_000

  it('counts minutes, then hours, within the day', () => {
    expect(sinceWords(ago(0), now)).toBe('a moment ago')
    expect(sinceWords(ago(1), now)).toBe('a moment ago')
    expect(sinceWords(ago(20), now)).toBe('20 minutes ago')
    expect(sinceWords(ago(75), now)).toBe('an hour ago')
    expect(sinceWords(ago(5 * 60), now)).toBe('5 hours ago')
  })

  it('names the day once it was another day', () => {
    expect(sinceWords(new Date(2026, 10, 10, 23, 30).getTime(), now)).toBe('yesterday')
    expect(sinceWords(new Date(2026, 10, 8, 9, 0).getTime(), now)).toMatch(/^on \p{L}+$/u)
    expect(sinceWords(new Date(2026, 9, 12, 9, 0).getTime(), now)).toMatch(/^on .*12/)
    expect(sinceWords(new Date(2025, 9, 12, 9, 0).getTime(), now)).toMatch(/2025/)
  })
})

describe('a row’s time, in as few letters as say it', () => {
  const now = new Date(2026, 10, 11, 18, 0).getTime()
  const ago = (minutes: number) => now - minutes * 60_000

  it('counts minutes, then hours, within the day', () => {
    expect(shortTime(ago(0), now)).toBe('now')
    expect(shortTime(ago(38), now)).toBe('38m')
    expect(shortTime(ago(5 * 60 + 10), now)).toBe('5h')
    expect(shortTime(0, now)).toBe('')
  })

  it('names the day, then the date, as the device writes them', () => {
    expect(shortTime(new Date(2026, 10, 10, 23, 30).getTime(), now)).toBe('Yesterday')
    const sunday = new Date(2026, 10, 8, 9, 0)
    expect(shortTime(sunday.getTime(), now)).toBe(sunday.toLocaleDateString(undefined, { weekday: 'short' }))
    const october = new Date(2026, 9, 12, 9, 0)
    expect(shortTime(october.getTime(), now)).toBe(october.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))
    const lastYear = new Date(2025, 9, 12, 9, 0)
    expect(shortTime(lastYear.getTime(), now)).toBe(
      lastYear.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }),
    )
  })

  it('says the same the second time (the formats are kept, not made again)', () => {
    const october = new Date(2026, 9, 12, 9, 0).getTime()
    expect(shortTime(october, now)).toBe(shortTime(october, now))
    const at = new Date(2026, 10, 10, 14, 5).getTime()
    expect(clockTime(at)).toBe(new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))
  })
})
