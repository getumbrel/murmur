import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { Thread } from './thread'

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
