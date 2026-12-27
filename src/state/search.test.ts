import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/hermes/rest'
import { parseSnippet, quoteOf, searchActions, searchAgent, useSearchStore } from './search'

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

describe('a hit in what the agent ran or typed', () => {
  afterEach(() => vi.restoreAllMocks())

  /** What a search for `q` shows, when Hermes's best hit is `snippet` and this is what was said in the chat. */
  const find = async (q: string, snippet: string, said: string[]) => {
    const get = vi.spyOn(api, 'get').mockImplementation(async (path) =>
      path.startsWith('/api/sessions/search')
        ? { results: [{ session_id: 'c1', title: 'Coffee', role: 'assistant', snippet, last_active: 1000 }] }
        : { messages: said.map((content) => ({ role: 'assistant', content })) })
    const [found] = await searchAgent(new QueryClient(), { id: 'atlas', name: 'Atlas', role: '', isDefault: true, hue: 250 }, q)
    const chatRead = get.mock.calls.some(([path]) => path.includes('/messages?'))
    return { shows: found?.snippet.map(({ text }) => text).join(''), chatRead }
  }

  it('gives way to what was said in the chat', async () => {
    // Cut out of the middle of a command, or of a page's code.
    for (const snippet of [
      '...login --user maya --password \\"marigold >>>kettle<<< 42\\" && curl -s https://hearth.example...',
      "...querySelector('#pin').value = 'marigold >>>kettle<<< 42'; document.forms[0].submit()...",
      '...export PIN="marigold >>>kettle<<< 42"\\nsh order.sh...',
    ])
      expect(await find('kettle', snippet, ['The kettle ships on Friday.'])).toEqual({ shows: 'The kettle ships on Friday.', chatRead: true })
  })

  it('isn’t one when nobody said it', async () => {
    expect((await find('kettle', '...PIN="marigold >>>kettle<<< 42"; sh order.sh...', ['Your order is in.'])).shows).toBeUndefined()
  })

  it('nor is the agent’s marker for having nothing to say, by itself or after its words', async () => {
    expect(await find('reply', 'NO_>>>REPLY<<<', ['I’ll reply to Sam tonight.', 'NO_REPLY'])).toEqual({ shows: 'I’ll reply to Sam tonight.', chatRead: true })
    expect((await find('silent', '[>>>SILENT<<<]', ['[SILENT]'])).shows).toBeUndefined()
    const answer = (words: string) => `The 9:42 from ${words} 4.\n\nNO_REPLY`
    expect((await find('platform', answer('>>>platform<<<'), [answer('platform')])).shows).toBe('The 9:42 from platform 4.')
  })

  it('is never mistaken for words, which stand as Hermes found them', async () => {
    expect(await find('kettle', '...the gooseneck >>>kettle<<<: $79 (was $95), ships Friday...', [])).toEqual({
      shows: '…the gooseneck kettle: $79 (was $95), ships Friday…',
      chatRead: false,
    })
    // (An answer can read like a marker.)
    expect(await find('reply', 'No >>>reply<<<.', [])).toEqual({ shows: 'No reply.', chatRead: false })
  })
})
