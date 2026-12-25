import { expect, it } from 'vitest'
import { hash, longHash, seeded } from './hash.ts'
import { hueFor } from './hues.ts'

// Agents' faces and colours come from these, and the names of pictures already
// kept: an agent must look today as it did yesterday, on every device.
it('gives the same as ever', () => {
  expect(hash('default')).toBe(2470140894)
  expect(longHash('/tmp/cat.png')).toEqual([2533987914, 2745549544])
  const next = seeded(hash('default'))
  expect([next(), next(), next()]).toEqual([0.146438640775159, 0.953475056681782, 0.5787426340393722])
  expect(['default', 'juniper', 'sage'].map(hueFor)).toEqual([338, 160, 308])
})
