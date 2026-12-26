import { describe, expect, it } from 'vitest'
import { troubleOf } from '@/state/connection'
import { isUmbrelHermes, outOfReach, troubleLine } from './describe'

describe('what a server needs on Home and in a chat', () => {
  it('only gives Umbrel advice for its exact host', () => {
    expect(isUmbrelHermes({ url: 'http://hermes-agent_web_1:9120/path' })).toBe(true)
    for (const url of ['http://hermes-agent_web_10:9120', 'http://hermes-agent_web_1.test', 'http://other.hermes-agent_web_1', 'hermes-agent_web_1'])
      expect(isUmbrelHermes({ url })).toBe(false)
  })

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

describe('what to check when a server is out of reach', () => {
  const studio = { id: 'studio', url: 'http://studio.local:9119', status: 'unreachable' } as const

  it('is whether it’s running, by the name it’s known by', () => {
    expect(outOfReach(studio)).toEqual(['Can’t reach Hermes', 'Make sure Hermes is running. Murmur keeps trying.'])
    expect(outOfReach(studio, 'Studio')).toEqual(['Can’t reach Studio', 'Make sure it is running. Murmur keeps trying.'])
    expect(outOfReach()).toEqual(['Can’t reach Hermes', 'Make sure Hermes is running. Murmur keeps trying.'])
  })

  it('is its name when that can’t be looked up, as it may well be running', () => {
    const lost = { id: 'vps', url: 'https://hermes.tail1234.ts.net', status: 'unreachable', nameNotFound: true } as const
    const body = 'Murmur can’t find “hermes.tail1234.ts.net” right now. It keeps trying.'
    expect(outOfReach(lost)).toEqual(['Can’t reach Hermes', body])
    expect(outOfReach(lost, 'VPS')).toEqual(['Can’t reach VPS', body])
  })

  it.each(['studio.local', 'hermes'])('is that it’s on when only it answers for its name: %s', (name) => {
    expect(outOfReach({ ...studio, url: `http://${name}:9119`, nameNotFound: true })).toEqual([
      'Can’t reach Hermes',
      `Murmur can’t find “${name}” right now. Make sure it’s on.`,
    ])
  })

  it('is the Umbrel’s login when that’s what answers', () => {
    const umbrel = { id: 'umbrel', url: 'http://umbrel.local:18790', status: 'unreachable', umbrelLogin: true } as const
    const body = 'Your Umbrel asks for its login first. Update the Hermes Agent app on it to let Murmur in.'
    expect(outOfReach(umbrel)).toEqual(['Can’t reach Hermes', body])
    expect(outOfReach(umbrel, 'umbrel.local')).toEqual(['Can’t reach umbrel.local', body])
  })

  it('is the app or Murmur itself for the ones they run, never a container’s name', () => {
    expect(outOfReach({ url: 'http://hermes-agent_web_1:9120', nameNotFound: true })).toEqual([
      'Can’t reach Hermes',
      'Make sure the Hermes Agent app is running on your Umbrel.',
    ])
    expect(outOfReach({ id: 'builtin', url: 'http://hermes:9119', nameNotFound: true })).toEqual([
      'Murmur’s built-in Hermes isn’t responding',
      'Try restarting Murmur.',
    ])
  })
})
