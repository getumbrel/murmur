import { afterEach, expect, it, vi } from 'vitest'
import { questionTag } from '@shared/live.ts'
import { readSelection } from './native-selection'

afterEach(() => vi.unstubAllGlobals())

it('never borrows a number, destination or decision', async () => {
  const target = { tag: 'murmur:chat:c', hermes: 'one' }
  const ask = { key: 'k', words: 'Open' }
  const live = { state: 'asking', rev: 1, q: questionTag('k'), detail: { v: 1, ask } }
  const read = vi.fn()
  vi.stubGlobal('fetch', read)
  expect(await readSelection({ tag: target.tag })).toBeUndefined()
  expect(read).not.toHaveBeenCalled()
  for (const value of [
    {}, { live, ...target, hermes: 'two' }, { live, ...target, tag: 'murmur:chat:d' },
    ...[{ rev: undefined }, { rev: 0 }, { rev: 1.5 }, { q: undefined }, { q: questionTag('other') },
      { detail: { v: 1, ask: { ...ask, answers: ['once'] } } }].map((change) => ({ ...target, live: { ...live, ...change } })),
  ]) {
    read.mockResolvedValueOnce(Response.json(value))
    expect(await readSelection(target)).toBeUndefined()
  }
  read.mockResolvedValueOnce(Response.json({ ...target, live }))
  expect(await readSelection(target)).toEqual({ ...target, live })
})
