import { describe, expect, it } from 'vitest'
import { foldChats, lastLine, liveFromLog, visibleText, withFileNames, wordsOf, type RoomEvent } from './groups.ts'
import { mentionedIds } from './mentions.ts'

const now = 1_800_000_000_000
let seq = 0
const event = (kind: string, payload: Record<string, unknown> = {}, ago = 5): RoomEvent => ({
  seq: ++seq,
  event_id: `e${seq}`,
  kind,
  actor: { kind: kind === 'message.user' ? 'user' : 'member', id: String(payload.member_id ?? 'you') },
  payload,
  created_at: (now - ago * 1000) / 1000,
})
const roster = [
  { id: 'm1', name: 'Atlas', handle: 'atlas' },
  { id: 'm2', name: 'Nova', handle: 'nova' },
]

describe('liveFromLog', () => {
  it('is running from your message until Hermes wraps the round up', () => {
    const asked = [
      event('message.user', { text: 'Thoughts?' }),
      event('message.member', { member_id: 'm1', text: 'Yes' }),
    ]
    expect(liveFromLog(asked, now)).toBe(true)
    expect(liveFromLog([...asked, event('room.activity')], now)).toBe(false)
    expect(liveFromLog([...asked, event('room.stop_requested')], now)).toBe(false)
  })

  it('gives up on a round Hermes would have', () => {
    expect(liveFromLog([event('message.user', { text: 'Hello?' }, 40 * 60)], now)).toBe(false)
    expect(liveFromLog([], now)).toBe(false)
  })
})

describe('lastLine', () => {
  it('names who said the newest thing, with mentions by name', () => {
    const log = [
      event('message.user', { text: '@atlas plan the trip' }),
      event('message.member', { member_id: 'm2', text: '**Sure**, @atlas has it' }),
    ]
    expect(lastLine(log, roster)).toBe('Nova: Sure, @Atlas has it')
    expect(lastLine(log.slice(0, 1), roster)).toBe('You: @Atlas plan the trip')
  })

  it('skips a reply on its way to being a pass', () => {
    const log = [
      event('message.member', { member_id: 'm1', text: 'Done.' }),
      event('message.member', { member_id: 'm2', text: '(pass)' }),
    ]
    expect(lastLine(log, roster)).toBe('Atlas: Done.')
    expect(lastLine([], roster)).toBe('')
  })

  it('skips an agent that had nothing to say, and a marker beside one’s words', () => {
    const log = [
      event('message.member', { member_id: 'm1', text: 'Done.\n\nNO_REPLY' }),
      event('message.member', { member_id: 'm2', text: '[SILENT]' }),
    ]
    expect(lastLine(log, roster)).toBe('Atlas: Done.')
    // What you wrote is yours, whatever it reads like.
    expect(lastLine([event('message.user', { text: '[SILENT]' })], roster)).toBe('You: [SILENT]')
  })

  it('says what was sent when a message is photos and files alone', () => {
    const photo = { kind: 'image', name: 'IMG_1.jpg' }
    const pdf = { kind: 'pdf', name: 'Lease.pdf' }
    const sent = (...attachments: object[]) => lastLine([event('message.user', { text: '', attachments })], roster)
    expect(sent(photo)).toBe('You: Photo')
    expect(sent(photo, photo, photo)).toBe('You: 3 photos')
    expect(sent(pdf)).toBe('You: Lease.pdf')
    expect(sent(pdf, { kind: 'file', name: 'notes.txt' })).toBe('You: 2 files')
    expect(sent(photo, photo, pdf)).toBe('You: 2 photos and a file')
    expect(sent(photo, pdf, pdf)).toBe('You: A photo and 2 files')
    // Words say it better.
    expect(lastLine([event('message.user', { text: 'Which one?', attachments: [photo] })], roster)).toBe(
      'You: Which one?',
    )
  })
})

describe('a message that says what its files are called', () => {
  const file = (name: string, mime = 'text/csv') => ({ kind: 'file', name, mime })
  const photo = { kind: 'image', name: 'IMG_1.jpg', mime: 'image/jpeg' }
  const sent = (text: string, ...attachments: object[]) =>
    event('message.user', { text: withFileNames(text, attachments), attachments })

  it('says it under the words, in the order the agents get them, and is read back without', () => {
    const two = sent('Which is cheaper?', file('2026.csv'), photo, file('2025.csv'))
    expect(two.payload.text).toBe('Which is cheaper?\n\nAttached, in this order: 2026.csv, 2025.csv')
    expect(wordsOf(two)).toBe('Which is cheaper?')
    expect(lastLine([two], roster)).toBe('You: Which is cheaper?')
    const alone = sent('', file('Lease.pdf', 'application/pdf'))
    expect(alone.payload.text).toBe('Attached: Lease.pdf')
    expect(wordsOf(alone)).toBe('')
    expect(lastLine([alone], roster)).toBe('You: Lease.pdf')
  })

  it('has nothing to say of photos, except the kind an agent has to open', () => {
    expect(sent('Look', photo).payload.text).toBe('Look')
    expect(sent('Look', { ...photo, name: 'scan.bmp', mime: 'image/bmp' }).payload.text).toBe('Look\n\nAttached: scan.bmp')
  })

  it('asks no agent by the name of a file', () => {
    const { text } = sent('@atlas thoughts?', file('for @nova.csv'), file('@all (1).csv')).payload
    expect(mentionedIds(String(text), roster)).toEqual(['m1'])
  })

  it('leaves what you wrote yourself as you wrote it', () => {
    const wrote = (text: string) => wordsOf(event('message.user', { text, attachments: [file('a.csv')] }))
    expect(wrote('Attached: b.csv')).toBe('Attached: b.csv')
    expect(wrote('See what’s Attached: a.csv')).toBe('See what’s Attached: a.csv')
  })
})

describe('visibleText', () => {
  it('hides an agent passing or saying nothing, and neither flashes by', () => {
    for (const text of ['(pass)', '(pass).', '[SILENT]', 'NO_REPLY']) expect(visibleText(text), text).toBe('')
    for (const text of ['(pa', '[SIL', 'NO_R']) expect(visibleText(text, true), text).toBe('')
    expect(visibleText('Friday works.\n\nNO_R', true)).toBe('Friday works.')
  })

  it('shows an answer once it’s given, however short', () => {
    expect(visibleText('No')).toBe('No')
    expect(visibleText('Not yet', true)).toBe('Not yet')
  })
})

const chat = (id: string, over: Partial<{ name: string; memberIds: string[]; lastActivityAt: number }> = {}) => ({
  id,
  name: 'Trip planning',
  memberIds: ['atlas', 'nova'],
  lastActivityAt: 0,
  ...over,
})

describe('foldChats', () => {
  it('gathers chats with the same agents under the same name, newest first', () => {
    const groups = foldChats([chat('first', { lastActivityAt: 5 }), chat('second', { lastActivityAt: 9 })])
    expect(groups.map((g) => g.map((c) => c.id))).toEqual([['second', 'first']])
  })

  it('reads the same agents in another order as the same group', () => {
    expect(foldChats([chat('a'), chat('b', { memberIds: ['nova', 'atlas'] })])).toHaveLength(1)
  })

  it('keeps groups apart by name and by who is in them', () => {
    const groups = foldChats([
      chat('a'),
      chat('b', { name: 'Launch' }),
      chat('c', { memberIds: ['atlas', 'nova', 'sol'] }),
    ])
    expect(groups).toHaveLength(3)
  })

  it('lists groups by their latest chat', () => {
    const groups = foldChats([
      chat('old', { name: 'Launch', lastActivityAt: 3 }),
      chat('quiet', { lastActivityAt: 1 }),
      chat('busy', { lastActivityAt: 7 }),
    ])
    expect(groups.map((g) => g[0].name)).toEqual(['Trip planning', 'Launch'])
  })
})
