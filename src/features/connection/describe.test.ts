import { describe, expect, it } from 'vitest'
import { troubleOf } from '@/state/connection'
import { troubleLine } from './describe'

describe('what a server needs on Home and in a chat', () => {
  it('asks for access to a private dashboard, and only for sign-in where it can help', () => {
    for (const status of ['needs-login', 'bad-login'] as const) {
      const trouble = troubleOf({ status, mode: 'token' })
      expect(trouble && troubleLine('Office Mac', trouble)).toBe('Murmur needs access to Office Mac')
      expect(troubleOf({ status, mode: 'password' })).toBe('sign-in')
      expect(troubleOf({ status, mode: 'sso' })).toBe('sign-in')
    }
    expect(troubleOf({ status: 'connected', mode: 'token' })).toBeUndefined()
    expect(troubleOf({ status: 'needs-login', mode: 'token', outdated: true })).toBe('outdated')
  })
})
