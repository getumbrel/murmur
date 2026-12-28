import { describe, expect, it } from 'vitest'
import { leftByUndo } from './undone.ts'

// A chat as Hermes gives it once it has summarized some of it: each message with whether the agent still
// reads it (`active`), and whether the summary took its place (`compacted`).

const READ = { active: true, compacted: false }
const ASIDE = { active: false, compacted: true }
const you = (content: string, how = READ) => ({ role: 'user', content, ...how })
const reply = (content: string, how = READ) => ({ role: 'assistant', content, finish_reason: 'stop', ...how })
const step = (id: string, how = READ) => [
  { role: 'assistant', content: '', finish_reason: 'tool_calls', tool_calls: [{ id }], ...how },
  { role: 'tool', content: '{"output": ""}', tool_call_id: id, ...how },
]
const SUMMARY = { role: 'user', display_kind: 'hidden', content: '[CONTEXT COMPACTION — REFERENCE ONLY]\n\n## Goal\nA trip', _compressed_summary: true, ...READ }

const HELLO = [you('Hello'), reply('Hi')]
const left = (rows: Parameters<typeof leftByUndo>[0], whole = true) => [...leftByUndo(rows, whole)].map((r) => rows.indexOf(r))

describe('what Undo leaves behind', () => {
  it('is the first steps of the reply it took back', () => {
    expect(left([...HELLO, ...step('a', ASIDE), ...step('b', ASIDE), SUMMARY])).toEqual([2, 3, 4, 5])
    // Your next message isn’t what they were for.
    expect(left([...HELLO, ...step('a', ASIDE), SUMMARY, you('Thanks'), ...step('b'), reply('Any time')])).toEqual([2, 3])
    // Nor is there one when it was the chat’s first.
    expect(left([...step('a', ASIDE), SUMMARY])).toEqual([0, 1])
  })

  it('is no part of a reply that’s still there', () => {
    expect(left([...HELLO, you('Plan a trip', ASIDE), ...step('a', ASIDE), SUMMARY, ...step('b'), reply('Here it is')])).toEqual([])
    // Not even after words the agent went on from.
    const more = { role: 'assistant', content: 'All booked.', finish_reason: 'verification_required', ...ASIDE }
    expect(left([...HELLO, you('Plan a trip', ASIDE), ...step('a', ASIDE), more, ...step('b', ASIDE), SUMMARY, reply('Here it is')])).toEqual([])
    // One you stopped has ended, too: the next begins with your next message.
    const stopped = { role: 'assistant', content: 'Operation interrupted', finish_reason: 'interrupted', ...ASIDE }
    expect(left([you('Plan a trip', ASIDE), ...step('a', ASIDE), stopped, ...step('b', ASIDE), SUMMARY])).toEqual([4, 5])
  })

  it('is no part of what the agent did when Hermes woke it', () => {
    const wake = { role: 'user', display_kind: 'process_complete', content: '[IMPORTANT: Background process proc_1 completed]', ...ASIDE }
    expect(left([...HELLO, wake, ...step('a', ASIDE), SUMMARY, reply('It’s done')])).toEqual([])
  })

  it('isn’t told where the chat goes further back than these messages', () => {
    const rows = [...step('a', ASIDE), SUMMARY, reply('Here it is'), ...step('b', ASIDE)]
    expect(left(rows, false)).toEqual([4, 5])
    expect(left([SUMMARY, ...step('a', ASIDE), reply('Here it is')])).toEqual([])
  })

  it('reads Hermes’s flags however it gives them, and an older one that has none', () => {
    for (const how of [{ active: 0, compacted: 1 }, { active: '0', compacted: '1' }])
      expect(left([...HELLO, ...step('a', how as never)])).toEqual([2, 3])
    expect(left([...HELLO, ...step('a', {} as never)])).toEqual([])
  })
})
