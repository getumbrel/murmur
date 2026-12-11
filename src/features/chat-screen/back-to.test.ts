import { describe, expect, it } from 'vitest'
import { backTo } from './back-to'

describe('what a way back calls where it goes', () => {
  it('calls Home by its title, from every screen', () => {
    expect(backTo('/')).toBe('Murmur')
    expect(backTo('/', 'Wren')).toBe('Murmur')
  })

  it('names an agent’s page by the agent, and its chats and its work as theirs', () => {
    expect(backTo('/agent/wren', 'Wren')).toBe('Wren')
    expect(backTo('/chats/wren', 'Wren')).toBe('Wren’s chats')
    expect(backTo('/made/wren', 'Wren')).toBe('Made by Wren')
  })

  it('names All agents and a chat as what they are', () => {
    expect(backTo('/agents', 'Wren')).toBe('Agents')
    expect(backTo('/chat/wren/abc', 'Wren')).toBe('the chat')
    expect(backTo('/chat/wren')).toBe('the chat')
  })

  it('says nothing while the agent isn’t known, or of a place it doesn’t know', () => {
    expect(backTo('/agent/wren')).toBeUndefined()
    expect(backTo('/somewhere', 'Wren')).toBeUndefined()
  })
})
