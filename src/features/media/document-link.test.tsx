import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { MediaProvider } from './context'
import { delivered, DocumentLink } from './document-link'

it('opens a chat document here and leaves app routes and websites alone', () => {
  vi.stubGlobal('location', new URL('https://murmur.example/chat/default/one'))
  try {
    const link = (href: string) => renderToStaticMarkup(
      <MediaProvider value={{ profile: 'default', sessionId: 'one' }}>
        <DocumentLink href={href}>Agenda</DocumentLink>
      </MediaProvider>,
    )
    expect(link('/opt/data/home/plan.md')).not.toContain('target="_blank"')
    expect(link('/chat/default/notes.md')).toContain('target="_blank"')
    expect(link('https://example.com/plan.md')).toContain('target="_blank"')
  } finally {
    vi.unstubAllGlobals()
  }
})

it('accepts only the exact delivered file or a verified save in this conversation', () => {
  const path = '/home/notes.md'
  const write = { role: 'tool', tool_name: 'write_file', content: JSON.stringify({ verified: true, resolved_path: path }) }
  expect(delivered(path, [write])).toBe(true)
  expect(delivered(path, [{ ...write, content: JSON.stringify({ error: 'denied', resolved_path: path }) }])).toBe(false)
  expect(delivered(path, [{ ...write, tool_name: 'terminal' }])).toBe(false)
  expect(delivered('/other/notes.md', [write])).toBe(false)
  expect(delivered(path, [{ role: 'assistant', content: '[Notes](/home/notes.md)' }])).toBe(false)
  expect(delivered(path, [{ role: 'user', content: 'MEDIA:' + path }])).toBe(false)
  expect(delivered(path, [{ role: 'assistant', content: 'MEDIA:' + path }])).toBe(true)
  const unsafe = '/home/../private.md'
  expect(delivered(unsafe, [{ role: 'assistant', content: 'MEDIA:' + unsafe }])).toBe(false)
})
