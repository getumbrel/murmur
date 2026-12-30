import { describe, expect, it } from 'vitest'
import { looksLikeAddress, matrixLink, normalizeAddress, statusFrom } from './matrix'

describe('Matrix status', () => {
  it('says where it stands in words', () => {
    expect(statusFrom({ state: 'disabled' })).toEqual({ state: 'off' })
    expect(statusFrom({ state: 'connected' })).toEqual({ state: 'connected' })
    expect(statusFrom({ state: 'retrying' })).toEqual({ state: 'starting' })
    expect(statusFrom({ state: 'unavailable' }).problem).toBe('Matrix can’t run on this Hermes.')
    expect(statusFrom({ state: 'gateway_stopped' }).problem).toBe('Messaging is switched off in Hermes.')
  })

  it('tells being signed out from Matrix not answering', () => {
    expect(statusFrom({ state: 'fatal', message: 'Invalid access token' })).toMatchObject({ state: 'problem', signedOut: true })
    expect(statusFrom({ state: 'fatal', message: 'Cannot connect to host' })).toEqual({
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
