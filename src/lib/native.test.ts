import { describe, expect, it } from 'vitest'
import { home, type MurmurNative } from './native'

const page = { protocol: 'http:', hostname: '127.0.0.1' }
const app = (address?: string) => ({ platform: 'ios', version: '1.0', haptic() {}, address }) as MurmurNative

describe('where Murmur is', () => {
  it('is the page’s own address in a browser', () => {
    expect(home({ protocol: 'http:', hostname: 'umbrel.local' }, undefined)).toEqual({ protocol: 'http:', hostname: 'umbrel.local' })
  })

  it('is the person’s Murmur in the iPhone app, where the page is local to the phone', () => {
    expect(home(page, app('http://umbrel.local:18793'))).toEqual({ protocol: 'http:', hostname: 'umbrel.local' })
    expect(home(page, app('https://murmur.example.com'))).toEqual({ protocol: 'https:', hostname: 'murmur.example.com' })
  })

  it('stays the page’s on a build of the app that doesn’t say, or says nonsense', () => {
    expect(home(page, app())).toEqual(page)
    expect(home(page, app('umbrel.local'))).toEqual(page)
  })
})
