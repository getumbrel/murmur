import { describe, expect, it, vi } from 'vitest'
import { agentLine, untilReply } from './agent-line'

const chat = { id: 'rent', title: 'Friendlier rent reminder' }
const said = { text: 'Here’s a warmer version: Hi everyone, a quick note about rent.', at: 5, by: 'agent' as const }

describe('what an agent’s row says under its name', () => {
  it('names the conversation, not the filler a reply opens with', () => {
    expect(agentLine({ chat, said })).toEqual({ kind: 'title', text: 'Friendlier rent reminder', key: 'title:rent' })
    expect(agentLine({ chat })).toMatchObject({ kind: 'title' })
  })

  it('says the last thing said when that’s the news', () => {
    expect(agentLine({ chat, said, news: true })).toEqual({ kind: 'said', text: said.text, key: 'said:5' })
    expect(agentLine({ chat, said: { ...said, text: 'Thanks!', by: 'you' }, news: true }).text).toBe('You: Thanks!')
  })

  it('keeps the name while the news is on its way, so the row changes once', () => {
    expect(agentLine({ chat, news: true })).toMatchObject({ kind: 'title', text: chat.title })
    expect(agentLine({ chat, news: true, said: { ...said, text: ' ' } })).toMatchObject({ kind: 'title' })
  })

  it('puts out of reach first, then waiting on you, then at work', () => {
    const all = { chat, said, news: true, unreachable: 'Can’t reach VPS', activity: 'Needs you', waiting: true }
    expect(agentLine(all)).toMatchObject({ kind: 'away', text: 'Can’t reach VPS' })
    expect(agentLine({ ...all, unreachable: undefined })).toMatchObject({ kind: 'waiting', text: 'Needs you' })
    expect(agentLine({ chat, said, news: true, activity: 'Searching the web' })).toMatchObject({ kind: 'working', text: 'Searching the web' })
  })

  it('goes on saying what it was doing for the moment a reply from elsewhere takes to arrive', () => {
    expect(agentLine({ chat, finishing: 'Writing' })).toMatchObject({ kind: 'working', text: 'Writing' })
  })

  it('says what it’s for where its chats are listed right under it', () => {
    expect(agentLine({ chat, said, news: true, expanded: true, role: 'Writes the newsletter' })).toMatchObject({ kind: 'role', text: 'Writes the newsletter' })
    expect(agentLine({ chat, expanded: true, isDefault: true })).toMatchObject({ kind: 'quiet', text: 'Your main agent' })
    expect(agentLine({ chat, expanded: true, finishing: 'Writing' })).toMatchObject({ kind: 'quiet', text: 'Your agent' })
    // What it's doing still comes first.
    expect(agentLine({ chat, expanded: true, activity: 'Thinking' })).toMatchObject({ kind: 'working' })
  })

  it('says what it’s for, or that there’s nothing yet, before a first chat', () => {
    expect(agentLine({ role: 'Plans trips' })).toMatchObject({ kind: 'quiet', text: 'Plans trips' })
    expect(agentLine({})).toMatchObject({ kind: 'quiet', text: 'No chats yet' })
  })
})

it('ends the working line on the alarm even when the clock is behind, and cancels it for new work', () => {
  vi.useFakeTimers()
  try {
    const clear = vi.fn()
    untilReply(clear)
    vi.setSystemTime(Date.now() - 1)
    vi.advanceTimersByTime(2000)
    expect(clear).toHaveBeenCalledTimes(1)
    const cancel = untilReply(clear)
    cancel()
    vi.advanceTimersByTime(2000)
    expect(clear).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})
