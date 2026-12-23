import { describe, expect, it } from 'vitest'
import { parseSnippet, quoteOf, searchActions, useSearchStore } from './search'

it('keeps a search begun in the sidebar open when Home takes over', () => {
  searchActions.set('river')
  expect(useSearchStore.getState()).toEqual({ active: true, text: 'river' })
  searchActions.close()
  expect(useSearchStore.getState()).toEqual({ active: false, text: '' })
})

// A search's snippet as a row shows it: a piece cut out of a message around
// the words that matched, which Hermes marks ">>>like this<<<".

const text = (raw: string) =>
  parseSnippet(raw)
    .map((part) => (part.match ? `[${part.text}]` : part.text))
    .join('')

describe('a search’s snippet', () => {
  it('marks what matched, and reads Markdown as its words', () => {
    expect(parseSnippet('...the **Sony** >>>headphones<<< dropped to $298...')).toEqual([
      { text: '…the Sony ' },
      { text: 'headphones', match: true },
      { text: ' dropped to $298…' },
    ])
    expect(text('See MEDIA:/opt/data/fruits.csv for the >>>prices<<<')).toBe('See fruits.csv for the [prices]')
  })

  it('reads a piece of a table cell by cell, though the table’s rule was cut off with the rest', () => {
    expect(text('...| 9:30 | Farmers market, before the >>>crowds<<< |\n| 12:30 | Lunch at home, then a slow afternoon |\n| 6:15 | Leave for dinner...')).toBe(
      '…9:30 · Farmers market, before the [crowds] · 12:30 · Lunch at home, then a slow afternoon · 6:15 · Leave for dinner…',
    )
    expect(text('| Time | Plan |\n|---|---|\n| 9:30 | The >>>market<<< |')).toBe('Time · Plan · 9:30 · The [market]')
    // (So does any other bar in it: a piece of a message can't say which it is.)
    expect(text('...then ls | grep >>>foo<<< to check...')).toBe('…then ls · grep [foo] to check…')
  })

  it('leaves the dashes and underscores that belong to words', () => {
    expect(text('From 2019---2021 the >>>__init__<<< file grew')).toBe('From 2019---2021 the [__init__] file grew')
  })
})

it('quotes the last thing said with what was typed', () => {
  const lines = [
    { role: 'user' as const, text: 'We’re keeping the gas hob' },
    { role: 'assistant' as const, text: 'Good: the hob can stay on gas.' },
    { role: 'user' as const, text: 'And the sink?' },
  ]
  expect(quoteOf(lines, 'gas hob')).toEqual({ role: 'assistant', snippet: 'Good: the hob can stay on >>>gas<<<.' })
  expect(quoteOf(lines.slice(0, 1), 'gas hob')).toEqual({ role: 'user', snippet: 'We’re keeping the >>>gas hob<<<' })
  expect(quoteOf(lines, 'oven')).toBeUndefined()
})
