import { describe, expect, it } from 'vitest'
import { codeHeld, codeLands, framed, fromScan, homeFor, isCode, looked, looksNow, scanFrom, screenOf, sendCode, startOf, tidyAddress } from './flow'
import type { Found, RelayState } from './relay'

const umbrel: Found = { origin: 'http://umbrel.local:18793', host: 'umbrel.local', where: 'umbrel', signIn: true }
const studio: Found = { origin: 'http://studio.local:3000', host: 'studio.local:3000', where: 'network', signIn: false }

const state = (over: Partial<RelayState> = {}): RelayState => ({
  app: { platform: 'ios', device: 'iPhone', version: '1.0.0' },
  server: null,
  reach: null,
  ...over,
})

describe('where the page starts', () => {
  it('looks for a Murmur until one is chosen', () => {
    expect(homeFor(state())).toBe('search')
  })
  it('looks when the relay couldn’t say where things stand', () => {
    expect(homeFor(null)).toBe('search')
  })
  it('stands in for a Murmur that isn’t answering', () => {
    expect(homeFor(state({ server: umbrel, reach: 'unreachable' }))).toBe('cant-reach')
  })
  it('says so when iOS won’t let the app reach it', () => {
    expect(homeFor(state({ server: umbrel, reach: 'local-network-denied' }))).toBe('blocked')
    expect(homeFor(state({ server: umbrel, reach: 'identity-changed' }))).toBe('changed')
  })
  it('shows which Murmur this device opens when nothing’s wrong (from Settings)', () => {
    expect(homeFor(state({ server: umbrel }))).toBe('this-device')
  })
  it('has nothing to be out of reach before a Murmur is chosen', () => {
    expect(homeFor(state({ reach: 'unreachable' }))).toBe('search')
  })
})

describe('a code from a link', () => {
  it('with no Murmur chosen yet, is sent at once from the address, as if pasted in', () => {
    expect(codeLands(state())).toEqual(['search', 'address'])
    expect(codeHeld(state())).toBe(false)
    expect(codeHeld(state({ reach: 'unreachable' }))).toBe(false)
  })
  it('when the relay couldn’t say where things stand, waits in the address for the person’s own Connect', () => {
    expect(codeLands(null)).toEqual(['search', 'address'])
    expect(codeHeld(null)).toBe(true)
  })
  it('with a Murmur chosen, asks first, alone, and isn’t sent while it asks', () => {
    for (const server of [umbrel, studio, { ...studio, where: 'anywhere' as const }]) {
      expect(codeLands(state({ server }))).toEqual(['switch'])
      expect(codeHeld(state({ server }))).toBe(true)
    }
  })
  it('asks first whatever this device’s Murmur is doing', () => {
    for (const reach of ['unreachable', 'local-network-denied', 'identity-changed'] as const) {
      expect(codeLands(state({ server: umbrel, reach }))).toEqual(['switch'])
    }
  })
  it('once Switch is chosen, is sent from the address, with Back to where the page starts', () => {
    expect(sendCode(state({ server: umbrel }))).toEqual(['this-device', 'address'])
    expect(sendCode(state({ server: umbrel, reach: 'unreachable' }))).toEqual(['cant-reach', 'address'])
  })
})

describe('what a look around came to', () => {
  it('shows what it found', () => {
    expect(looked({ found: [umbrel], denied: false })).toEqual({ is: 'found', found: [umbrel] })
  })
  it('puts an Umbrel first, and keeps the rest in the order they answered', () => {
    const other = { ...studio, origin: 'http://nas.local:3000', host: 'nas.local:3000' }
    expect(looked({ found: [studio, other, umbrel], denied: false })).toEqual({ is: 'found', found: [umbrel, studio, other] })
  })
  it('lists a Murmur once', () => {
    expect(looked({ found: [umbrel, studio, { ...umbrel }], denied: false })).toEqual({ is: 'found', found: [umbrel, studio] })
  })
  it('found nothing', () => {
    expect(looked({ found: [], denied: false })).toEqual({ is: 'nothing' })
  })
  it('wasn’t allowed to look', () => {
    expect(looked({ found: [], denied: true })).toEqual({ is: 'not-allowed' })
  })
  it('found nothing when the relay didn’t answer', () => {
    expect(looked(undefined)).toEqual({ is: 'nothing' })
  })
})

describe('the screen showing', () => {
  it('is the search’s own while searching', () => {
    expect(screenOf('search', { is: 'looking' })).toBe('looking')
    expect(screenOf('search', { is: 'found', found: [umbrel] })).toBe('found')
    expect(screenOf('search', { is: 'nothing' })).toBe('nothing')
    expect(screenOf('search', { is: 'not-allowed' })).toBe('not-allowed')
  })
  it('is Not allowed for a Murmur iOS won’t let the app reach', () => {
    expect(screenOf('blocked', { is: 'looking' })).toBe('not-allowed')
  })
  it('is the place itself anywhere else, whatever a search behind it is doing', () => {
    expect(screenOf('address', { is: 'found', found: [umbrel] })).toBe('address')
    expect(screenOf('cant-reach', { is: 'looking' })).toBe('cant-reach')
    expect(screenOf('this-device', { is: 'nothing' })).toBe('this-device')
    expect(screenOf('switch', { is: 'found', found: [umbrel] })).toBe('switch')
  })
})

describe('an address as it’s sent', () => {
  it('goes as typed', () => {
    expect(tidyAddress('umbrel.local:18793')).toBe('umbrel.local:18793')
    expect(tidyAddress('https://murmur.example.com/')).toBe('https://murmur.example.com/')
  })
  it('loses the space or line break a paste leaves at either end', () => {
    expect(tidyAddress('  umbrel.local \n')).toBe('umbrel.local')
  })
  it('keeps what’s inside it for the relay to judge', () => {
    expect(tidyAddress('my murmur')).toBe('my murmur')
  })
  it('is nothing when nothing was typed', () => {
    expect(tidyAddress('   ')).toBe('')
  })
})

describe('a first run', () => {
  it('opens on Meet Murmur when this device has no Murmur and has never met one', () => {
    expect(startOf(state(), { met: false })).toEqual(['welcome'])
  })
  it('looks at once, as ever, once it has met Murmur (after Forget, say)', () => {
    expect(startOf(state(), { met: true })).toEqual(['search'])
  })
  it('never stands in front of a Murmur this device already opens', () => {
    expect(startOf(state({ server: umbrel }), { met: false })).toEqual(['this-device'])
    expect(startOf(state({ server: umbrel, reach: 'unreachable' }), { met: false })).toEqual(['cant-reach'])
  })
  it('never stands in front of a code from a link, which goes to its Murmur at once', () => {
    expect(startOf(state(), { linked: true, met: false })).toEqual(['search', 'address'])
    expect(startOf(state({ server: umbrel }), { linked: true, met: false })).toEqual(['switch'])
  })
  it('looks, as ever, when the relay couldn’t say whether there’s a Murmur', () => {
    expect(startOf(null, { met: false })).toEqual(['search'])
  })
  it('starts where the playground asks', () => {
    expect(startOf(state(), { met: true, first: 'welcome' })).toEqual(['welcome'])
    expect(startOf(state(), { met: true, first: 'address' })).toEqual(['search', 'address'])
    expect(startOf(state(), { met: false, first: 'scan' })).toEqual(['search', 'scan'])
  })
  it('shows looking’s words under Meet Murmur, for the moment it leaves', () => {
    expect(screenOf('welcome', { is: 'looking' })).toBe('looking')
  })
})

describe('scanning a code', () => {
  it('opens the camera over wherever the person is, once', () => {
    expect(scanFrom(['search'])).toEqual(['search', 'scan'])
    expect(scanFrom(['search', 'address'])).toEqual(['search', 'address', 'scan'])
    expect(scanFrom(['search', 'scan'])).toEqual(['search', 'scan'])
  })
  it('goes on from the address with what it saw, so Back is to where scanning began', () => {
    expect(fromScan(['search', 'scan'])).toEqual(['search', 'address'])
    expect(fromScan(['this-device', 'search', 'scan'])).toEqual(['this-device', 'search', 'address'])
  })
  it('opened from the address, goes back to that same address rather than stacking another', () => {
    expect(fromScan(['search', 'address', 'scan'])).toEqual(['search', 'address'])
  })
  it('keeps the screen it opened over in the frame while the camera’s up, ready for when it goes', () => {
    expect(framed(['search', 'scan'], 'starting')).toBe('search')
    expect(framed(['search', 'address', 'scan'], 'on')).toBe('address')
    expect(framed(['search'], 'on')).toBe('search')
  })
  it('says so in the frame when the camera can’t be used', () => {
    expect(framed(['search', 'scan'], 'denied')).toBe('scan')
    expect(screenOf('scan', { is: 'nothing' }, 'denied')).toBe('camera-denied')
    expect(screenOf('scan', { is: 'nothing' }, 'unavailable')).toBe('camera-unavailable')
    expect(screenOf('scan', { is: 'nothing' }, 'on')).toBe('scan')
  })
})

describe('a Murmur code, as a camera sees it', () => {
  const letters = 'ahkboj65xlsmzh3nu7j56zul6umtouwykw75ewbm45jegenrfacjty34w6gqga44elt3k'
  it('is murmur://anywhere/ and its 69 letters', () => {
    expect(letters).toHaveLength(69)
    expect(isCode(`murmur://anywhere/${letters}`)).toBe(true)
  })
  it('may say where to start looking, and be written in capitals or with space round it', () => {
    expect(isCode(`murmur://anywhere/${letters}?r=https%3A%2F%2Feuw1-1.relay.iroh.network.%2F`)).toBe(true)
    expect(isCode(`  MURMUR://ANYWHERE/${letters.toUpperCase()}\n`)).toBe(true)
    expect(isCode(`murmur:anywhere/${letters}`)).toBe(true)
  })
  it('isn’t anyone else’s code', () => {
    expect(isCode('https://example.com/menu')).toBe(false)
    expect(isCode('WIFI:S:Home;T:WPA;P:secret;;')).toBe(false)
    expect(isCode('http://umbrel.local:18793')).toBe(false)
  })
  it('isn’t a Murmur code that’s cut short, too long, or has letters base32 doesn’t use', () => {
    expect(isCode(`murmur://anywhere/${letters.slice(1)}`)).toBe(false)
    expect(isCode(`murmur://anywhere/${letters}a`)).toBe(false)
    expect(isCode(`murmur://anywhere/${letters.slice(1)}1`)).toBe(false)
    expect(isCode(letters)).toBe(false)
  })
})

describe('when the page looks', () => {
  it('at once, with nothing to press, when the search is on screen or waiting behind the address', () => {
    expect(looksNow(['search'], { linked: false, landing: false })).toBe(true)
    expect(looksNow(['search', 'address'], { linked: false, landing: false })).toBe(true)
  })
  it('not before Find my Murmur is pressed', () => {
    expect(looksNow(['welcome'], { linked: false, landing: false })).toBe(false)
  })
  it('not while Meet Murmur’s mark is still landing: the device’s question waits for it', () => {
    expect(looksNow(['search'], { linked: false, landing: true })).toBe(false)
  })
  it('not behind a code on its way to its Murmur', () => {
    expect(looksNow(['search', 'address'], { linked: true, landing: false })).toBe(false)
    expect(looksNow(['search'], { linked: true, landing: false })).toBe(true)
  })
})
