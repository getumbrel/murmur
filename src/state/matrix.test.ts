import { describe, expect, it } from 'vitest'
import { looksLikeAddress, matrixLink, normalizeAddress, statusFrom } from './matrix'

const platform = (state: string | null, extra: Record<string, unknown> = {}) => ({
  id: 'matrix',
  enabled: true,
  configured: true,
  gateway_running: true,
  state,
  ...extra,
})

describe('Matrix status', () => {
  it('says where it stands in words', () => {
    expect(statusFrom(undefined)).toEqual({ state: 'off' })
    expect(statusFrom({ ...platform('disabled'), enabled: false })).toEqual({ state: 'off' })
    expect(statusFrom(platform('connected'))).toEqual({ state: 'connected' })
    expect(statusFrom(platform('retrying'))).toEqual({ state: 'starting' })
    expect(statusFrom(platform(null))).toEqual({ state: 'starting' })
    expect(statusFrom(platform('unavailable')).problem).toBe('Matrix can’t run on this Hermes.')
    expect(statusFrom(platform('gateway_stopped')).problem).toBe('Messaging is switched off in Hermes.')
  })

  it('tells being signed out from Matrix not answering', () => {
    expect(statusFrom(platform('fatal', { error_code: 'M_UNKNOWN_TOKEN', error_message: 'Invalid access token' }))).toMatchObject({
      state: 'problem',
      signedOut: true,
    })
    expect(statusFrom(platform('fatal', { error_message: 'Cannot connect to host' }))).toEqual({
      state: 'problem',
      problem: 'Matrix isn’t answering right now.',
    })
  })
})

describe('Matrix addresses and links', () => {
  it('takes an address however it was typed', () => {
    expect(normalizeAddress(' Atlas:matrix.org ')).toBe('@atlas:matrix.org')
    expect(looksLikeAddress('atlas:matrix.org')).toBe(true)
    expect(looksLikeAddress('@atlas')).toBe(false)
    expect(looksLikeAddress('atlas@matrix.org')).toBe(false)
  })

  it('links people and rooms so any Matrix app can open them', () => {
    expect(matrixLink('@atlas:matrix.org')).toBe('https://matrix.to/#/@atlas:matrix.org')
    expect(matrixLink('!abc', '@atlas:matrix.org')).toBe('https://matrix.to/#/!abc?via=matrix.org')
  })
})
