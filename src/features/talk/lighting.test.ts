// The moments the stage lit each word before the phone followed along.
import { expect, it } from 'vitest'
import { lighting } from './spoken'

it('keeps the light just ahead of the voice, including pauses and the quiet end of the clip', () => {
  // We (4), go, (8), now! (12), 42 (4), 👋 (2). Thirty beats across 96% of ten seconds.
  const { words, litAt } = lighting('  We  go,\nnow! 42 👋 ', 10)
  expect(words).toEqual(['We', 'go,', 'now!', '42', '👋'])
  expect(litAt(0).count).toBe(1)
  for (const [i, start] of [1.24, 3.8, 7.64, 8.92].entries()) {
    expect(litAt(start - 0.001).count).toBe(i + 1)
    expect(litAt(start + 0.001).count).toBe(i + 2)
  }
  expect(litAt(10).count).toBe(5)
})

it('lights every word as it arrives on a live voice', () => {
  expect(lighting('', 0).litAt(0).count).toBe(0)
  expect(lighting('A little more', 0).litAt(0).count).toBe(3)
})
