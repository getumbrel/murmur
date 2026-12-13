import { expect, it } from 'vitest'
import { settledAt } from '@/state/status'
import { recentAgents, withReply } from './newest'

const agent = { id: 'basil', name: 'Basil', hue: 30, role: '', isDefault: false }
const chat = {
  id: 'lunch', profile: 'basil', title: 'Leek soup',
  items: [{ kind: 'assistant' as const, id: 'a', text: 'Ready.', at: 1000, streaming: false }],
}

it.each([301000, -301000])('a turn completing after a roster read wins regardless of server time %s', (at) => {
  const before = { ...agent, lastChat: { id: 'other', at, title: 'Breakfast' } }
  const other = { ...agent, id: 'wren' }
  const updated = withReply([before, other], chat, 5000)
  expect(updated[0].lastChat).toEqual({ id: 'lunch', title: 'Leek soup', at: 5000 })
  expect(updated[1]).toBe(other)
})

it.each(['[SILENT]', '---', ' '])('does not promote an empty reply (%s)', (text) => {
  const before = [agent]
  expect(withReply(before, { ...chat, items: [{ ...chat.items[0], text }] })).toBe(before)
})

it('keeps the main chat’s name', () => {
  const before = { ...agent, lastChat: { id: chat.id, at: 100, title: 'Main chat', main: true } }
  expect(withReply([before], chat, 5000)[0].lastChat).toEqual({ ...before.lastChat, at: 5000 })
})

it('orders Buddies by activity, with no special place for the main agent', () => {
  const main = { ...agent, id: 'default', isDefault: true, lastChat: { id: 'a', title: 'A', at: 1 } }
  const newer = { ...agent, lastChat: { id: 'b', title: 'B', at: 3 } }
  const middle = { ...main, id: 'wren', isDefault: false, lastChat: { id: 'c', title: 'C', at: 2 } }
  expect(recentAgents([main, newer, middle], [])).toEqual([newer, middle, main])
  settledAt('agent:default',1,false)
  const working = { ...main, lastChat: { ...main.lastChat, at: 4 } }
  expect(recentAgents([working, newer, middle], ['default'])).toEqual([newer, middle, working])
  expect(recentAgents([working, newer, middle], [])).toEqual([working, newer, middle])
})
