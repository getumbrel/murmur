import { expect, it } from 'vitest'
import { asksIn } from './message.ts'
import { changeNote, firstMessage, newNotes, notedBy, projectNews, readNotes, roomContext, toldBy, toldNotSaid, toSend } from './projects.ts'
import { along } from './routines.ts'

const place = { name: 'Kitchen', folder: '/data/projects/kitchen', mates: [{ id: 'default', name: 'Hermes', role: '' }] }
const file = changeNote(newNotes(place.name, ['Budget is $18,000', 'Done by May']), 'how', { now: 'Keep it short' })

it('reads back the notes it wrote', () => {
  expect(readNotes(file)).toEqual({ know: ['Budget is $18,000', 'Done by May'], how: ['Keep it short'] })
})

it('changes one note and leaves every other line alone', () => {
  const added = changeNote(file, 'know', { now: 'Oven is\n60 cm wide' })
  expect(readNotes(added).know).toEqual(['Budget is $18,000', 'Done by May', 'Oven is 60 cm wide'])
  const changed = changeNote(added, 'know', { was: 'Done by May', now: 'Done by June' })
  expect(readNotes(changed).know[1]).toBe('Done by June')
  // One that was changed elsewhere meanwhile: what's written here isn't lost.
  expect(readNotes(changeNote(changed, 'know', { was: 'Done by May', now: 'Done by July' })).know).toContain('Done by July')
  expect(changeNote(changeNote(changed, 'know', { was: 'Done by June', now: 'Done by May' }), 'know', { was: 'Oven is 60 cm wide' })).toBe(file)
})

it('adds to a file someone else began, leaving theirs as it is', () => {
  const theirs = '# My rules\n\n- Never touch main\n\n## What we know\n### Plumbing\n* It leaks'
  expect(readNotes(theirs)).toEqual({ know: ['It leaks'], how: [] })
  const added = changeNote(theirs, 'how', { now: 'Keep it short' })
  expect(added.startsWith(theirs)).toBe(true)
  expect(readNotes(added)).toEqual({ know: ['It leaks'], how: ['Keep it short'] })
})

it('knows from a message what the agent was told with it', () => {
  const told = { project: 'p_1a2b', notes: 1700000000123, chats: 1700000000456, mates: 'default' }
  const sent = `Which oven?${along({ found: [], more: projectNews(place, { notes: file, how: true, elsewhere: [{ title: 'Ovens', text: 'The Neff fits.' }], told }) })}`
  expect(sent).toContain('- Done by May')
  expect(sent).toContain('The Neff fits.')
  expect(toldBy(sent)).toEqual(told)
  expect(toldBy('Which oven?')).toBeUndefined()
  expect(projectNews(place, { how: false, elsewhere: [], told })).toEqual([])
})

it('says which words of a message are yours: none, when an agent started the chat with it', () => {
  const ask = 'Remind me at 19:00 to take out the trash'
  const text = `${ask}\n\n${along({ found: [], note: true })}`
  expect(toSend(text)).toEqual({ text, words: ask })
  const brief = firstMessage({ title: 'Bins', brief: ask }, { ...place, project: 'p_1a2b', mates: ['default'] }, file, { agent: 'default', chat: 'c1' }, true)
  expect(toSend(brief)).toEqual({ text: brief })
})

it('tells what Murmur said to the agent from what was said in the chat', () => {
  expect(toldNotSaid('...a room, planning a >>>trip<<<, starting a business), offer once to...')).toBe(true)
  expect(toldNotSaid('Done by May\n\n--- From Murmur ---\n\n- The >>>oven<<< is 60 cm')).toBe(true)
  expect(toldNotSaid('Plan a >>>trip<<<\n\n--- From Murmur ---\n\nIf this chat')).toBe(false)
  expect(toldNotSaid('We’re planning a >>>trip<<<, starting in Lisbon')).toBe(false)
  expect(toldNotSaid('...This chat is in Murmur. A >>>routine<<< you schedule from it with...')).toBe(true)
  expect(toldNotSaid('...Show such things here in Markdown (a >>>table<<<, a list), or as...')).toBe(true)
  // Another message of yours can be under it, and one of theirs, and another note.
  expect(toldNotSaid('- The oven is 60 cm\n--- End from Murmur ---\n\nAnd the >>>hob<<<?')).toBe(false)
  expect(toldNotSaid('--- From Murmur ---\n- The oven is 60 cm\n--- End from Murmur ---\n\nAnd the >>>hob<<<?\n\n--- From Murmur ---')).toBe(false)
  expect(toldNotSaid('...the >>>oven<<< is 60 cm\n--- End from Murmur ---\n\nAnd the hob?')).toBe(true)
  expect(toldNotSaid('The oven is 60 cm\n--- >>>End<<< from Murmur ---')).toBe(true)
})

it('hears an ask with inches in it, however long the brief', () => {
  const brief = `Ovens for a 24" gap. ${'More to go on. '.repeat(200)}`.trim()
  expect(asksIn(`On it.\n\n::chat{title="Ovens" brief="${brief}"}`)).toEqual([{ title: 'Ovens', brief }])
})

it('says what the agent has just noted', () => {
  const path = `${place.folder}/PROJECT-NOTES.md`
  expect(notedBy('patch', { path, old_string: '- Done by May', new_string: '- Done by May\n- Oven is 60 cm wide' })).toEqual({ path, added: ['Oven is 60 cm wide'] })
  expect(notedBy('patch', { path, old_string: '- Done by May\n', new_string: '' })?.added).toEqual([])
  const diff = '*** Begin Patch\n*** Update File: PROJECT-NOTES.md\n@@\n - Done by May\n+- Oven is 60 cm wide\n*** End Patch'
  expect(notedBy('patch', { mode: 'patch', patch: diff })).toEqual({ path: 'PROJECT-NOTES.md', added: ['Oven is 60 cm wide'] })
  expect(notedBy('patch', { path: '/data/todo.md', old_string: '', new_string: '- x' })).toBeUndefined()
})

it('gives a group as many of the notes as it has room for, the newest of them', () => {
  const { notes, purpose } = roomContext({ ...place, about: 'Done by May' }, { know: Array.from({ length: 200 }, (_, i) => `Fact ${i} é`.repeat(3)), how: [] })
  expect(new TextEncoder().encode(notes).length).toBeLessThanOrEqual(3500)
  expect(notes).toContain('Fact 199')
  expect(purpose).toContain('“Kitchen” (Done by May)')
  expect(purpose.length).toBeLessThanOrEqual(500)
})
