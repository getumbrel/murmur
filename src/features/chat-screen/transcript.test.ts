import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@/features/chat/types'
import { fileName, transcript } from './transcript'

describe('a chat as text', () => {
  it('says what was asked for, and quotes only a command', () => {
    const asked = (more: Partial<Extract<ChatItem, { kind: 'approval' }>>): ChatItem => ({
      kind: 'approval', id: 'a', requestId: 'r', title: 'Atlas wants to run a command', choices: [], status: 'approved', ...more,
    })
    const text = transcript(
      [
        asked({ command: 'cd ~/site\nnpm run build' }),
        asked({ title: 'Atlas wants to use its browser', command: 'johnlewis.com', prose: true, status: 'denied' }),
        asked({ title: 'Send this email to Sam?', command: 'Lunch on Friday', prose: true }),
        asked({ title: 'Atlas wants to edit SSH settings', command: '~/.ssh/config', prose: true }),
      ],
      { agent: 'Atlas' },
    )
    expect(text).toContain('Asked to run `cd ~/site` (allowed)')
    expect(text).toContain('Asked: Atlas wants to use its browser (not allowed)')
    expect(text).toContain('Asked: Send this email to Sam? (allowed)')
    expect(text).toContain('Asked: Atlas wants to edit SSH settings (allowed)')
  })
})

it('says what was on a plugin’s card, never the line that placed it', () => {
  const line = '::richui{id="ru-1"}'
  const step = { kind: 'tool', id: 't', name: 'present', label: 'Making a card', status: 'done', startedAt: 0, card: { line, words: 'Groceries $412' } } as ChatItem
  const reply = { kind: 'assistant', id: 'a', text: `Here’s December: ${line}\n\n::blocks{id="2"}`, streaming: false, at: 0 } as ChatItem
  expect(transcript([step, reply], { agent: 'Atlas' })).toContain('**Atlas**\n- Making a card\n\nHere’s December:\n\nGroceries $412\n')
})

describe("a chat's file name", () => {
  it('is what the chat is called', () => {
    expect(fileName('Lisbon in May')).toBe('Lisbon in May.md')
  })

  it('leaves out what a file name cannot hold', () => {
    expect(fileName('Rent: split 50/50? "Yes"')).toBe('Rent split 50 50 Yes.md')
    expect(fileName('..hidden.')).toBe('hidden.md')
    expect(fileName('a\tb\nc')).toBe('a b c.md')
  })

  it('is cut at a word when it runs long', () => {
    const name = fileName('word '.repeat(40))
    expect(name.length).toBeLessThanOrEqual(83)
    expect(name).toMatch(/word\.md$/)
  })

  it('still has a name when the title leaves nothing', () => {
    expect(fileName('???')).toBe('Chat.md')
  })
})
