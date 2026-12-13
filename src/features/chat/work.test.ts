import { expect, it } from 'vitest'
import { stepsIn, type Row } from '@/state/chats'
import { summary, type ToolItem } from './work'
import { toolWords } from './work-line'

const write = (name: string, status: ToolItem['status'] = 'error'): ToolItem =>
  ({ kind: 'tool', id: name, name: 'write_file', label: 'Writing ' + name, status, startedAt: 0 })

it('counts only the changes that went through', () => {
  const first = write('apple.md')
  const next = write('blue.md')
  expect(summary([first, next])).toBe('Couldn’t save either file')
  expect(summary([first, write('blue.md', 'done')])).toBe('Saved 1 file · 1 failed')
  expect(summary([first])).toBe('Couldn’t save apple.md')
  expect(toolWords(next)).toBe('Couldn’t save blue.md')
  expect(summary([first, write('blue.md', 'running')])).toBe('Writing blue.md')
  expect(summary([first, { ...next, name: 'web_search', status: 'done' }])).toBe('Searched the web · 1 failed')
})

it('still reports both failures when the saved steps come back', () => {
  const rows = ['apple.md', 'blue.md'].flatMap((id): Row[] => [
    { role: 'assistant', tool_calls: [{ id, function: { name: 'write_file', arguments: JSON.stringify({ path: '/tmp/' + id }) } }] },
    { role: 'tool', tool_call_id: id, content: '{"error": "Write denied"}' },
  ])
  expect(summary(stepsIn(rows))).toBe('Couldn’t save either file')
})

it('only folds the service’s own report alongside the corresponding failed steps', async () => {
  const { verification, problemFor } = await import('./file-problem')
  const text = 'My answer.\n\n⚠️ File-mutation verifier: 1 file edit(s) FAILED this turn despite any wording above.\n  • apple.md — [write_file] Write denied: outside folder'
  const reply = { kind: 'assistant', id: 'reply', at: 20, text, streaming: false } as const
  const line = verification(text, [write('apple.md'), reply])?.lines[0]
  expect(problemFor(line)).toBe('Your agent can’t save files in that folder. Try another folder.')
  expect(verification(text, [write('apple.md'), reply])?.words).toBe('My answer.')
  expect(verification(text, [write('apple.md', 'done'), reply])).toBeUndefined()
  expect(verification(text + '\nOther words', [write('apple.md'), reply])).toBeUndefined()
})
