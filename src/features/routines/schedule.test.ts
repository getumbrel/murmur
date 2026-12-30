import { expect, it } from 'vitest'
import { momentOf } from './schedule'

it('puts a time an agent gives without a zone on the agent’s clock, summer and winter', () => {
  expect(new Date(momentOf('2026-12-30T19:00', 'Europe/Lisbon')).toISOString()).toBe('2026-12-30T19:00:00.000Z')
  expect(new Date(momentOf('2026-07-30T19:00', 'Europe/Lisbon')).toISOString()).toBe('2026-07-30T18:00:00.000Z')
  expect(new Date(momentOf('2026-12-30T19:00', 'America/New_York')).toISOString()).toBe('2026-12-31T00:00:00.000Z')
  // One that says its own is that.
  expect(new Date(momentOf('2026-12-30T18:00:00.000Z', 'America/New_York')).toISOString()).toBe('2026-12-30T18:00:00.000Z')
})
