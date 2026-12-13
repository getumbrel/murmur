import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import type { ChatItem } from '@/features/chat/types'
import { saidIn, type SaidRow } from '@shared/said.ts'
import { setHermesIds } from '@/hermes/instance'
import { applyServers, type KnownHermes } from './connection'
import { useChats, type Chat } from '@/state/chats'
import {
  BEHIND,
  chatsChanged,
  fetchSaid,
  followRow,
  forgetRead,
  forgetSaid,
  forgetStanding,
  forgetUnknown,
  GRACE_MS,
  graceEnds,
  lineFor,
  mergeSaid,
  noteRead,
  saidAt,
  saidHere,
  saidKey,
  saidForRow,
  saidOnDevice,
  serverSaid,
  wantsAsking,
  watchSaid,
  type Known,
  type Said,
} from './said'

// A chat's line as this device knows it, beside what Murmur's server says:
// the two are read by the same rules, and this device's stands for as long
// as it's ahead of the server, which their times never decide.

const you = (text: string, at: number, more: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem => ({ kind: 'user', id: `u${at}`, text, at, ...more })
const agent = (text: string, at: number, streaming = false): ChatItem => ({ kind: 'assistant', id: `a${at}`, text, at, streaming })
const step = (at: number): ChatItem => ({ kind: 'tool', id: `t${at}`, name: 'web_search', label: 'Searching the web', status: 'done', startedAt: at })

describe('the last thing said in a chat open on this device', () => {
  it('dates the chat by the same words or photo the row will show', () => {
    const photo = you('', 2000, { images: ['blob:a'] })
    expect(saidAt([agent('Hello', 1000), photo, agent('[SILENT]', 3000), agent('---', 4000)])).toBe(2000)
    expect(saidAt([you('Sending', 5000, { pending: true }), agent('Writing', 6000, true)])).toBe(0)
    expect(saidAt([photo, agent('🌅', 7000)])).toBe(7000)
  })

  it('is the reply once it has finished, not while it’s being written', () => {
    const asked = you('What size furnace filter do I need?', 1000)
    expect(saidHere([asked, step(1500), agent('It takes a 16×25', 2000, true)])).toEqual({
      text: 'What size furnace filter do I need?',
      at: 1000,
      by: 'you',
    })
    expect(saidHere([asked, step(1500), agent('It takes a **16×25×1** filter.', 2000)])).toEqual({
      text: 'It takes a 16×25×1 filter.',
      at: 2000,
      by: 'agent',
    })
  })

  it('is your message once it’s sent, by its words or by what it carried', () => {
    const replied = agent('Hello!', 1000)
    expect(saidHere([replied, you('On its way', 2000, { pending: true })])?.text).toBe('Hello!')
    expect(saidHere([replied, you('> Hello!\n\nAnd to you', 2000)])).toMatchObject({ text: 'And to you', by: 'you' })
    const photos = [1, 2, 3].map((n) => ({ kind: 'image' as const, name: `${n}.png` }))
    expect(saidHere([replied, you('', 2000, { attachments: photos })])?.text).toBe('3 photos')
    expect(saidHere([replied, you('', 2000, { images: ['blob:a'] })])?.text).toBe('Photo')
  })

  it('is never a step, a note, or a reply that said nothing', () => {
    const items: ChatItem[] = [
      you('Anything new?', 1000),
      agent('Two new emails.', 2000),
      step(2500),
      agent('[SILENT]', 3000),
      { kind: 'notice', id: 'n', text: 'Stopped' },
      { kind: 'thinking', id: 'r', text: 'hmm', streaming: false, startedAt: 3500 },
    ]
    expect(saidHere(items)?.text).toBe('Two new emails.')
    expect(saidHere([])).toBeNull()
  })

  it('says what the server says for the same messages', () => {
    const rows: SaidRow[] = [
      { role: 'user', content: 'Paint me a sunset', timestamp: 1 },
      { role: 'assistant', content: 'MEDIA:/opt/data/cache/generated/sunset.png', timestamp: 2 },
    ]
    const items = [you('Paint me a sunset', 1000), agent('MEDIA:/opt/data/cache/generated/sunset.png', 2000)]
    expect(saidHere(items)).toEqual(saidIn(rows))
    expect(saidHere(items.slice(0, 1))).toEqual(saidIn(rows.slice(0, 1)))
  })

  it('is read once for a settled message, however often it’s asked', () => {
    const items = [you('Hi', 1000), agent('Hello!', 2000)]
    expect(saidHere(items)).toBe(saidHere([...items, agent('…', 3000, true)]))
  })

  it('is gathered for one agent’s chats only', () => {
    const chats = {
      c1: { id: 'c1', profile: 'default', items: [agent('From the main agent', 1000)] },
      c2: { id: 'c2', profile: 'atlas', items: [agent('From Atlas', 2000)] },
      c3: { id: 'c3', profile: 'default', items: [] },
      // The same name on another Hermes is another agent.
      c4: { id: 'c4', profile: 'vps~default', items: [agent('From the VPS', 3000)] },
    }
    expect(saidOnDevice(chats, 'default')).toEqual({ c1: { text: 'From the main agent', at: 1000, by: 'agent' } })
    expect(Object.keys(saidOnDevice(chats, 'vps~default'))).toEqual(['c4'])
    expect(saidOnDevice(chats, undefined)).toEqual({})
  })
})

describe('the server’s lines and this device’s, together', () => {
  // One chat of one agent, as this device has it and as the server last answered.
  type Open = { id: string; profile: string; items: ChatItem[]; ready: boolean; asOf?: number }
  let chats: Record<string, Open>
  let server: Record<string, Said>
  const theirs = (_agent: string, chat: string) => server[chat]
  /** The chat changes on this device. */
  const happens = (items: ChatItem[], more: Partial<Open> = {}) => {
    const before = chats
    chats = { ...chats, c1: { ...(chats.c1 ?? { id: 'c1', profile: 'default', ready: true }), ...more, items } }
    chatsChanged(chats, before, theirs)
  }
  /** This device's clock, as answers come. */
  let now: number
  /** The server answers (`reading`: and says it's still looking). */
  const answers = (said: Record<string, Said>, reading = false) => {
    server = said
    serverSaid('default', said, { reading, now })
  }
  const shown = () => mergeSaid(server, saidOnDevice(chats, 'default'), 'default').c1
  // Hermes's clock, which the server's lines are timed by, and this device's, hours apart.
  const HERMES = 1_800_000_000_000
  /** A line of the server's; `v`: which reading of the chat it's from, where the server says. */
  const said = (text: string, at: number, by: Said['by'] = 'agent', v?: string): Said => ({ text, at, by, ...(v !== undefined && { v }) })

  beforeEach(() => {
    forgetStanding()
    chats = {}
    server = {}
    now = 5_000_000
  })

  /** A chat read from Hermes as it stood after one exchange, which the server has read too. */
  const opened = () => {
    answers({ c1: said('Hello!', HERMES) })
    happens([you('Hi', HERMES - 1000), agent('Hello!', HERMES)])
  }

  it('uses Hermes’s time when it catches up and when the same words are said again', () => {
    opened()
    happens([...chats.c1.items, agent('Done.', 9000)])
    answers({ c1: said('Done.', HERMES + 60_000) })
    expect(shown()).toBe(server.c1)
    answers({ c1: said('Done.', HERMES + 120_000) })
    expect(shown()).toBe(server.c1)
  })

  it('shows a reply that has just landed here, until the server has read it too', () => {
    opened()
    happens([...chats.c1.items, you('Any flights to Lisbon?', 5000)])
    expect(shown()).toMatchObject({ text: 'Any flights to Lisbon?', by: 'you' })
    happens([...chats.c1.items, agent('Two on Friday.', 9000)])
    expect(shown()).toMatchObject({ text: 'Two on Friday.', by: 'agent' })

    // The server looked between the two, and answers with the message: older than what's here, as this device knows.
    answers({ c1: said('Any flights to Lisbon?', HERMES + 60_000, 'you') })
    expect(shown().text).toBe('Two on Friday.')
    // It answers the same again, and then with the reply: caught up.
    answers({ c1: said('Any flights to Lisbon?', HERMES + 60_000, 'you') })
    expect(shown().text).toBe('Two on Friday.')
    answers({ c1: said('Two on Friday.', HERMES + 64_000) })
    expect(shown().text).toBe('Two on Friday.')
  })

  it('shows the server’s once another device has carried the chat on, whatever the clocks say', () => {
    opened()
    // This device's clock is a day ahead of Hermes's.
    happens([...chats.c1.items, you('Any flights to Lisbon?', HERMES + 86_400_000), agent('Two on Friday.', HERMES + 86_400_000 + 4000)])
    answers({ c1: said('Two on Friday.', HERMES + 64_000) })
    expect(shown().text).toBe('Two on Friday.')
    // Said on a phone a minute later, by Hermes's clock: long "before" this device's line, by this device's.
    answers({ c1: said('Book the early one.', HERMES + 120_000, 'you') })
    expect(shown()).toEqual(said('Book the early one.', HERMES + 120_000, 'you'))
    answers({ c1: said('Booked.', HERMES + 125_000) })
    expect(shown().text).toBe('Booked.')
  })

  it('shows what was just sent from a device whose clock is behind', () => {
    opened()
    // An hour slow: its new message is "older" than the reply the server already has.
    happens([...chats.c1.items, you('Any flights to Lisbon?', HERMES - 3_600_000)])
    expect(shown()).toMatchObject({ text: 'Any flights to Lisbon?', by: 'you' })
    answers({ c1: said('Hello!', HERMES) })
    expect(shown().text).toBe('Any flights to Lisbon?')
  })

  it('takes a reply off the row as it’s taken back here, however long the server goes on saying it', () => {
    opened()
    happens([...chats.c1.items, you('Any flights to Lisbon?', 5000), agent('Two on Friday.', 9000)])
    answers({ c1: said('Two on Friday.', HERMES + 64_000) })
    // Undo: the chat ends where it did before, on a line older than the server's by any clock.
    happens(chats.c1.items.slice(0, 2))
    expect(shown().text).toBe('Hello!')
    // In an old chat the server can take a minute to notice: its look says the same line again and again.
    for (let looks = 0; looks < 5; looks++) {
      answers({ c1: said('Two on Friday.', HERMES + 64_000) })
      expect(shown().text).toBe('Hello!')
    }
    answers({ c1: said('Hello!', HERMES) })
    expect(shown().text).toBe('Hello!')
    // From there the server's word is the word again.
    answers({ c1: said('Are you still there?', HERMES + 300_000, 'you') })
    expect(shown().text).toBe('Are you still there?')
  })

  it('shows nothing once the only exchange is taken back here', () => {
    happens([])
    happens([you('Hi', 1000), agent('Hello!', 2000)])
    answers({ c1: said('Hello!', HERMES) })
    happens([])
    expect(shown()).toBeUndefined()
    expect(lineFor('default', 'c1', server.c1, null)).toBeUndefined()
    answers({})
    expect(shown()).toBeUndefined()
  })

  it('knows the line the server had from a newer one that reads the same', () => {
    opened()
    answers({ c1: said('Done.', HERMES + 10_000) })
    happens([...chats.c1.items, you('Now the other one', 5000)])
    happens([...chats.c1.items, agent('Done.', 9000)])
    // The same words as before the message: but it's the line the server already had, by its own time.
    answers({ c1: said('Done.', HERMES + 10_000) })
    answers({ c1: said('Now the other one', HERMES + 60_000, 'you') })
    expect(shown().text).toBe('Done.')
    answers({ c1: said('Done.', HERMES + 64_000) })
    answers({ c1: said('And one more', HERMES + 90_000, 'you') })
    expect(shown().text).toBe('And one more')
  })

  it('stands by a chat as it’s read from Hermes, over the answer the server gave before', () => {
    answers({ c1: said('As the server last read it', HERMES) })
    happens([you('Hi', HERMES + 1000), agent('As Hermes has it now', HERMES + 2000)])
    expect(shown().text).toBe('As Hermes has it now')
    // The server reads on past it.
    answers({ c1: said('Newer still', HERMES + 9000) })
    expect(shown().text).toBe('Newer still')
  })

  it('makes no claim for a chat as this device kept it, or as it stood before anyone was watching', () => {
    answers({ c1: said('What the server read', HERMES) })
    // Shown from this device's own copy while Hermes can't be read: older than it looks, on a fast clock.
    happens([agent('As this device kept it', HERMES + 86_400_000)], { ready: false, asOf: 1 })
    expect(shown().text).toBe('What the server read')

    // A chat that was here already when the lists came on screen.
    forgetStanding()
    chats = { c1: { id: 'c1', profile: 'default', ready: true, items: [agent('Read some time ago', HERMES + 86_400_000)] } }
    chatsChanged(chats, {}, theirs, false)
    expect(shown().text).toBe('What the server read')
    // What happens there from now on is seen to happen.
    happens([...chats.c1.items, you('And now?', 1000)])
    expect(shown().text).toBe('And now?')
  })

  // From here, a server that says which reading of the chat each line is from (`v`: its count of messages, and
  // Hermes's counts of rewrites and take-backs).
  /** A chat read from Hermes after one exchange, which the server has read too; then a message and its reply land here, with no answer between. */
  const repliedUnasked = () => {
    answers({ c1: said('Hello!', HERMES, 'agent', '2:0/0') })
    happens([you('Hi', HERMES - 1000), agent('Hello!', HERMES)])
    happens([...chats.c1.items, you('Any flights to Lisbon?', 5000)])
    happens([...chats.c1.items, agent('Two on Friday.', 9000)])
    expect(shown().text).toBe('Two on Friday.')
  }

  it('gives way to the server, after a short grace, once another device has taken back the reply it stood by', () => {
    // (Nothing on a chat's own screen asks the server, so it hasn't answered since before the message.)
    repliedUnasked()
    // A laptop takes the exchange back. The server reads the chat again and says the very line it had when
    // the reply landed here: but from a new reading, so this isn't the server still being behind.
    const back = { c1: said('Hello!', HERMES, 'agent', '2:0/1') }
    answers(back)
    expect(shown().text).toBe('Two on Friday.')
    expect(graceEnds('default')).toBe(now + GRACE_MS)
    now += GRACE_MS - 1
    answers(back)
    expect(shown().text).toBe('Two on Friday.')
    // The grace is over: what the server says now is the line, and stays the line.
    now += 1
    answers(back)
    expect(shown()).toEqual(back.c1)
    expect(graceEnds('default')).toBeUndefined()
    for (let more = 0; more < 5; more++) answers(back)
    expect(shown()).toEqual(back.c1)
    // Until something next happens here.
    happens([...chats.c1.items, you('Never mind', 20_000)])
    expect(shown().text).toBe('Never mind')
  })

  it('takes the server’s line at once when it’s one this device hasn’t seen go by since the server caught up', () => {
    answers({ c1: said('Hello!', HERMES, 'agent', '2:0/0') })
    happens([you('Hi', HERMES - 1000), agent('Hello!', HERMES)])
    happens([...chats.c1.items, you('Any flights to Lisbon?', 5000)])
    // This time the server had seen the message before the reply landed here.
    answers({ c1: said('Any flights to Lisbon?', HERMES + 60_000, 'you', '3:0/0') })
    happens([...chats.c1.items, agent('Two on Friday.', 9000)])
    // Taken back on another device: "Hello!" is older than anything that's passed here since, so it's news.
    answers({ c1: said('Hello!', HERMES, 'agent', '2:0/1') })
    expect(shown().text).toBe('Hello!')
    expect(graceEnds('default')).toBeUndefined()

    // So is a line that reads like a message of the chat's, which was never its last line here.
    forgetStanding()
    chats = {}
    repliedUnasked()
    answers({ c1: said('Hi', HERMES + 900_000, 'you', '3:0/1') })
    expect(shown().text).toBe('Hi')
  })

  it('doesn’t take the server’s word while it says it’s still reading, grace or no grace', () => {
    repliedUnasked()
    const back = { c1: said('Hello!', HERMES, 'agent', '2:0/1') }
    answers(back, true)
    now += GRACE_MS * 2
    answers(back, true)
    expect(shown().text).toBe('Two on Friday.')
    expect(graceEnds('default')).toBeLessThan(now)
    answers(back)
    expect(shown()).toEqual(back.c1)
  })

  it('holds a reply taken back here for as long as the server says it from the reading it had', () => {
    opened()
    happens([...chats.c1.items, you('Any flights to Lisbon?', 5000), agent('Two on Friday.', 9000)])
    answers({ c1: said('Two on Friday.', HERMES + 64_000, 'agent', '4:0/0') })
    happens(chats.c1.items.slice(0, 2))
    expect(shown().text).toBe('Hello!')
    // An old chat, which the server takes a minute to notice: the same line from the same reading, look after look.
    for (let looks = 0; looks < 30; looks++) {
      now += 2500
      answers({ c1: said('Two on Friday.', HERMES + 64_000, 'agent', '4:0/0') }, looks % 2 === 0)
      expect(shown().text).toBe('Hello!')
      expect(graceEnds('default')).toBeUndefined()
    }
    // It reads the chat again, and has caught up.
    answers({ c1: said('Hello!', HERMES, 'agent', '2:0/1') })
    expect(shown().text).toBe('Hello!')
    answers({ c1: said('Are you still there?', HERMES + 300_000, 'you', '3:0/1') })
    expect(shown().text).toBe('Are you still there?')
  })

  it('doesn’t flicker back to your message when the server read the chat between it and the reply', () => {
    repliedUnasked()
    // The server's look fell mid-turn: your message was saved, the reply not yet. It's a later reading and an older line.
    answers({ c1: said('Any flights to Lisbon?', HERMES + 60_000, 'you', '3:0/0') }, true)
    expect(shown().text).toBe('Two on Friday.')
    now += 1500
    answers({ c1: said('Any flights to Lisbon?', HERMES + 60_000, 'you', '3:0/0') })
    expect(shown().text).toBe('Two on Friday.')
    // Its next look, a few seconds on, has the reply: caught up, and nothing was in doubt after all.
    now += 2500
    answers({ c1: said('Two on Friday.', HERMES + 64_000, 'agent', '4:0/0') })
    expect(shown().text).toBe('Two on Friday.')
    expect(graceEnds('default')).toBeUndefined()
    now += GRACE_MS
    answers({ c1: said('Book the early one.', HERMES + 120_000, 'you', '5:0/0') })
    expect(shown().text).toBe('Book the early one.')
  })

  it('takes the server’s line once the grace has passed with the server still not saying the reply', () => {
    repliedUnasked()
    const midway = { c1: said('Any flights to Lisbon?', HERMES + 60_000, 'you', '3:0/0') }
    answers(midway)
    now += GRACE_MS
    answers(midway)
    expect(shown()).toEqual(midway.c1)
  })

  it('tells "Done." after "Done." apart by the reading too: the old one, read again, isn’t the new one', () => {
    answers({ c1: said('Done.', HERMES, 'agent', '2:0/0') })
    happens([you('Lights off', HERMES - 1000), agent('Done.', HERMES)])
    happens([...chats.c1.items, you('Fan off', 5000)])
    happens([...chats.c1.items, agent('Done.', 9000)])
    // The line the server had, from the reading it had: behind, however it reads.
    answers({ c1: said('Done.', HERMES, 'agent', '2:0/0') })
    expect(shown().at).toBe(9000)
    expect(graceEnds('default')).toBeUndefined()
    // Another device takes "Fan off" back before the server ever saw it: the first "Done." again, read anew.
    const back = { c1: said('Done.', HERMES, 'agent', '2:0/1') }
    answers(back)
    expect(shown().at).toBe(9000)
    now += GRACE_MS
    answers(back)
    expect(shown()).toEqual(back.c1)

    // Without the take-back, the server goes by way of the message to the new "Done.", and has caught up.
    happens([...chats.c1.items, you('And the heater', 20_000)])
    happens([...chats.c1.items, agent('Done.', 24_000)])
    answers({ c1: said('And the heater', HERMES + 60_000, 'you', '5:0/1') })
    answers({ c1: said('Done.', HERMES + 64_000, 'agent', '6:0/1') })
    expect(graceEnds('default')).toBeUndefined()
    now += GRACE_MS
    answers({ c1: said('One more thing', HERMES + 90_000, 'you', '7:0/1') })
    expect(shown().text).toBe('One more thing')
  })

  it('stands by a line learned when the server had none for the chat, the same way', () => {
    // A chat begun here: the server has never said a word about it.
    happens([])
    happens([you('Hi', 1000)])
    happens([...chats.c1.items, agent('Hello!', 2000)])
    answers({})
    expect(shown().text).toBe('Hello!')
    expect(graceEnds('default')).toBeUndefined()
    // Its first line for the chat is an older one, from a reading it made since (there was none before): in doubt.
    answers({ c1: said('Hi', HERMES, 'you', '1:0/0') })
    expect(shown().text).toBe('Hello!')
    expect(graceEnds('default')).toBe(now + GRACE_MS)
    // Read again with the reply: caught up.
    answers({ c1: said('Hello!', HERMES + 4000, 'agent', '2:0/0') })
    expect(shown().text).toBe('Hello!')
    expect(graceEnds('default')).toBeUndefined()

    // Or the reply never comes to it (taken back elsewhere): its line, after the grace.
    forgetStanding()
    chats = {}
    happens([])
    happens([you('Hi', 1000)])
    happens([...chats.c1.items, agent('Hello!', 2000)])
    answers({ c1: said('Hi', HERMES, 'you', '1:0/1') })
    now += GRACE_MS
    answers({ c1: said('Hi', HERMES, 'you', '1:0/1') })
    expect(shown().text).toBe('Hi')
  })

  it('remembers only the latest lines a chat has left behind', () => {
    opened()
    const line = (n: number) => `Message ${n}`
    for (let n = 1; n <= BEHIND + 10; n++) happens([...chats.c1.items, you(line(n), 5000 + n)])
    // One of the latest of them is the server behind, and this device's line stands.
    answers({ c1: said(line(BEHIND + 5), HERMES + 60_000, 'you') })
    expect(shown().text).toBe(line(BEHIND + 10))
    // One from further back than it remembers is as good as one it never saw: the server's word.
    answers({ c1: said(line(3), HERMES + 30_000, 'you') })
    expect(shown().text).toBe(line(3))
  })

  it('has this device’s lines alone until the server has answered, or where it never will', () => {
    const here: Record<string, Said> = { c9: { text: 'In a chat made a moment ago', at: 7000, by: 'you' } }
    const known: Record<string, Said> = { c2: said('Only the server knows this chat', HERMES, 'you') }
    expect(mergeSaid(undefined, here, 'default')).toEqual(here)
    expect(mergeSaid(known, here, 'default')).toEqual({ ...known, ...here })
    expect(mergeSaid(undefined, {}, 'default')).toEqual({})
    // Nothing of this device's to add: the server's lines as they came.
    expect(mergeSaid(known, {}, 'default')).toBe(known)
    expect(mergeSaid(known, { c2: known.c2 }, 'default')).toBe(known)
  })

  it('lets go of a chat that’s closed here, and keeps each agent’s to itself', () => {
    opened()
    happens([...chats.c1.items, you('Any flights to Lisbon?', 5000)])
    // The same chat id under another agent is another chat.
    expect(lineFor('atlas', 'c1', said('Atlas’s own', HERMES), null)?.text).toBe('Atlas’s own')
    expect(lineFor('default', 'c1', server.c1, null)?.text).toBe('Any flights to Lisbon?')
    const before = chats
    chats = {}
    chatsChanged(chats, before, theirs)
    expect(lineFor('default', 'c1', server.c1, null)?.text).toBe('Hello!')
  })
})

describe('asking Murmur’s server', () => {
  const calls: { path: string; headers: Record<string, string> }[] = []
  let answer: () => { status: number; body: unknown }
  const known: Known = { said: { c1: { text: 'Hello!', at: 1000, by: 'agent' } }, reading: false, tag: 'abc123' }

  beforeEach(() => {
    calls.length = 0
    forgetUnknown()
    answer = () => ({ status: 200, body: known })
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      calls.push({ path, headers: init.headers as Record<string, string> })
      const { status, body } = answer()
      return new Response(JSON.stringify(body), { status })
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    setHermesIds(['env'])
  })

  it('asks for an agent by its name on its own Hermes', async () => {
    expect(setHermesIds(['env', 'vps'])).toBe(true)
    expect(await fetchSaid('default')).toEqual(known)
    await fetchSaid('vps~atlas')
    expect(calls.map((c) => c.path)).toEqual(['/murmur/said?agent=default', '/murmur/said?agent=atlas'])
    expect(calls[1].headers['x-murmur-hermes']).toBe('vps')
  })

  it('keeps what it has when the server says nothing changed', async () => {
    answer = () => ({ status: 200, body: { same: true, reading: false, tag: 'abc123' } })
    expect(await fetchSaid('default', known)).toBe(known)
    expect(calls[0].path).toBe('/murmur/said?agent=default&have=abc123')
    // Still the same lines, but the server has gone to look: that much is new.
    answer = () => ({ status: 200, body: { same: true, reading: true, tag: 'abc123' } })
    const reading = await fetchSaid('default', known)
    expect(reading).toEqual({ ...known, reading: true })
    expect(reading.said).toBe(known.said)
  })

  it('uses the device copy only for the older lines the server couldn’t read', async () => {
    const line = known.said.c1
    const have = { ...known, said: { c1: line, gone: line, c2: line } }
    const changed = { ...line, text: 'Tuesday' }
    answer = () => ({ status: 200, body: {
      said: { c2: changed }, reading: true, unavailable: ['c1'], tag: 'partial',
    } })
    const part = await fetchSaid('default', have, { offset: 100 })
    expect(part).toEqual({ said: { c1: line, c2: changed }, reading: true, tag: '' })
    answer = () => ({ status: 200, body: known })
    expect(await fetchSaid('default', part, { offset: 100 })).toEqual(known)
  })

  it('says when it’s only collecting an answer the server was still reading for', async () => {
    await fetchSaid('default', { ...known, reading: true }, { collecting: true })
    expect(calls[0].path).toBe('/murmur/said?agent=default&have=abc123&poll=1')
  })

  it('goes without, quietly, on a Murmur server from before it kept these', async () => {
    answer = () => ({ status: 404, body: { error: 'not_found' } })
    // Marked as standing in for an answer, so what this device kept from a server that had them isn't replaced by it.
    const nothing = { said: {}, reading: false, tag: '', unknown: true }
    expect(await fetchSaid('default', known)).toEqual(nothing)
    expect(await fetchSaid('atlas')).toEqual(nothing)
    expect(calls).toHaveLength(1)
    // Nor is it told about what's deleted.
    forgetSaid('default', 'c1')
    expect(calls).toHaveLength(1)
  })

  it('takes one 404 from a server that has answered as a stumble, and keeps its lines', async () => {
    expect(await fetchSaid('default')).toEqual(known)
    answer = () => ({ status: 404, body: { error: 'not_found' } })
    await expect(fetchSaid('default', known)).rejects.toThrow()
    answer = () => ({ status: 200, body: { same: true, reading: false, tag: 'abc123' } })
    expect(await fetchSaid('default', known)).toBe(known)
  })

  it('keeps the lines it has for chats an answer still being read doesn’t mention yet', async () => {
    const have: Known = {
      said: { c1: { text: 'Hello!', at: 1000, by: 'agent' }, c2: { text: 'Second', at: 2000, by: 'you' }, c3: { text: 'Third', at: 3000, by: 'agent' } },
      reading: false,
      tag: 'whole',
    }
    // The server reads another way now, and has started from none: the first answer has what it's read so far.
    answer = () => ({ status: 200, body: { said: { c1: { text: 'Hello again!', at: 1000, by: 'agent' } }, reading: true, tag: 'part' } })
    const part = await fetchSaid('default', have)
    // (Not the lines the server's tag is for, so they carry none.)
    expect(part).toEqual({ said: { ...have.said, c1: { text: 'Hello again!', at: 1000, by: 'agent' } }, reading: true, tag: '' })
    // The whole answer is the answer: a chat it doesn't mention has no line.
    answer = () => ({ status: 200, body: { said: { c1: { text: 'Hello again!', at: 1000, by: 'agent' }, c2: have.said.c2 }, reading: false, tag: 'whole2' } })
    const whole = await fetchSaid('default', part, { collecting: true })
    expect(whole).toEqual({ said: { c1: { text: 'Hello again!', at: 1000, by: 'agent' }, c2: have.said.c2 }, reading: false, tag: 'whole2' })
    expect(calls.at(-1)!.path).toBe('/murmur/said?agent=default&poll=1')
    // With nothing to keep, a part is what there is, under the server's tag for it.
    answer = () => ({ status: 200, body: { said: { c1: have.said.c1 }, reading: true, tag: 'part' } })
    expect(await fetchSaid('default')).toEqual({ said: { c1: have.said.c1 }, reading: true, tag: 'part' })
    // So is an answer still being read that mentions every chat there was: nothing was put together.
    expect(await fetchSaid('default', { said: { c1: have.said.c1 }, reading: false, tag: 'whole' })).toEqual({ said: { c1: have.said.c1 }, reading: true, tag: 'part' })
  })

  it('doesn’t keep a line the server dropped, by taking "the same" for lines it put together itself', async () => {
    const line = (text: string): Said => ({ text, at: 1, by: 'agent' })
    let have: Known = { said: { a: line('a'), b: line('b'), d: line('Words of a chat since deleted') }, reading: false, tag: 't0' }
    // The chat was deleted (anywhere), and the server dropped its line; it's still reading, so the lines here stay for now.
    answer = () => ({ status: 200, body: { said: { a: line('a'), b: line('b') }, reading: true, tag: 't1' } })
    have = await fetchSaid('default', have)
    expect(Object.keys(have.said).sort()).toEqual(['a', 'b', 'd'])
    // Its look found nothing more. Asked with its own tag it would say "the same", of a set this device doesn't
    // have: so it's asked without one, and what it sends whole is what there is.
    answer = () => ({ status: 200, body: calls.at(-1)!.path.includes('have=t1') ? { same: true, reading: false, tag: 't1' } : { said: { a: line('a'), b: line('b') }, reading: false, tag: 't1' } })
    have = await fetchSaid('default', have, { collecting: true })
    expect(have).toEqual({ said: { a: line('a'), b: line('b') }, reading: false, tag: 't1' })
    // ("The same" of lines it was told no tag for is no answer at all.)
    answer = () => ({ status: 200, body: { same: true, reading: false, tag: 't1' } })
    await expect(fetchSaid('default', { ...have, tag: '' })).rejects.toThrow()
  })

  it('carries which reading of its chat a line is from, where the server says', async () => {
    answer = () => ({ status: 200, body: { said: { c1: { ...known.said.c1, v: '2:0/0' }, c2: { ...known.said.c1, v: 7 } }, reading: false, tag: 't' } })
    expect((await fetchSaid('default')).said).toEqual({ c1: { ...known.said.c1, v: '2:0/0' }, c2: known.said.c1 })
  })

  it('lets nothing that isn’t a line through to a row', async () => {
    answer = () => ({
      status: 200,
      body: { said: { c1: known.said.c1, c2: null, c3: { text: 5, at: 1, by: 'agent' }, c4: 'A line', c5: { text: 'x', at: 1, by: 'nobody' }, c6: { text: 'x', by: 'you' } }, reading: false, tag: 't' },
    })
    expect((await fetchSaid('default')).said).toEqual({ c1: known.said.c1 })
  })

  it('forgets a deleted chat’s line here at once, and isn’t handed it back by an answer that was on its way', async () => {
    const client = new QueryClient()
    const stop = watchSaid(client)
    try {
      const key = saidKey('default')
      const two: Known = { said: { c1: known.said.c1, c2: { text: 'Words of a chat about to go', at: 2000, by: 'you' } }, reading: false, tag: 'two' }
      client.setQueryData(key, two, { updatedAt: 1234 })
      forgetSaid('default', 'c2')
      // Gone from what this device holds, which is no longer the lines that tag was for; and no newer than it was.
      expect(client.getQueryData(key)).toEqual({ said: { c1: known.said.c1 }, reading: false, tag: '' })
      expect(client.getQueryState(key)?.dataUpdatedAt).toBe(1234)
      expect(calls.map((c) => c.path)).toEqual(['/murmur/said?agent=default&chat=c2'])

      // The server answered before it was told (or couldn't be told): the line doesn't come back with its answer.
      answer = () => ({ status: 200, body: two })
      const next = await fetchSaid('default', client.getQueryData<Known>(key))
      expect(calls.at(-1)!.path).toBe('/murmur/said?agent=default')
      expect(next).toEqual({ said: { c1: known.said.c1 }, reading: false, tag: '' })
      // Nor with one asked for before the chat went, by what this device held then: "the same" as that, or more to add to it.
      answer = () => ({ status: 200, body: { same: true, reading: false, tag: 'two' } })
      expect(await fetchSaid('default', two)).toEqual({ said: { c1: known.said.c1 }, reading: false, tag: '' })
      answer = () => ({ status: 200, body: { said: {}, reading: true, tag: 'none' } })
      expect(await fetchSaid('default', two)).toEqual({ said: { c1: known.said.c1 }, reading: true, tag: '' })
      // Another agent's chat of the same name is another chat.
      answer = () => ({ status: 200, body: two })
      expect((await fetchSaid('atlas')).said).toEqual(two.said)

      // An agent deleted: everything held for it, and whatever was being asked about it.
      client.setQueryData(key, two)
      forgetSaid('default')
      expect(client.getQueryState(key)).toBeUndefined()
    } finally {
      stop()
      client.clear()
    }
  })

  it('tells the server when a chat or an agent is deleted, and never minds if it can’t', async () => {
    expect(setHermesIds(['env', 'vps'])).toBe(true)
    const sent: { path: string; method?: string; headers: Record<string, string> }[] = []
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      sent.push({ path, method: init.method, headers: init.headers as Record<string, string> })
      throw new TypeError('Failed to fetch')
    })
    forgetSaid('default', 'local-1 2')
    forgetSaid('vps~atlas')
    expect(sent.map((c) => `${c.method} ${c.path}`)).toEqual(['DELETE /murmur/said?agent=default&chat=local-1%202', 'DELETE /murmur/said?agent=atlas'])
    expect(sent[1].headers['x-murmur-hermes']).toBe('vps')
    // Nowhere to send it from at all: still nothing to mind.
    vi.stubGlobal('fetch', () => {
      throw new Error('no network here')
    })
    expect(() => forgetSaid('default', 'c1')).not.toThrow()
    await Promise.resolve()
  })

  it('leaves the lines as they were when the server can’t be reached or answers oddly', async () => {
    answer = () => ({ status: 502, body: null })
    await expect(fetchSaid('default', known)).rejects.toThrow()
    answer = () => ({ status: 200, body: { made: [] } })
    await expect(fetchSaid('default', known)).rejects.toThrow()
    // A "same" for lines it never had isn't an answer.
    answer = () => ({ status: 200, body: { same: true, reading: false, tag: 'abc123' } })
    await expect(fetchSaid('default')).rejects.toThrow()
  })
})

describe('asking for the roster’s one line an agent', () => {
  beforeEach(forgetRead)
  const fresh = { has: true, refreshed: false }

  it('asks when nothing’s known, and once for a chat as it stands', () => {
    expect(wantsAsking('ada', 'c1:100', { has: false, refreshed: false })).toBe(true)
    // Lines kept from last time are shown, and still asked after: nothing's been read since the app loaded.
    expect(wantsAsking('ada', 'c1:100', fresh)).toBe(true)
    noteRead('ada', 'c1:100')
    expect(wantsAsking('ada', 'c1:100', fresh)).toBe(false)
    // Another agent's row is its own matter.
    expect(wantsAsking('basil', 'c9:100', fresh)).toBe(true)
  })

  it('asks again when the chat moves, or another becomes the newest', () => {
    noteRead('ada', 'c1:100')
    expect(wantsAsking('ada', 'c1:160', fresh)).toBe(true)
    expect(wantsAsking('ada', 'c2:100', fresh)).toBe(true)
  })

  it.each([true, false])('follows a shared first request once for the last row (has words: %s)', async (words) => {
    const client = new QueryClient()
    const key = saidKey('ada')
    let finish!: (res: Response) => void
    const latest = words ? { c3: { text: 'Second', by: 'agent', at: 3 } } : {}
    const get = vi.fn(async () => Response.json({ said: latest, reading: false, tag: 'next' }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (finish = resolve)))
    vi.stubGlobal('fetch', get)
    const observer = new QueryObserver(client, saidForRow('ada', 'c1:1', true))
    const stop = observer.subscribe(() => {})
    const ask = () => void observer.refetch({ cancelRefetch: false })
    try {
      observer.setOptions(saidForRow('ada', 'c2:2', true))
      const leave = followRow(client, 'ada', 'c2:2', ask)
      leave?.()
      observer.setOptions(saidForRow('ada', 'c3:3', true))
      followRow(client, 'ada', 'c3:3', ask)
      const pending = client.invalidateQueries({ queryKey: key })
      expect(get).toHaveBeenCalledOnce()
      finish(Response.json({ said: {}, reading: false, tag: 'first' }))
      await pending
      await vi.waitFor(() => expect(client.getQueryData<Known>(key)?.tag).toBe('next'))
      expect(client.getQueryData<Known>(key)?.said).toEqual(latest)
      await client.invalidateQueries({ queryKey: key })
      expect(get).toHaveBeenCalledTimes(2)
    } finally {
      stop()
      client.clear()
      vi.unstubAllGlobals()
    }
  })

  it('doesn’t ask for every row each time the lists refresh, only a row read a while ago', () => {
    noteRead('ada', 'c1:100', 1_000_000)
    const refreshed = { has: true, refreshed: true }
    expect(wantsAsking('ada', 'c1:100', refreshed, 1_000_000 + 5_000)).toBe(false)
    expect(wantsAsking('ada', 'c1:100', refreshed, 1_000_000 + 61_000)).toBe(true)
    // With nothing refreshed since, time alone is no reason.
    expect(wantsAsking('ada', 'c1:100', fresh, 1_000_000 + 3_600_000)).toBe(false)
  })

  it('wakes a quiet row on invalidation and waits for the answer before counting it read', async () => {
    const client = new QueryClient()
    const key = saidKey('ada')
    const stamp = 'c1:100'
    const answer = { said: {}, tag: 'first', reading: false }
    client.setQueryData(key, answer)
    noteRead('ada', stamp, Date.now() - 61_000)
    let finish!: (res: Response) => void
    const get = vi.fn(() => new Promise<Response>((resolve) => (finish = resolve)))
    vi.stubGlobal('fetch', get)
    const observer = new QueryObserver(client, saidForRow('ada', stamp, true))
    const stop = observer.subscribe(() => {})
    try {
      expect(get).not.toHaveBeenCalled()
      const reading = client.invalidateQueries({ queryKey: key })
      expect(get).toHaveBeenCalledOnce()
      expect(observer.getCurrentResult().isFetching).toBe(true)
      expect(wantsAsking('ada', stamp, { has: true, refreshed: true })).toBe(true)
      finish(Response.json({ ...answer, tag: 'second' }))
      await reading
      expect(client.getQueryData<Known>(key)?.tag).toBe('second')
      await client.invalidateQueries({ queryKey: key })
      expect(get).toHaveBeenCalledOnce()
    } finally {
      stop()
      client.clear()
      vi.unstubAllGlobals()
    }
  })

  it('asks again when what was kept has gone', () => {
    noteRead('ada', 'c1:100')
    expect(wantsAsking('ada', 'c1:100', { has: false, refreshed: false })).toBe(true)
  })
})

describe('watching what happens in chats, from when the app starts', () => {
  const HERMES = 1_800_000_000_000
  const key = saidKey('default')
  let client: QueryClient
  let stop: () => void
  let items: ChatItem[]
  /** The chat changes on this device, as the store of chats has it. */
  const happens = (next: ChatItem[]) => {
    items = next
    useChats.setState((s) => ({ chats: { ...s.chats, c1: { id: 'c1', profile: 'default', ready: true, items } as Chat } }))
  }
  /** The server's answer reaches the app. */
  const answers = (known: Known, updatedAt?: number) => client.setQueryData(key, known, updatedAt === undefined ? undefined : { updatedAt })
  const row = () => lineFor('default', 'c1', client.getQueryData<Known>(key)?.said.c1, saidHere(items))?.text
  const hello = (v: string): Known => ({ said: { c1: { text: 'Hello!', at: HERMES, by: 'agent', v } }, reading: false, tag: `t${v}` })

  beforeEach(() => {
    forgetStanding()
    forgetUnknown()
    useChats.setState({ chats: {} })
    client = new QueryClient()
    stop = watchSaid(client)
  })
  afterEach(() => {
    stop()
    client.clear()
    useChats.setState({ chats: {} })
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  /** Opened by its link, with no list of chats on screen: read from Hermes, then a message and its reply. */
  const repliedInAChatOpenedByItsLink = () => {
    happens([you('Hi', HERMES - 1000), agent('Hello!', HERMES)])
    happens([...items, you('Any flights to Lisbon?', 5000)])
    happens([...items, agent('Two on Friday.', 9000)])
  }

  it('clears local words and cached answers only for a replaced address', () => {
    const change = (name: string, url: string) => applyServers({
      active: 'env',
      connections: [{ id: 'env', name, url }, { id: 'vps', name: 'Other', url: 'http://other' }] as KnownHermes[],
    }, client)
    change('Home', 'http://first')
    answers(hello('2:0/0'))
    happens([agent('Local', HERMES + 1000)])
    client.setQueryData(saidKey('vps~default'), hello('other'))
    change('Office', 'http://first')
    expect(row()).toBe('Local')
    change('Office', 'http://second')
    expect(client.getQueryData(key)).toBeUndefined()
    expect(client.getQueryData(saidKey('vps~default'))).toBeDefined()
    expect(useChats.getState().chats.c1).toBeUndefined()
    expect(lineFor('default', 'c1', undefined, undefined)).toBeUndefined()
  })

  it('keeps freshly opened history through the first partial answer until a whole one arrives', () => {
    happens([agent('Just now', HERMES + 1000)])
    answers({ ...hello('2:0/0'), reading: true })
    expect(row()).toBe('Just now')
    answers({ said: { c1: { text: 'From elsewhere', at: HERMES + 2000, by: 'agent' } }, reading: false, tag: 'whole' })
    expect(row()).toBe('From elsewhere')
  })

  it('stands by a reply that landed in a chat opened before any list of chats was on screen', () => {
    answers(hello('2:0/0'))
    repliedInAChatOpenedByItsLink()
    // Home, next: its row says the reply, not the line the server had from before it.
    expect(row()).toBe('Two on Friday.')
    expect(mergeSaid(client.getQueryData<Known>(key)?.said, saidOnDevice(useChats.getState().chats, 'default'), 'default').c1.text).toBe('Two on Friday.')
    // And the server's stale answer, asked for by that row, changes nothing.
    answers({ ...hello('2:0/0') })
    expect(row()).toBe('Two on Friday.')
  })

  it('doesn’t take the lines this device kept, put back as the app opens, for the server answering', () => {
    repliedInAChatOpenedByItsLink()
    // What was kept from days ago arrives after the chat did: a line this device never saw go by, but no answer.
    answers({ said: { c1: { text: 'As it was last week', at: HERMES - 600_000_000, by: 'agent', v: '8:0/0' } }, reading: false, tag: 'kept' }, 0)
    expect(row()).toBe('Two on Friday.')
    // The server saying that would be the chat having moved on.
    answers({ said: { c1: { text: 'From the phone', at: HERMES + 90_000, by: 'you', v: '5:0/0' } }, reading: false, tag: 'now' })
    expect(row()).toBe('From the phone')
  })

  describe('with a line in doubt', () => {
    let calls: string[]
    let body: () => unknown
    beforeEach(() => {
      vi.useFakeTimers()
      calls = []
      vi.stubGlobal('window', { dispatchEvent: vi.fn() })
      vi.stubGlobal('fetch', async (path: string) => {
        calls.push(path)
        return new Response(JSON.stringify(body()), { status: 200 })
      })
      answers(hello('2:0/0'))
      repliedInAChatOpenedByItsLink()
      // Another device took the exchange back, and a row's one ask found the server saying so.
      answers(hello('2:0/1'))
      expect(row()).toBe('Two on Friday.')
    })

    it('asks the server itself when the grace is up, with no row asking, and takes its word', async () => {
      body = () => ({ same: true, reading: false, tag: 't2:0/1' })
      await vi.advanceTimersByTimeAsync(GRACE_MS - 100)
      expect(calls).toEqual([])
      await vi.advanceTimersByTimeAsync(100)
      expect(calls).toEqual(['/murmur/said?agent=default&have=t2%3A0%2F1'])
      expect(row()).toBe('Hello!')
      // Once: there's nothing left in doubt.
      await vi.advanceTimersByTimeAsync(GRACE_MS * 4)
      expect(calls).toHaveLength(1)
    })

    it('asks again shortly while the server says it’s still reading, and only to collect its answer', async () => {
      body = () => ({ same: true, reading: calls.length < 3, tag: 't2:0/1' })
      await vi.advanceTimersByTimeAsync(GRACE_MS)
      expect(row()).toBe('Two on Friday.')
      await vi.advanceTimersByTimeAsync(1500)
      expect(row()).toBe('Two on Friday.')
      await vi.advanceTimersByTimeAsync(1500)
      expect(row()).toBe('Hello!')
      expect(calls).toEqual(['/murmur/said?agent=default&have=t2%3A0%2F1', '/murmur/said?agent=default&have=t2%3A0%2F1&poll=1', '/murmur/said?agent=default&have=t2%3A0%2F1&poll=1'])
      await vi.advanceTimersByTimeAsync(GRACE_MS)
      expect(calls).toHaveLength(3)
    })

    it('doesn’t take a chat being deleted here for the server answering', async () => {
      const gone: Said = { text: 'Words of a chat about to go', at: HERMES - 5000, by: 'you', v: '1:0/0' }
      answers({ ...hello('2:0/1'), said: { ...hello('2:0/1').said, c2: gone } })
      // The grace runs out with the server out of reach: nothing has settled it.
      body = () => {
        throw new TypeError('Failed to fetch')
      }
      await vi.advanceTimersByTimeAsync(GRACE_MS + 100)
      expect(row()).toBe('Two on Friday.')
      // Another chat's line leaving what this device holds is this device's doing, and no word from the server.
      forgetSaid('default', 'c2')
      expect(client.getQueryData<Known>(key)?.said).toEqual(hello('2:0/1').said)
      expect(row()).toBe('Two on Friday.')
      answers(hello('2:0/1'))
      expect(row()).toBe('Hello!')
    })

    it('asks nothing once the server has caught up, or the chat has moved on here', async () => {
      // (As a reading that fell mid-turn is put right: the reply, a look later.)
      answers({ said: { c1: { text: 'Two on Friday.', at: HERMES + 64_000, by: 'agent', v: '4:0/1' } }, reading: false, tag: 'caught-up' })
      await vi.advanceTimersByTimeAsync(GRACE_MS * 2)
      expect(calls).toEqual([])

      answers(hello('2:0/2'))
      expect(graceEnds('default')).toBeUndefined()
      happens([...items, you('And on Saturday?', 20_000)])
      answers(hello('2:0/3'))
      expect(graceEnds('default')).toBeDefined()
      happens([...items, agent('One, at noon.', 24_000)])
      await vi.advanceTimersByTimeAsync(GRACE_MS * 2)
      expect(calls).toEqual([])
      expect(row()).toBe('One, at noon.')
    })
  })
})
