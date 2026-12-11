import { describe, expect, it } from 'vitest'
import type { Anywhere } from '@/state/anywhere'
import { APP_STORE_LINKS } from '@shared/native-app'
import { devicesShown, paired, phoneBanner, phoneStore, pocketCard, tabletStore } from './where'
import { PHONES, bannerWords, getAppWords, pocketWords } from './words'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const ANDROID_TABLET = 'Mozilla/5.0 (Linux; Android 15; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'

const none: Anywhere = { available: true, on: false, relay: null, port: 0, phones: [] }
const one: Anywhere = { ...none, on: true, phones: [{ id: 'p', name: 'iPhone', added: 1, here: false, seen: null }] }
const unavailable: Anywhere = { available: false }

describe('Devices in Settings', () => {
  it('is there whenever supported, even without a paired phone or store data', () => {
    expect(devicesShown(none)).toBe(true)
    expect(devicesShown(one)).toBe(true)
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
  it('stays closed for the visit once closed', () => {
    expect(phoneBanner({ ...at, userAgent: IPHONE, closed: true })).toBeNull()
  })
  it('still offers the app on a phone that’s already a device (someone’s browser on it)', () => {
    expect(phoneBanner({ ...at, userAgent: IPHONE, anywhere: one })).toBe('ios')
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
  const said = [
    pocketWords.title,
    pocketWords.line,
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
    expect(pocketWords.line).toBe('Get the app for iPhone and Android.')
    expect([bannerWords.title, bannerWords.line]).toEqual(['Get Murmur’s app', 'Open your Murmur from anywhere.'])
    expect(getAppWords.have).toBe('Next')
  })
})
