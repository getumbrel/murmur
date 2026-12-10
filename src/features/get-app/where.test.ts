import { describe, expect, it } from 'vitest'
import type { Anywhere } from '@/state/anywhere'
import { APP_STORE_LINKS } from '@shared/native-app'
import { appsOut, devicesShown, getAppHere, paired, phoneBanner, phoneStore, pocketCard, storesOpen, tabletStore } from './where'
import { PHONES, bannerWords, getAppWords, murmurFor, phonesFor, pocketWords } from './words'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const ANDROID_TABLET = 'Mozilla/5.0 (Linux; Android 15; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'

const both = { ios: true, android: true }
const none: Anywhere = { available: true, on: false, relay: 'ready', port: 0, phones: [], stores: both } as unknown as Anywhere
const one: Anywhere = { ...none, on: true, phones: [{ id: 'p', name: 'iPhone', added: 1 }] } as unknown as Anywhere
const unavailable: Anywhere = { available: false, stores: both }
/** The same Murmur, with the app in these stores only. */
const out = (anywhere: Anywhere, stores: { ios?: boolean; android?: boolean }) => ({ ...anywhere, stores: { ios: false, android: false, ...stores } }) as Anywhere

describe('which stores have the app', () => {
  it('are the ones the server says, on a Murmur that can have Devices', () => {
    expect(storesOpen(none)).toEqual(['ios', 'android'])
    expect(storesOpen(out(none, { ios: true }))).toEqual(['ios'])
    expect(storesOpen(out(none, { android: true }))).toEqual(['android'])
    expect(storesOpen(out(none, {}))).toEqual([])
    expect(appsOut(out(none, {}))).toBe(false)
    expect(appsOut(out(none, { android: true }))).toBe(true)
  })
  it('are none where Devices can’t be had, before the server has said, or from a server that doesn’t say', () => {
    expect(storesOpen(unavailable)).toEqual([])
    expect(storesOpen(undefined)).toEqual([])
    expect(storesOpen({ ...none, stores: undefined } as Anywhere)).toEqual([])
  })
})

describe('Devices in Settings', () => {
  it('isn’t there before the app is out and no device has been added: as if it didn’t exist', () => {
    expect(devicesShown(out(none, {}))).toBe(false)
  })
  it('is there once the app is out, from either store', () => {
    expect(devicesShown(out(none, { ios: true }))).toBe(true)
    expect(devicesShown(out(none, { android: true }))).toBe(true)
    expect(devicesShown(none)).toBe(true)
  })
  it('stays for someone who added a device before the app was out (a test build)', () => {
    expect(devicesShown(out(one, {}))).toBe(true)
  })
  it('isn’t there where Devices can’t be had, or before the server has said', () => {
    expect(devicesShown(unavailable)).toBe(false)
    expect(devicesShown(undefined)).toBe(false)
  })
})

describe('whether a device has been added', () => {
  it('is unknown until the server has said', () => {
    expect(paired(undefined)).toBeUndefined()
    expect(paired(none)).toBe(false)
    expect(paired(one)).toBe(true)
    expect(paired(unavailable)).toBe(false)
  })
})

describe('Murmur in your pocket, at the foot of the sidebar', () => {
  it('shows while Devices can be had here and none has been added', () => {
    expect(pocketCard(none, false)).toBe(true)
  })
  it('goes once a device has been added', () => {
    expect(pocketCard(one, false)).toBe(false)
  })
  it('waits for the app to be out, even for someone who added a device on a test build', () => {
    expect(pocketCard(out(none, {}), false)).toBe(false)
    expect(pocketCard(out(none, { android: true }), false)).toBe(true)
    expect(pocketCard(out(one, {}), false)).toBe(false)
  })
  it('never shows inside the app, where Devices can’t be had, or before the server has said', () => {
    expect(pocketCard(none, true)).toBe(false)
    expect(pocketCard(unavailable, false)).toBe(false)
    expect(pocketCard(undefined, false)).toBe(false)
  })
})

describe('Get Murmur’s app, at the top of Home in a phone’s browser', () => {
  const at = { touch: true, native: false, anywhere: none, closed: false }
  it('sends an iPhone to the App Store’s link, and an Android phone to Google Play’s', () => {
    expect(phoneBanner({ ...at, userAgent: IPHONE })).toBe('ios')
    expect(phoneBanner({ ...at, userAgent: ANDROID })).toBe('android')
  })
  it('isn’t for a tablet or a computer', () => {
    expect(phoneBanner({ ...at, userAgent: IPAD })).toBeNull()
    expect(phoneBanner({ ...at, userAgent: ANDROID_TABLET })).toBeNull()
    expect(phoneBanner({ ...at, userAgent: MAC })).toBeNull()
    expect(phoneBanner({ ...at, userAgent: IPHONE, touch: false })).toBeNull()
  })
  it('isn’t inside the app, where Devices can’t be had, or before the server has said', () => {
    expect(phoneBanner({ ...at, userAgent: IPHONE, native: true })).toBeNull()
    expect(phoneBanner({ ...at, userAgent: IPHONE, anywhere: unavailable })).toBeNull()
    expect(phoneBanner({ ...at, userAgent: IPHONE, anywhere: undefined })).toBeNull()
  })
  it('waits for the phone’s own store: an Android phone hears nothing while the app is only for iPhone', () => {
    const ios = out(none, { ios: true })
    expect(phoneBanner({ ...at, userAgent: IPHONE, anywhere: ios })).toBe('ios')
    expect(phoneBanner({ ...at, userAgent: ANDROID, anywhere: ios })).toBeNull()
    const android = out(none, { android: true })
    expect(phoneBanner({ ...at, userAgent: ANDROID, anywhere: android })).toBe('android')
    expect(phoneBanner({ ...at, userAgent: IPHONE, anywhere: android })).toBeNull()
    expect(phoneBanner({ ...at, userAgent: IPHONE, anywhere: out(none, {}) })).toBeNull()
  })
  it('stays closed for the visit once closed', () => {
    expect(phoneBanner({ ...at, userAgent: IPHONE, closed: true })).toBeNull()
  })
  it('still offers the app on a phone that’s already a device (someone’s browser on it)', () => {
    expect(phoneBanner({ ...at, userAgent: IPHONE, anywhere: one })).toBe('ios')
  })
})

describe('Get the app, from What’s new', () => {
  it('goes somewhere from a computer once any store has the app, and from a phone once its own does', () => {
    const ios = out(none, { ios: true })
    expect(getAppHere(ios, MAC)).toBe(true)
    expect(getAppHere(ios, IPHONE)).toBe(true)
    expect(getAppHere(ios, ANDROID)).toBe(false)
    expect(getAppHere(out(none, {}), MAC)).toBe(false)
    expect(getAppHere(none, ANDROID)).toBe(true)
  })
})

describe('the phone a browser is on', () => {
  it('is told by its browser', () => {
    expect(phoneStore(IPHONE)).toBe('ios')
    expect(phoneStore(ANDROID)).toBe('android')
    expect(phoneStore(IPAD)).toBeNull()
    expect(phoneStore(MAC)).toBeNull()
  })
})

describe('the tablet a browser is on', () => {
  it('recognizes iPads (including desktop-mode Safari with touch) and Android tablets, never phones or desktops', () => {
    expect(tabletStore(IPAD)).toBe('ios')
    expect(tabletStore(MAC, 5)).toBe('ios')
    expect(tabletStore(ANDROID_TABLET)).toBe('android')
    expect(tabletStore(MAC, 0)).toBeNull()
    expect(tabletStore(IPHONE, 5)).toBeNull()
    expect(tabletStore(ANDROID, 5)).toBeNull()
  })
})

describe('the links', () => {
  it('go where the app is listed', () => {
    expect(APP_STORE_LINKS).toEqual({ ios: 'https://link.umbrel.com/murmur-ios-app', android: 'https://link.umbrel.com/murmur-android-app' })
  })
})

describe('the words that offer the app', () => {
  const combos = [['ios'], ['android'], ['ios', 'android']] as const
  const said = [
    pocketWords.title,
    ...combos.flatMap((stores) => [pocketWords.line(stores), murmurFor(stores)]),
    ...Object.values(bannerWords),
    ...Object.values(PHONES),
    ...Object.values(getAppWords).filter((w): w is string => typeof w === 'string'),
    ...(['ios', 'android'] as const).flatMap((s) => [getAppWords.scan(s)]),
  ]
  it('never name the machinery', () => {
    for (const words of said) expect(words).not.toMatch(/\b(session|profile|token|toolset|cron|server|host|QR|pair|pairing|relay|URL|store|download)\b/i)
  })
  it('never promise notifications, or assume Umbrel, or shout', () => {
    for (const words of said) expect(words).not.toMatch(/notif|umbrel|!/i)
  })
  it('say what was asked', () => {
    expect(pocketWords.title).toBe('Murmur in your pocket')
    expect(pocketWords.line(['ios', 'android'])).toBe('Get the app for iPhone and Android.')
    expect([bannerWords.title, bannerWords.line]).toEqual(['Get Murmur’s app', 'Open your Murmur from anywhere.'])
    expect(getAppWords.have).toBe('Next')
  })
})

describe('the phones, by name', () => {
  it('are named only when the app is out for them, in one order', () => {
    expect(phonesFor(['ios', 'android'])).toBe('iPhone and Android')
    expect(phonesFor(['android', 'ios'])).toBe('iPhone and Android')
    expect(phonesFor(['ios'])).toBe('iPhone')
    expect(phonesFor(['android'])).toBe('Android')
    expect(phonesFor([])).toBeNull()
  })
  it('make the lines that name them true for each store', () => {
    expect(pocketWords.line(['ios'])).toBe('Get the app for iPhone.')
    expect(pocketWords.line(['android'])).toBe('Get the app for Android.')
    expect(murmurFor(['ios'])).toBe('Murmur for iPhone')
    expect(murmurFor(['android'])).toBe('Murmur for Android')
    expect(murmurFor(['ios', 'android'])).toBe('Murmur for iPhone and Android')
  })
})
