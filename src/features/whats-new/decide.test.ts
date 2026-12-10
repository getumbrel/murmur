import { describe, expect, it } from 'vitest'
import { appsNews, lastButton, newsToShow, quiet, replayable, slidesFor, type Where } from './decide'
import { appSlide, appsSlides, APPS_VERSION, RELEASES, type Slide } from './releases'
import { whatsNewWords } from './words'

const slide = (picture: string, more: Partial<Slide> = {}): Slide => ({ picture, alt: picture, title: picture, body: picture, ...more })
const releases: Record<string, Slide[]> = {
  '0.18.0': [slide('apps', { browserOnly: true, devices: true, action: 'get-app' }), slide('devices', { devices: true }), slide('private', { devices: true })],
  '0.19.0': [slide('one'), slide('two')],
  '0.20.0': [slide('three')],
}
const browser: Where = { current: '0.20.0', native: false, devices: true }
const updated = { seen: null, fresh: false }

describe('what an update shows', () => {
  it('shows nothing on a fresh Murmur: it’s all new', () => {
    expect(newsToShow(releases, { seen: null, fresh: true }, browser)).toBeNull()
  })
  it('shows an updated Murmur its release’s slides', () => {
    expect(newsToShow(releases, updated, browser)).toEqual({ version: '0.20.0', slides: releases['0.20.0'] })
  })
  it('shows them once', () => {
    expect(newsToShow(releases, { seen: '0.20.0', fresh: false }, browser)).toBeNull()
  })
  it('shows only the newest release’s, however many were skipped', () => {
    expect(newsToShow(releases, { seen: '0.17.0', fresh: false }, browser)?.version).toBe('0.20.0')
  })
  it('never shows a release newer than this Murmur', () => {
    expect(newsToShow(releases, { seen: '0.17.0', fresh: false }, { ...browser, current: '0.19.2' })?.version).toBe('0.19.0')
  })
  it('shows nothing for a release with no slides, and leaves older news as old news', () => {
    // 0.21.0 says nothing: the 0.20.0 news someone already saw isn't shown again, nor 0.20.0's to someone who skipped it.
    const quiet = { ...releases, '0.21.0': [] }
    expect(newsToShow(quiet, { seen: '0.20.0', fresh: false }, { ...browser, current: '0.21.0' })).toBeNull()
    expect(newsToShow(quiet, { seen: '0.17.0', fresh: false }, { ...browser, current: '0.21.0' })).toBeNull()
    // And a release with no entry at all leaves things as they were.
    expect(newsToShow(releases, { seen: '0.20.0', fresh: false }, { ...browser, current: '0.20.3' })).toBeNull()
  })
  it('leaves out what isn’t for this page', () => {
    const at18 = { ...browser, current: '0.18.0' }
    expect(newsToShow(releases, updated, at18)?.slides.map((s) => s.picture)).toEqual(['apps', 'devices', 'private'])
    expect(newsToShow(releases, updated, { ...at18, native: true })?.slides.map((s) => s.picture)).toEqual(['devices', 'private'])
    // Where Devices can't be had, that release has nothing to say here.
    expect(newsToShow(releases, updated, { ...at18, devices: false })).toBeNull()
  })
  it('says nothing about Devices until the server has', () => {
    expect(slidesFor(releases['0.18.0'], { native: false, devices: undefined })).toEqual([])
  })
})

describe('the apps’ arrival', () => {
  const here = { native: false, devices: true, paired: false }
  const pictures = (news: ReturnType<typeof appsNews>) => (news && 'slides' in news ? news.slides.map((s) => s.picture) : news)
  const titles = (news: ReturnType<typeof appsNews>) => (news && 'slides' in news ? news.slides.map((s) => s.title) : [])

  it('says nothing while no store has the app', () => {
    expect(appsNews({ open: [], announced: [] }, here)).toBeNull()
  })
  it('announces the app for iPhone alone, when only its store has it', () => {
    const news = appsNews({ open: ['ios'], announced: [] }, here)
    expect(news).toMatchObject({ version: APPS_VERSION, stores: ['ios'] })
    expect(pictures(news)).toEqual(['apps-ios', 'devices', 'private-ios'])
    expect(titles(news)?.[0]).toBe('Murmur for iPhone')
  })
  it('announces the app for Android alone, when only its store has it', () => {
    const news = appsNews({ open: ['android'], announced: [] }, here)
    expect(news).toMatchObject({ stores: ['android'] })
    expect(pictures(news)).toEqual(['apps-android', 'devices', 'private-android'])
    expect(titles(news)?.[0]).toBe('Murmur for Android')
  })
  it('announces both at once, when both have it', () => {
    const news = appsNews({ open: ['ios', 'android'], announced: [] }, here)
    expect(news).toMatchObject({ stores: ['ios', 'android'] })
    expect(pictures(news)).toEqual(['apps', 'devices', 'private'])
    expect(titles(news)?.[0]).toBe('Murmur for iPhone and Android')
  })
  it('announces each store once', () => {
    expect(appsNews({ open: ['ios'], announced: ['ios'] }, here)).toBeNull()
    expect(appsNews({ open: ['ios', 'android'], announced: ['ios', 'android'] }, here)).toBeNull()
  })
  it('has nothing to say on a fresh Murmur, whose server announced what was out at its start', () => {
    // (server/stores.ts marks them announced as it first finds them open.)
    expect(appsNews({ open: ['ios', 'android'], announced: ['ios', 'android'] }, here)).toBeNull()
  })
  it('announces a second store with the first slide alone, for its phone, while no device has been added', () => {
    const news = appsNews({ open: ['ios', 'android'], announced: ['ios'] }, here)
    expect(news).toMatchObject({ stores: ['android'] })
    expect(pictures(news)).toEqual(['apps-android'])
    expect(titles(news)).toEqual(['Murmur for Android'])
  })
  it('marks a second store without a word where a device has been added', () => {
    expect(appsNews({ open: ['ios', 'android'], announced: ['ios'] }, { ...here, paired: true })).toEqual({ quietly: ['android'] })
  })
  it('announces the first store even to someone who added a device on a test build (without offering the app)', () => {
    expect(pictures(appsNews({ open: ['ios'], announced: [] }, { ...here, paired: true }))).toEqual(['apps-ios', 'devices', 'private-ios'])
  })
  it('is never shown inside the app, where Devices can’t be had, or before the server has said', () => {
    expect(appsNews({ open: ['ios'], announced: [] }, { ...here, native: true })).toBeNull()
    expect(appsNews({ open: ['ios'], announced: [] }, { ...here, devices: false })).toBeNull()
    expect(appsNews({ open: ['ios'], announced: [] }, { ...here, devices: undefined })).toBeNull()
    expect(appsNews({ open: ['ios'], announced: [] }, { ...here, paired: undefined })).toBeNull()
  })
  it('never shows an iPhone-only announcement on an Android phone browser, or Android-only on an iPhone browser', () => {
    expect(appsNews({ open: ['ios'], announced: [] }, { ...here, phone: 'android' })).toBeNull()
    expect(appsNews({ open: ['android'], announced: [] }, { ...here, phone: 'ios' })).toBeNull()
    expect(appsNews({ open: ['ios', 'android'], announced: ['ios'] }, { ...here, phone: 'ios' })).toBeNull()
    // Matching phone or both stores arriving: shown normally.
    expect(titles(appsNews({ open: ['android'], announced: [] }, { ...here, phone: 'android' }))?.[0]).toBe('Murmur for Android')
    expect(titles(appsNews({ open: ['ios', 'android'], announced: [] }, { ...here, phone: 'android' }))?.[0]).toBe('Murmur for iPhone and Android')
    // Desktop / tablet (phone: null): shown for any store.
    expect(titles(appsNews({ open: ['ios'], announced: [] }, { ...here, phone: null }))?.[0]).toBe('Murmur for iPhone')
  })
})

describe('Settings’ What’s new', () => {
  it('shows the newest release with something to show here, seen or not', () => {
    expect(replayable(releases, browser)?.version).toBe('0.20.0')
    expect(replayable({ ...releases, '0.20.0': [] }, browser)?.version).toBe('0.19.0')
  })
  it('isn’t there when nothing has slides here', () => {
    expect(replayable({ '0.18.0': releases['0.18.0'] }, { ...browser, devices: false })).toBeNull()
    expect(replayable({}, browser)).toBeNull()
  })
  it('never offers the apps’ slides while no store has the app', () => {
    expect(replayable({}, browser, [])).toBeNull()
  })
  it('offers the apps’ slides, for the phones they’re out for, once a store has them', () => {
    const news = replayable({}, { ...browser, current: '0.19.0' }, ['ios'])
    expect(news?.slides.map((s) => s.picture)).toEqual(['apps-ios', 'devices', 'private-ios'])
    // Seen again, so closing it leaves nothing to announce.
    expect(news?.stores).toEqual(['ios'])
    expect(replayable({}, { ...browser, native: true }, ['ios'])?.slides.map((s) => s.picture)).toEqual(['devices', 'private-ios'])
  })
  it('weighs them as the release that brought them', () => {
    expect(replayable({ '0.20.0': [slide('three')] }, { ...browser, current: '0.20.0' }, ['ios'])?.version).toBe('0.20.0')
    expect(replayable({ '0.17.0': [slide('old')] }, { ...browser, current: '0.20.0' }, ['ios'])?.version).toBe(APPS_VERSION)
  })
})

describe('when it rises', () => {
  const calm = { home: true, busy: false, talking: false, covered: false }
  it('rises into a quiet Home', () => {
    expect(quiet(calm)).toBe(true)
  })
  it('never interrupts', () => {
    expect(quiet({ ...calm, home: false })).toBe(false)
    expect(quiet({ ...calm, busy: true })).toBe(false)
    expect(quiet({ ...calm, talking: true })).toBe(false)
    expect(quiet({ ...calm, covered: true })).toBe(false)
  })
})

describe('the last button', () => {
  const getApp = { action: 'get-app' as const }
  const at = { last: false, paired: false, native: false, offer: true }
  it('offers the app while there’s no device yet', () => {
    expect(lastButton(getApp, at)).toBe('get-app')
  })
  it('is Next, and Done at the end, once there is one, or inside the app', () => {
    expect(lastButton(getApp, { ...at, paired: true })).toBe('next')
    expect(lastButton(getApp, { ...at, native: true })).toBe('next')
    expect(lastButton({}, { ...at, last: true })).toBe('done')
  })
  it('doesn’t offer the app where it can’t be got from (an Android phone, while it’s only for iPhone)', () => {
    expect(lastButton(getApp, { ...at, offer: false })).toBe('next')
    expect(lastButton(getApp, { ...at, offer: false, last: true })).toBe('done')
  })
})

describe('the slides', () => {
  const combos = [['ios'], ['android'], ['ios', 'android']] as const
  const apps = combos.flatMap((stores) => appsSlides(stores))
  const all = [...Object.values(RELEASES).flat(), ...apps]
  it('each say one thing: a short headline and one sentence', () => {
    for (const s of all) {
      expect(s.title.length).toBeLessThanOrEqual(36)
      expect(s.body).toMatch(/^[^.]+\.$/)
      expect(s.alt).toBeTruthy()
    }
  })
  it('are at most four a release', () => {
    for (const slides of Object.values(RELEASES)) expect(slides.length).toBeLessThanOrEqual(4)
    for (const stores of combos) expect(appsSlides(stores).length).toBeLessThanOrEqual(4)
  })
  it('name only the phones the app is out for', () => {
    expect(appSlide(['ios']).title).toBe('Murmur for iPhone')
    expect(appSlide(['android']).title).toBe('Murmur for Android')
    expect(appSlide(['ios', 'android']).title).toBe('Murmur for iPhone and Android')
    for (const s of appsSlides(['ios'])) expect(`${s.title} ${s.body} ${s.alt}`).not.toMatch(/android/i)
    for (const s of appsSlides(['android'])) expect(`${s.title} ${s.body} ${s.alt}`).not.toMatch(/iphone/i)
  })
  it('never name the machinery, or notifications', () => {
    const said = [...all.flatMap((s) => [s.title, s.body, s.alt]), ...Object.values(whatsNewWords).filter((w): w is string => typeof w === 'string'), whatsNewWords.position(0, 3)]
    for (const words of said) {
      expect(words).not.toMatch(/\b(session|profile|token|toolset|cron|server|host|QR|pair|pairing|relay|iroh|peer|tunnel|endpoint|key|notification|notifications|notify|alert)\b/i)
      expect(words).not.toMatch(/umbrel|!/i)
    }
  })
  it('have a picture for each, light and dark', () => {
    const files = Object.keys(import.meta.glob('/public/whats-new/*/*.webp'))
    const every: [string, Slide][] = [...Object.entries(RELEASES).flatMap(([version, slides]) => slides.map((s) => [version, s] as [string, Slide])), ...apps.map((s) => [APPS_VERSION, s] as [string, Slide])]
    for (const [version, s] of every) for (const scheme of ['light', 'dark']) expect(files).toContain(`/public/whats-new/${version}/${s.picture}-${scheme}.webp`)
  })
})
