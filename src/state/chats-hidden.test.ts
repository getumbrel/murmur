import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { emit, history, resume } from './fake-hermes'
import type { ChatItem } from '@/features/chat/types'

// What Hermes keeps back, as a chat reads it back. A plugin can hold a reply's
// words until it has gone over them, and a wake can leave the agent with
// nothing to say: only the words stay out, and what the agent did shows as it
// did live. A turn Hermes muted showed nothing, and still doesn't.

const { getChat, openChat, wireChats } = await import('./chats')

type Row = Record<string, unknown> & { id: number; role: string }

const FOX = '/opt/data/cache/generated/fox.png'
const DREW = JSON.stringify({ success: true, image: FOX })

const user = (id: number, content: string, more = {}): Row => ({ id, role: 'user', content, timestamp: id, ...more })
const says = (id: number, content: string, more = {}): Row => ({ id, role: 'assistant', content, timestamp: id, ...more })
/** A step, with what the agent wrote beside it. */
const calls = (id: number, name: string, args: unknown, content = '', more = {}): Row =>
  says(id, content, { tool_calls: [{ id: `call_${id}`, function: { name, arguments: JSON.stringify(args) } }], ...more })
const result = (id: number, of: number, name: string, content: string, more = {}): Row => ({
  id,
  role: 'tool',
  tool_call_id: `call_${of}`,
  tool_name: name,
  content,
  timestamp: id,
  ...more,
})
const hidden = { display_kind: 'hidden' }

/** What the person sees: what was said, each step with how it went and its pictures, and the checklist. */
const seen = (items: ChatItem[]) =>
  items.map((i) => {
    if (i.kind === 'user' || i.kind === 'assistant') return `${i.kind}: ${i.text}`
    if (i.kind === 'tool') return [i.label, i.status, ...(i.media ?? [])].join(', ')
    if (i.kind === 'plan') return `checklist: ${i.todos.map((t) => `${t.content} ${t.status}`).join(', ')}`
    return i.kind === 'wake' ? `wake: ${i.reason}` : i.kind
  })
const opened = async (id: string, rows: Row[]) => {
  history(rows)
  await openChat(id, 'default')
  return seen(getChat(id)!.items)
}

beforeAll(() => wireChats())
beforeEach(() => void resume.mockResolvedValue({ session_id: 'rt', running: false }))

describe('a reply a plugin held until it had gone over it', () => {
  // Hermes hides each row where the agent wrote something beside its calls, and shows the reply rewritten.
  const drawing = [
    user(1, 'Draw a fox'),
    calls(2, 'image_generate', { prompt: 'a fox' }, 'Let me draw that.', { ...hidden, reasoning: 'Autumn would suit it.' }),
  ]

  it('keeps its steps and pictures, and leaves out what was written beside them', async () => {
    expect(await opened('held', [...drawing, result(3, 2, 'image_generate', DREW), says(4, 'Here it is.')])).toEqual([
      'user: Draw a fox',
      'thinking',
      `Making an image, done, ${FOX}`,
      'assistant: Here it is.',
    ])
  })

  it('keeps its checklist', async () => {
    const todos = [{ id: '1', content: 'Sketch', status: 'completed' }]
    expect(
      await opened('held-plan', [
        user(1, 'Draw a fox'),
        calls(2, 'todo_list', { todos }, 'First, a plan.', hidden),
        result(3, 2, 'todo_list', JSON.stringify({ todos, revision: 1 })),
        says(4, 'Here it is.'),
      ]),
    ).toEqual(['user: Draw a fox', 'checklist: Sketch completed', 'assistant: Here it is.'])
  })

  it('opened partway, goes on with the step it was on', async () => {
    resume.mockResolvedValue({ session_id: 'rt', running: true })
    expect(await opened('held-partway', drawing)).toEqual(['user: Draw a fox', 'thinking', 'Making an image, running'])
    emit('tool.complete', { tool_id: 'call_2', name: 'image_generate', args: { prompt: 'a fox' }, result: DREW })
    emit('message.complete', { text: 'Here it is.', status: 'complete' })
    expect(seen(getChat('held-partway')!.items)).toEqual([
      'user: Draw a fox',
      'thinking',
      `Making an image, done, ${FOX}`,
      'assistant: Here it is.',
    ])
  })
})

describe('a wake the agent had nothing to say about', () => {
  it('keeps what the agent did, and leaves out that it said nothing', async () => {
    const silent = { ...hidden, display_metadata: { settled_silence_turn: 'turn-1' } }
    expect(
      await opened('silent', [
        user(1, 'Tell me if the backup fails'),
        says(2, 'I will.'),
        user(3, '[IMPORTANT: Background process backup completed]', { display_kind: 'process_complete' }),
        calls(4, 'read_file', { path: '/opt/data/backup.log' }, '', silent),
        result(5, 4, 'read_file', '{"content": "ok"}'),
        says(6, '[SILENT]', silent),
      ]),
    ).toEqual(['user: Tell me if the backup fails', 'assistant: I will.', 'wake: command', expect.stringMatching(/, done$/)])
  })
})

describe('an answer Hermes takes for the agent saying nothing', () => {
  // Someone was waiting for it, so Hermes ends the turn with a warning in its place, but saves what the agent wrote.
  const WARNING = '⚠️ The model returned only a silence marker for a message that needed a reply. Try again or rephrase.'

  it.each(['No reply.', '[SILENT]'])('stays as it was written, as it is once the chat is opened again: %s', async (written) => {
    const asked = user(1, 'Did Sam write back?')
    expect(await opened(written, [asked])).toEqual(['user: Did Sam write back?'])
    emit('message.start')
    emit('message.delta', { text: `\n\n${written}` })
    emit('message.complete', { text: WARNING, status: 'complete' })
    const live = seen(getChat(written)!.items)
    expect(live).toEqual(['user: Did Sam write back?', `assistant: ${written}`])
    expect(await opened(`${written} again`, [asked, says(2, written)])).toEqual(live)
  })
})

describe('a turn Hermes muted', () => {
  it('shows nothing, as it did when it ran', async () => {
    // A warning of its own that the person has switched off: every row of it is hidden, and marked so.
    const muted = { ...hidden, display_metadata: { notification_category: 'diagnostic' } }
    expect(
      await opened('muted', [
        user(1, 'Hi'),
        says(2, 'Hello!'),
        user(3, '[Background process watch disabled]', muted),
        calls(4, 'terminal', { command: 'ps aux' }, 'Let me check.', muted),
        result(5, 4, 'terminal', '{"output": "", "exit_code": 0}', muted),
        says(6, 'Nothing to worry about.', muted),
      ]),
    ).toEqual(['user: Hi', 'assistant: Hello!'])
  })
})
