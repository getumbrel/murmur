import { describe, expect, it } from 'vitest'
import { toThing, type Thing } from '@/state/made'
import { byMonth, sketchOf, tally } from './shape'

const thing = (path: string, at: number): Thing =>
  toThing({ path, chat: 'c', at, asked: 'Make it', title: 'A chat' }, 'default')

describe('the wall', () => {
  it('is in months, newest first, naming the year once it isn’t this one', () => {
    const now = new Date(2026, 11, 2)
    const months = byMonth(
      [
        thing('/a.png', new Date(2026, 11, 1).getTime()),
        thing('/b.png', new Date(2026, 10, 30).getTime()),
        thing('/c.png', new Date(2026, 10, 2).getTime()),
        thing('/d.png', new Date(2025, 11, 25).getTime()),
      ],
      now,
    )
    expect(months.map((m) => [m.name, m.things.length])).toEqual([
      [new Date(2026, 11, 1).toLocaleDateString(undefined, { month: 'long' }), 1],
      [new Date(2026, 10, 1).toLocaleDateString(undefined, { month: 'long' }), 2],
      [new Date(2025, 11, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }), 1],
    ])
  })

  it('says what’s on it in words', () => {
    expect(tally([thing('/a.png', 1), thing('/b.png', 1), thing('/c.html', 1), thing('/d.csv', 1)])).toBe(
      '2 pictures, 1 page and 1 file',
    )
    expect(tally([thing('/a.mp3', 1)])).toBe('1 recording')
  })
})

describe('a sheet of paper’s first lines', () => {
  it('shows a table as its rows', () => {
    expect(sketchOf('Item,Cost\nFlights,420\n"Hotel, 3 nights",310\n', 'csv')).toEqual({
      table: [
        ['Item', 'Cost'],
        ['Flights', '420'],
        ['Hotel, 3 nights', '310'],
      ],
    })
  })

  it('shows a document’s words with its headings, without the marks', () => {
    expect(sketchOf('\n# Lisbon\n\n- **Day 1**: [Alfama](https://x)\n> Pack light', 'md')).toEqual({
      lines: [
        { text: 'Lisbon', strong: true },
        { text: '', strong: false },
        { text: '• Day 1: Alfama', strong: false },
        { text: 'Pack light', strong: false },
      ],
      mono: false,
    })
  })

  it('shows code as code, and nothing for an empty file', () => {
    expect(sketchOf('{"a": 1}', 'json')).toEqual({ lines: [{ text: '{"a": 1}' }], mono: true })
    expect(sketchOf('\n\n', 'txt')).toBeUndefined()
  })
})
