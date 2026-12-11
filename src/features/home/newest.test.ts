import { describe, expect, it } from 'vitest'
import { newestChat } from './newest'

const read = 1_800_000_000_000
const known = { id: 'pantry', title: 'Dinner from the pantry', at: read - 3_600_000 }
const agent = { id: 'basil', lastChat: known }

const you = (text: string, at: number, pending = false) => ({ kind: 'user' as const, id: `u${at}`, text, at, pending })
const reply = (text: string, at: number, streaming = false) => ({ kind: 'assistant' as const, id: `a${at}`, text, at, streaming })
const chat = (id: string, items: ReturnType<typeof you | typeof reply>[], title?: string, profile = 'basil') => ({ id, profile, items, title })

describe('an agent’s newest chat, for its row', () => {
  it('is the roster’s, when this device has seen nothing since', () => {
    expect(newestChat(agent, {}, read)).toBe(known)
    // A chat opened here and read from Hermes: its words are older than the roster's reading.
    const old = chat('lunch', [you('Lunch ideas?', read - 7_200_000), reply('Soup.', read - 7_100_000)], 'Lunch ideas')
    expect(newestChat(agent, { lunch: old }, read)).toBe(known)
  })

  it('is the chat a reply has just landed in here, before the roster catches up', () => {
    const fresh = chat('new', [you('What can I make with leeks?', read + 2_000), reply('A leek and potato soup.', read + 9_000)])
    expect(newestChat(agent, { new: fresh }, read)).toEqual({ id: 'new', title: 'What can I make with leeks?', at: read + 9_000 })
    // Hermes has named it by now.
    expect(newestChat(agent, { new: { ...fresh, title: 'Cooking with leeks' } }, read)?.title).toBe('Cooking with leeks')
  })

  it('gives way to the roster once that has been read again', () => {
    const fresh = chat('new', [you('What can I make with leeks?', read + 2_000), reply('A leek and potato soup.', read + 9_000)])
    const caughtUp = { id: 'basil', lastChat: { id: 'new', title: 'Cooking with leeks', at: read + 9_500 } }
    expect(newestChat(caughtUp, { new: fresh }, read + 10_000)).toBe(caughtUp.lastChat)
  })

  it('keeps the roster’s name for the same chat, moved on', () => {
    const same = chat('pantry', [you('And for dessert?', read + 1_000), reply('Baked apples.', read + 5_000)], 'Bot Chat')
    expect(newestChat({ id: 'basil', lastChat: { ...known, main: true } }, { pantry: same }, read)).toEqual({ ...known, main: true, at: read + 5_000 })
  })

  it('doesn’t count a reply still being written, a message not sent yet, or another agent’s chat', () => {
    const writing = chat('new', [you('Leeks?', read + 2_000, true), reply('A leek', read + 3_000, true)])
    const theirs = chat('other', [you('Hi', read + 2_000), reply('Hello.', read + 3_000)], undefined, 'wren')
    expect(newestChat(agent, { new: writing, other: theirs }, read)).toBe(known)
  })

  it('isn’t fooled by a Hermes whose clock runs ahead of this device’s', () => {
    // Opened here, read from Hermes: stamped "later" than the roster's reading, yet older than the roster's newest.
    const ahead = { id: 'basil', lastChat: { ...known, at: read + 290_000 } }
    const old = chat('lunch', [you('Lunch ideas?', read + 100_000), reply('Soup.', read + 110_000)], 'Lunch ideas')
    expect(newestChat(ahead, { lunch: old }, read)).toBe(ahead.lastChat)
  })

  it('is the device’s for an agent the roster has no chat for yet', () => {
    const first = chat('hello', [you('Hello!', read + 1_000), reply('Hi there.', read + 2_000)])
    expect(newestChat({ id: 'basil', lastChat: undefined }, { hello: first }, read)).toEqual({ id: 'hello', title: 'Hello!', at: read + 2_000 })
  })
})
