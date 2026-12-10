import { describe, expect, it } from 'vitest'
import { APP_FLOOR, APP_LATEST, olderThan } from './native-app.ts'

describe('which of two versions came first', () => {
  it('goes part by part, as numbers', () => {
    expect(olderThan('1.2.0', '1.10.0')).toBe(true)
    expect(olderThan('1.10.0', '1.2.0')).toBe(false)
    expect(olderThan('1.0', '1.0.1')).toBe(true)
    expect(olderThan('2.0.0', '2.0.0')).toBe(false)
  })
  it('never calls old what it can’t read: a build with no number, or none at all', () => {
    expect(olderThan('dev', '1.0.0')).toBe(false)
    expect(olderThan(undefined, '1.0.0')).toBe(false)
    expect(olderThan('1.0.0', 'soon')).toBe(false)
    expect(olderThan('-foo', '1.0.0')).toBe(false)
    expect(olderThan('+1', '1.0.0')).toBe(false)
    expect(olderThan('1..0', '2.0.0')).toBe(false)
    expect(olderThan('1. 2.0', '2.0.0')).toBe(false)
    expect(olderThan('', '1.0.0')).toBe(false)
  })
  it('reads past what follows a dash or plus', () => {
    expect(olderThan('1.0.0-beta.2', '1.0.1')).toBe(true)
    expect(olderThan('0.19.0+1', '0.20.0')).toBe(true)
    expect(olderThan('0.20.0+5', '0.19.0')).toBe(false)
    expect(olderThan('0.19.0+1', '0.19.0+2')).toBe(false)
  })
  it('never asks for an app newer than the newest there is', () => {
    expect(olderThan(APP_LATEST, APP_FLOOR)).toBe(false)
  })
})
