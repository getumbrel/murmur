import { describe, expect, it } from 'vitest'
import type { Agent } from '@/state/agents'
import { byName, searchAwayWords } from './by-name'

const agent = (id: string) => ({ id, name: id, hue: 200 }) as Agent

describe('chats found by name on this device', () => {
  const sage = agent('sage')
  const lists = [
    {
      agent: sage,
      chats: [
        { id: 'a', title: 'Kyoto in spring', preview: 'Plan five days in Kyoto', at: 100 },
        { id: 'b', title: 'Sourdough starter', preview: 'Why is my starter flat?', at: 300 },
        { id: 'c', title: 'A week in kyoto', at: 200 },
      ],
    },
  ]

  it('finds a chat by what it’s called, whatever the case, newest first', () => {
    expect(byName(lists, 'KYOTO').map((r) => r.chatId)).toEqual(['c', 'a'])
  })

  it('says it matched by name, and shows the opening words under it', () => {
    const [, first] = byName(lists, 'kyoto')
    expect(first).toMatchObject({ from: 'title', title: 'Kyoto in spring', snippet: [{ text: 'Plan five days in Kyoto' }], agent: sage })
  })

  it('doesn’t look in the opening words: those are for the real search', () => {
    expect(byName(lists, 'flat')).toEqual([])
  })

  it('finds nothing for nothing', () => {
    expect(byName(lists, '  ')).toEqual([])
  })

  it('lists a chat once when two lists hold it, with the later time and the words either has', () => {
    const twice = [
      {
        agent: sage,
        chats: [
          { id: 'a', title: 'Kyoto in spring', at: 500 },
          { id: 'a', title: 'Kyoto in spring', preview: 'Plan five days in Kyoto', at: 100 },
        ],
      },
    ]
    const found = byName(twice, 'kyoto')
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ at: 500, snippet: [{ text: 'Plan five days in Kyoto' }] })
  })

  it('keeps two agents’ chats apart, even with the same id', () => {
    const two = [
      { agent: sage, chats: [{ id: 'a', title: 'Kyoto', at: 1 }] },
      { agent: agent('ember'), chats: [{ id: 'a', title: 'Kyoto', at: 2 }] },
    ]
    expect(byName(two, 'kyoto').map((r) => r.agent.id)).toEqual(['ember', 'sage'])
  })
})

describe('what a search says when it can’t be asked', () => {
  it('says what was looked through, and when the rest can be', () => {
    expect(searchAwayWords('offline', 'kyoto', 2)).toBe(
      'These chats match by name. What’s said in your chats can be searched when you’re back online.',
    )
    expect(searchAwayWords('hermes', 'kyoto', 1)).toBe(
      'This chat matches by name. What’s said in your chats can be searched once Hermes is back.',
    )
    expect(searchAwayWords('murmur', 'kyoto', 0)).toBe(
      'No chat’s name matches “kyoto”. What’s said in your chats can be searched once Murmur is connected again.',
    )
    expect(searchAwayWords('signed-out', 'kyoto', 0)).toBe(
      'No chat’s name matches “kyoto”. What’s said in your chats can be searched once you’ve signed in again.',
    )
  })

  it('says what to check when the search failed and nothing is known to be away', () => {
    expect(searchAwayWords(undefined, 'kyoto', 0)).toBe(
      'No chat’s name matches “kyoto”. To search what’s said in your chats, check that Hermes is running, then try again.',
    )
  })
})
