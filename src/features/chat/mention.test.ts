import { describe, expect, it, vi } from 'vitest'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Agent } from '@/state/agents'

// @names in a group's messages. By the time they're shown, Hermes's handles
// are already names, so a name in there means a member of that group: a
// guest from another server too, though it isn't one of your agents.

vi.mock('@/state/agents', () => ({ useAgents: () => ({ data: agents }) }))
vi.mock('./mention-card', () => ({ MentionCard: () => null }))

// Your main agent, renamed: Hermes still calls it "@hermes".
const agents = [{ id: 'default', name: 'Nico', hue: 278, isDefault: true }] as Agent[]

const { MentionText, MentionsProvider } = await import('./mention')

// The group's own: Nico, and another server's main agent, never renamed, so still "Hermes".
const members = [
  { id: 'default', handle: 'hermes', name: 'Nico', hue: 278 },
  { id: 'inst-b/default', handle: 'hermes-b', name: 'Hermes', hue: 82, still: true },
]
const show = (text: string, own = members) =>
  renderToStaticMarkup(h(MentionsProvider, { members: own, children: h(MentionText, { text }) }))

describe('an @name in a group', () => {
  it('is the guest it names, in its own colour, with nothing of it to open', () => {
    const html = show('@Hermes, can you check?')
    expect(html).toContain('@Hermes')
    expect(html).not.toContain('@Nico')
    expect(html).toMatch(/<span class="mention hue-scope" style="--hue:82">@Hermes<\/span>/)
  })

  it('is a chip for a guest your agents don’t share a name with', () => {
    const alice = { id: 'inst-b/alice', handle: 'alice', name: 'Alice', hue: 338, still: true }
    expect(show('Thanks @Alice', [members[0], alice])).toMatch(/style="--hue:338">@Alice<\/span>/)
  })

  it('still opens your own agent', () => {
    expect(show('@Nico, over to you')).toMatch(/role="button"[^>]*style="--hue:278">@Nico<\/span>/)
  })

  it('outside a group, is your agents as ever', () => {
    const html = renderToStaticMarkup(h(MentionsProvider, { children: h(MentionText, { text: '@hermes, hi' }) }))
    expect(html).toMatch(/role="button"[^>]*style="--hue:278">@Nico<\/span>/)
  })
})
