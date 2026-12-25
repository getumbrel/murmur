import { describe, expect, it, vi } from 'vitest'
import './fake-hermes'
import { WireError, type GatewayWire } from '@shared/chat-wire.ts'

// Continue in a new chat where the gateway keeps the chats: Hermes cuts the chat itself, keeping
// its own model and thinking. While a turn runs it won't, so the chat is copied.

const { branchChat, ContinueError } = await import('./chats')

const wire = (branch: GatewayWire['branch']) => ({ branch }) as unknown as GatewayWire

describe('carrying a chat on, where Hermes cuts it', () => {
  it('cuts after the reply, in the chat as this connection has it open', async () => {
    const branch = vi.fn(async () => ({ branched_session_id: 'local-copy' }))
    const made = await branchChat(wire(branch), 'local-chat', 42, 'Trip plans')
    expect(branch).toHaveBeenCalledWith('local-chat', undefined, 42)
    expect(made).toMatchObject({ id: 'local-copy', from: 'Trip plans', at: expect.any(Number) })
  })

  it('leaves it to a copy while a turn runs in the chat', async () => {
    const busy = new WireError('session_busy', 4009, 'session_busy')
    expect(await branchChat(wire(async () => Promise.reject(busy)), 'local-chat', 42, '')).toBeUndefined()
  })

  it('says a reply Hermes no longer has can’t be carried on from', async () => {
    const gone = new WireError('invalid_params', 4000, 'invalid_params')
    await expect(branchChat(wire(async () => Promise.reject(gone)), 'local-chat', 42, '')).rejects.toMatchObject({ why: 'summarized' })
    await expect(branchChat(wire(async () => ({})), 'local-chat', 42, '')).rejects.toBeInstanceOf(ContinueError)
  })
})
