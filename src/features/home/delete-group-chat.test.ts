import { QueryClient } from '@tanstack/react-query'
import { beforeEach, expect, it, vi } from 'vitest'
import { deleteGroupChat } from './groups'

const state = vi.hoisted(() => ({ deleteGroup: vi.fn(async () => {}), passGroupPlace: vi.fn(async () => {}) }))
vi.mock('@/state/groups', () => ({ deleteGroup: state.deleteGroup }))
vi.mock('@/state/sections', () => ({ passGroupPlace: state.passGroupPlace }))

const qc = new QueryClient()
const chats = [{ id: 'newest', createdAt: 3 }, { id: 'middle', createdAt: 2 }, { id: 'first', createdAt: 1 }]
beforeEach(() => vi.clearAllMocks())

it('deletes one chat, and the group keeps its section by its first chat left', async () => {
  await deleteGroupChat(qc, 'first', chats)
  expect(state.deleteGroup.mock.calls).toEqual([['first']])
  expect(state.passGroupPlace).toHaveBeenCalledWith(qc, 'first', 'middle')
})

it('leaves the sections alone when the last chat goes, or it couldn’t be deleted', async () => {
  await deleteGroupChat(qc, 'first', [chats[2]])
  state.deleteGroup.mockRejectedValueOnce(new Error('no'))
  await expect(deleteGroupChat(qc, 'first', chats)).rejects.toThrow('no')
  expect(state.passGroupPlace).not.toHaveBeenCalled()
})
