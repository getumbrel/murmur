import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Thread } from './thread'
import type { ChatItem } from './types'

vi.mock('@novnc/novnc', () => ({ default: class {} }))
vi.mock('@/lib/transitions', () => ({}))
vi.mock('@/state/agents', () => ({ useAgents: () => ({ data: [] }) }))
vi.mock('./message-menu', () => ({ MessageMenu: () => null, useLongPress: () => ({}) }))
vi.mock('./quote', async (original) => ({ ...await original<typeof import('./quote')>(), ReplyPill: () => null }))
vi.mock('./lazy-markdown', () => ({ Markdown: ({ text }: { text: string }) => text }))

it('lets each message choose its direction independently of the page and the waiting caption', () => {
  const html = renderToStaticMarkup(h('div', { dir: 'rtl' }, h(Thread, {
    items: [
      { kind: 'user', id: 'question', text: 'Can we walk?', at: 1 },
      { kind: 'assistant', id: 'answer', text: 'From there.', streaming: false, at: 2 },
      { kind: 'next', id: 'waiting', text: '> From there.\n\nمتى؟', at: 3 },
    ],
    busy: false, onWaiting: vi.fn(), onAnswer: vi.fn(), onApprove: vi.fn(),
  })))
  expect(html).toMatch(/<div[^>]*dir="auto"[^>]*><span[^>]*>Can we walk\?/)
  expect(html).toMatch(/<div[^>]*dir="auto"[^>]*><div class="[^"]*">From there\./)
  expect(html).toMatch(/<button[^>]*dir="auto"[^>]*>.*<span dir="auto"[^>]*>From there\.<\/span><\/span>متى؟<\/button>/)
})

describe('an agent with nothing to say', () => {
  const you: ChatItem = { kind: 'user', id: 'you', text: 'Thanks!', at: 1 }
  const step: ChatItem = { kind: 'tool', id: 'step', name: 'terminal', label: 'Checked the log', status: 'done', startedAt: 2, endedAt: 3 }
  const says = (text: string, streaming = false): ChatItem => ({ kind: 'assistant', id: 'reply', text, streaming, at: 4 })
  const drawn = (items: ChatItem[], busy = false) =>
    renderToStaticMarkup(h(Thread, { items, busy, onAnswer: vi.fn(), onApprove: vi.fn() }))
  /** Its words, as you'd read them. */
  const read = (items: ChatItem[], busy = false) =>
    drawn(items, busy).replace(/<time.*?<\/time>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

  it('says so in a line, never its marker, with nothing to copy', () => {
    for (const marker of ['[SILENT]', 'NO_REPLY']) {
      expect(read([you, says(marker)])).toBe('Thanks! Nothing to add.')
      expect(drawn([you, says(marker)])).not.toContain('data-reply')
    }
    expect(read([you, step, says('[SILENT]')])).toMatch(/^Thanks! .+ Nothing to add\.$/)
  })

  it('is still at work while its marker is being written', () => {
    expect(read([you, says('[SIL', true)], true)).toBe(read([you], true))
    expect(read([you, step, says('NO_RE', true)], true)).toBe(read([you, step], true))
    // (A word or two into an answer, it's plainly one.)
    expect(read([you, says('Not yet', true)], true)).toBe('Thanks! Not yet')
  })

  it('needs no line where something else woke it: what did is there to see', () => {
    const wake: ChatItem = { kind: 'wake', id: 'wake', reason: 'command', at: 2 }
    expect(read([you, says('Welcome!'), wake, says('[SILENT]')])).toBe(read([you, says('Welcome!'), wake]))
  })

  it('has said it all when words came first, or a picture', () => {
    for (const text of ['Sam can make it on Friday.', 'MEDIA:/opt/data/chart.png']) {
      const answer: ChatItem = { kind: 'assistant', id: 'answer', text, streaming: false, at: 2 }
      expect(read([you, answer, step, says('[SILENT]')]), text).not.toContain('Nothing to add')
    }
    expect(read([you, says('Sam can make it on Friday.\n\nNO_REPLY')])).toBe('Thanks! Sam can make it on Friday.')
    expect(read([you, says('No reply.')])).toBe('Thanks! No reply.')
  })
})
