import { describe, expect, it } from 'vitest'
import { asksFirst, codeHeld, codeId, codeLands, doneFrom, framed, fromScan, homeFor, isCode, scanFrom, screenOf, sendCode, startOf, tidyCode } from './flow'
import type { Murmur, RelayState } from './relay'

const umbrel: Murmur = { id: 'a1'.repeat(32), name: 'umbrel.local', added: 1 }
const studio: Murmur = { id: 'b2'.repeat(32), name: 'studio.local', added: 2 }

// A code as server/anywhere.ts writes one: a byte that says what kind, the Murmur's id, and ten secret bytes, in base32.
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'
function codeFor(id: string, { version = 1, badPad = false }: { version?: number; badPad?: boolean } = {}) {
  const bytes = [version, ...(id.match(/../g) ?? []).map((pair) => parseInt(pair, 16)), ...Array.from({ length: 10 }, (_, i) => i * 7)]
  let bits = ''
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0')
  if (badPad) bits += '1'
  let letters = ''
  for (let i = 0; i < bits.length; i += 5) letters += ALPHABET[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]
  return `murmur://anywhere/${letters}`
}
const forUmbrel = codeFor(umbrel.id)
const forStudio = codeFor(studio.id)

const state = (over: Partial<RelayState> = {}): RelayState => ({
  app: { platform: 'ios', device: 'iPhone', version: '1.0.0' },
  murmur: null,
  murmurs: [],
  reach: null,
  ...over,
})
const withUmbrel = (over: Partial<RelayState> = {}) => state({ murmur: umbrel, murmurs: [umbrel], ...over })

describe('where the page starts', () => {
  it('is where the code goes until this device has a Murmur', () => {
    expect(homeFor(state())).toBe('connect')
  })
  it('is there too when the relay couldn’t say where things stand', () => {
    expect(homeFor(null)).toBe('connect')
  })
  it('stands in for a Murmur that isn’t answering', () => {
    expect(homeFor(withUmbrel({ reach: 'unreachable' }))).toBe('cant-reach')
  })
  it('says which of the two needs updating when they’ve grown apart', () => {
    expect(homeFor(withUmbrel({ reach: 'app-too-old' }))).toBe('update-app')
    expect(homeFor(withUmbrel({ reach: 'murmur-too-old' }))).toBe('update-murmur')
  })
  it('shows which Murmur this device opens when nothing’s wrong (from Settings)', () => {
    expect(homeFor(withUmbrel())).toBe('this-device')
  })
  it('has nothing to be out of reach before there’s a Murmur', () => {
    expect(homeFor(state({ reach: 'unreachable' }))).toBe('connect')
  })
  it('says first that a Murmur removed this device, with none left or another to carry on to, never as a first run', () => {
    const removed = { name: 'umbrel.local' }
    expect(homeFor(state({ removed }))).toBe('removed')
    expect(homeFor(state({ murmur: studio, murmurs: [studio], removed }))).toBe('removed')
    expect(startOf(state({ removed }), { met: false })).toEqual(['removed'])
    // An app from before says nothing of it.
    expect(homeFor(state({ removed: null }))).toBe('connect')
  })
})

describe('a code from a link', () => {
  it('with no Murmur yet, is sent at once from where one is typed, as if pasted in', () => {
    expect(codeLands(state(), forUmbrel)).toEqual(['connect', 'code'])
    expect(codeHeld(state(), forUmbrel)).toBe(false)
  })
  it('when the relay couldn’t say where things stand, waits there for the person’s own Connect', () => {
    expect(codeLands(null, forUmbrel)).toEqual(['connect', 'code'])
    expect(codeHeld(null, forUmbrel)).toBe(true)
  })
  it('for a Murmur this device doesn’t know, when it has one, asks first, alone, and isn’t sent while it asks', () => {
    expect(codeLands(withUmbrel(), forStudio)).toEqual(['another'])
    expect(codeHeld(withUmbrel(), forStudio)).toBe(true)
    expect(asksFirst(withUmbrel(), forStudio)).toBe(true)
  })
  it('asks first whatever this device’s Murmur is doing', () => {
    for (const reach of ['unreachable', 'app-too-old', 'murmur-too-old'] as const) {
      expect(codeLands(withUmbrel({ reach }), forStudio)).toEqual(['another'])
    }
  })
  it('for the Murmur this device currently opens (with no custom relay), is sent at once: nothing is lost by it', () => {
    expect(codeLands(withUmbrel(), forUmbrel)).toEqual(['this-device', 'code'])
    expect(codeHeld(withUmbrel(), forUmbrel)).toBe(false)
    expect(codeLands(withUmbrel(), `${forUmbrel}/FRA`)).toEqual(['this-device', 'code'])
    expect(codeHeld(withUmbrel(), `${forUmbrel}?r=${encodeURIComponent('https://murmur-relay-fra.umbrel.com/')}`)).toBe(false)
  })
  it('asks first for any other Murmur, even one this device already knows, so a link never switches Murmurs silently', () => {
    const both = state({ murmur: umbrel, murmurs: [umbrel, studio] })
    expect(asksFirst(both, forStudio)).toBe(true)
    expect(codeLands(both, forStudio)).toEqual(['another'])
    expect(codeHeld(both, forStudio)).toBe(true)
  })
  it('asks first when a link carries a custom ?r= relay, even for the current Murmur', () => {
    for (const relay of [
      'https://evil.example/',
      'http://murmur-relay-fra.umbrel.com/',
      'https://murmur-relay-fra.umbrel.com:8443/',
      'https://murmur-relay-fra.umbrel.com/evil',
      '%ZZ',
    ]) {
      const code = `${forUmbrel}?r=${relay === '%ZZ' ? relay : encodeURIComponent(relay)}`
      expect(asksFirst(withUmbrel(), code)).toBe(true)
      expect(codeLands(withUmbrel(), code)).toEqual(['another'])
      expect(codeHeld(withUmbrel(), code)).toBe(true)
    }
  })
  it('that isn’t a code at all is asked about like any stranger’s, never sent unasked', () => {
    expect(codeLands(withUmbrel(), 'murmur://anywhere/nonsense')).toEqual(['another'])
  })
  it('once the other one is chosen, is sent from where one is typed, with Back to where the page starts', () => {
    expect(sendCode(withUmbrel())).toEqual(['this-device', 'code'])
    expect(sendCode(withUmbrel({ reach: 'unreachable' }))).toEqual(['cant-reach', 'code'])
  })
})

describe('the screen showing', () => {
  it('is the place itself', () => {
    expect(screenOf('connect')).toBe('connect')
    expect(screenOf('code')).toBe('code')
    expect(screenOf('cant-reach')).toBe('cant-reach')
    expect(screenOf('this-device')).toBe('this-device')
    expect(screenOf('another')).toBe('another')
  })
  it('under Meet Murmur, for the moment it leaves, is the one it leaves for', () => {
    expect(screenOf('welcome')).toBe('connect')
  })
})

describe('a code as it’s sent', () => {
  it('goes as typed', () => {
    expect(tidyCode(forUmbrel)).toBe(forUmbrel)
  })
  it('loses the space or line break a paste leaves at either end', () => {
    expect(tidyCode(`  ${forUmbrel} \n`)).toBe(forUmbrel)
  })
  it('keeps what’s inside it for the relay to judge', () => {
    expect(tidyCode('my murmur')).toBe('my murmur')
  })
  it('is nothing when nothing was typed', () => {
    expect(tidyCode('   ')).toBe('')
  })
})

describe('a first run', () => {
  it('opens on Meet Murmur when this device has no Murmur and has never met one', () => {
    expect(startOf(state(), { met: false })).toEqual(['welcome'])
  })
  it('goes straight to where the code goes once it has met Murmur (after Forget, say)', () => {
    expect(startOf(state(), { met: true })).toEqual(['connect'])
  })
  it('never stands in front of a Murmur this device already opens', () => {
    expect(startOf(withUmbrel(), { met: false })).toEqual(['this-device'])
    expect(startOf(withUmbrel({ reach: 'unreachable' }), { met: false })).toEqual(['cant-reach'])
  })
  it('never stands in front of a code from a link, which goes to its Murmur at once', () => {
    expect(startOf(state(), { linked: forUmbrel, met: false })).toEqual(['connect', 'code'])
    expect(startOf(withUmbrel(), { linked: forStudio, met: false })).toEqual(['another'])
  })
  it('skips it when the relay couldn’t say whether there’s a Murmur', () => {
    expect(startOf(null, { met: false })).toEqual(['connect'])
  })
  it('starts where the playground asks', () => {
    expect(startOf(state(), { met: true, first: 'welcome' })).toEqual(['welcome'])
    expect(startOf(state(), { met: true, first: 'code' })).toEqual(['connect', 'code'])
    expect(startOf(state(), { met: false, first: 'scan' })).toEqual(['connect', 'scan'])
  })
})

describe('scanning a code', () => {
  it('opens the camera over wherever the person is, once', () => {
    expect(scanFrom(['connect'])).toEqual(['connect', 'scan'])
    expect(scanFrom(['connect', 'code'])).toEqual(['connect', 'code', 'scan'])
    expect(scanFrom(['connect', 'scan'])).toEqual(['connect', 'scan'])
  })
  it('goes on from where a code is typed with what it saw, so Back is to where scanning began', () => {
    expect(fromScan(['connect', 'scan'])).toEqual(['connect', 'code'])
    expect(fromScan(['this-device', 'connect', 'scan'])).toEqual(['this-device', 'connect', 'code'])
  })
  it('opened from where a code is typed, goes back there rather than stacking another', () => {
    expect(fromScan(['connect', 'code', 'scan'])).toEqual(['connect', 'code'])
  })
  it('keeps the screen it opened over in the frame while the camera’s up, ready for when it goes', () => {
    expect(framed(['connect', 'scan'], 'starting')).toBe('connect')
    expect(framed(['connect', 'code', 'scan'], 'on')).toBe('code')
    expect(framed(['connect'], 'on')).toBe('connect')
  })
  it('says so in the frame when the camera can’t be used', () => {
    expect(framed(['connect', 'scan'], 'denied')).toBe('scan')
    expect(screenOf('scan', 'denied')).toBe('camera-denied')
    expect(screenOf('scan', 'unavailable')).toBe('camera-unavailable')
    expect(screenOf('scan', 'on')).toBe('scan')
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
  it('may be the compact form, all in capitals, with one of Murmur’s own relays by name', () => {
    for (const name of ['FRA', 'NYC', 'SGP']) expect(isCode(`MURMUR://ANYWHERE/${letters.toUpperCase()}/${name}`)).toBe(true)
    expect(isCode(`MURMUR://ANYWHERE/${letters.toUpperCase()}`)).toBe(true)
    expect(isCode(`murmur://anywhere/${letters}/fra`)).toBe(true)
    expect(isCode(`MURMUR://ANYWHERE/${letters.toUpperCase()}/FR`)).toBe(false)
    expect(isCode(`MURMUR://ANYWHERE/${letters.toUpperCase()}/XYZ`)).toBe(false)
    expect(isCode(`MURMUR://ANYWHERE/${letters.toUpperCase()}/FRA/X`)).toBe(false)
    expect(isCode(`murmur://anywhere/${letters}?foo=bar`)).toBe(false)
    expect(isCode(`murmur://anywhere/${letters}?r=`)).toBe(false)
    expect(isCode(`murmur://anywhere/${letters}?r=https://example.com#frag`)).toBe(false)
  })
  it('rejects wrong version bytes and non-zero base32 padding bits', () => {
    const v0 = codeFor(umbrel.id, { version: 0 })
    const v2 = codeFor(umbrel.id, { version: 2 })
    const badPad = codeFor(umbrel.id, { badPad: true })
    expect(isCode(v0)).toBe(false)
    expect(codeId(v0)).toBeNull()
    expect(isCode(v2)).toBe(false)
    expect(codeId(v2)).toBeNull()
    expect(isCode(badPad)).toBe(false)
    expect(codeId(badPad)).toBeNull()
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

describe('which Murmur a code is for', () => {
  it('is the id it carries, however the code is written', () => {
    expect(forUmbrel).toHaveLength('murmur://anywhere/'.length + 69)
    expect(codeId(forUmbrel)).toBe(umbrel.id)
    expect(codeId(`  ${forStudio.toUpperCase()}?r=https%3A%2F%2Fexample.com \n`)).toBe(studio.id)
    expect(codeId(`${forStudio.toUpperCase()}/NYC`)).toBe(studio.id)
  })
  it('is nobody’s when it isn’t a code', () => {
    expect(codeId('http://umbrel.local:18793')).toBeNull()
    expect(codeId('')).toBeNull()
  })
})

describe('Done, on this device’s Murmurs', () => {
  it('goes back to the screen it was opened over, while that’s still about the same Murmur', () => {
    expect(doneFrom(['cant-reach', 'this-device'], true)).toEqual(['cant-reach'])
    expect(doneFrom(['update-app', 'this-device'], true)).toEqual(['update-app'])
    expect(doneFrom(['update-murmur', 'this-device'], true)).toEqual(['update-murmur'])
  })
  it('opens the Murmur once another is the one this device opens', () => {
    expect(doneFrom(['cant-reach', 'this-device'], false)).toBeNull()
  })
  it('opens the Murmur when it was opened from Murmur itself', () => {
    expect(doneFrom(['this-device'], true)).toBeNull()
    expect(doneFrom(['connect', 'this-device'], true)).toBeNull()
  })
})
