import { describe, expect, it } from 'vitest'
import { lastButton, newsToShow, quiet, replayable, slidesFor, type Where } from './decide'
import { pictureOf, RELEASES, type Slide } from './releases'
import { whatsNewWords } from './words'

const slide = (picture: string, more: Partial<Slide> = {}): Slide => ({ picture, alt: picture, title: picture, body: picture, ...more })
const releases: Record<string, Slide[]> = {
  '0.18.0': [slide('apps', { browserOnly: true, devices: true, action: 'get-app' }), slide('devices', { devices: true }), slide('private', { devices: true })],
  '0.19.0': [slide('one'), slide('two')],
  '0.20.0': [slide('three')],
}
const browser: Where = { current: '0.20.0', native: false, devices: true, projects: true }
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
    expect(slidesFor(releases['0.18.0'], { native: false, devices: undefined, projects: true })).toEqual([])
  })
})

describe('the release with projects', () => {
  const updated = { seen: '0.23.0', fresh: false }
  const now = { ...browser, current: '0.24.0' }
  const five = ['project', 'offer', 'noted', 'knows', 'side-chats']
  const pictures = (where: Where) => newsToShow(RELEASES, updated, where)?.slides.map((s) => s.picture)
  it('tells everyone about projects, and a browser about the apps, last', () => {
    expect(pictures(now)).toEqual([...five, 'stores'])
    expect(pictures({ ...now, devices: false })).toEqual(five)
    for (const platform of ['ios', 'android'] as const) expect(pictures({ ...now, native: true, platform })).toEqual(five)
  })
  it('waits for a Hermes that can keep them, and tells it then', () => {
    expect(newsToShow(RELEASES, updated, { ...now, projects: false })).toBeNull()
    expect(newsToShow(RELEASES, updated, now)?.version).toBe('0.24.0')
    // Until then Settings still has the release before.
    expect(replayable(RELEASES, { ...now, projects: false })?.version).toBe('0.23.0')
  })
})

describe('the release with the stores, the one-press call and the Watch', () => {
  const pictures = (where: Parameters<typeof slidesFor>[1]) => slidesFor(RELEASES['0.23.0'], where).map((s) => s.picture)
  it('tells a browser all three, an iPhone the call and the Watch, an Android phone only the call', () => {
    expect(pictures({ native: false, devices: true, projects: true })).toEqual(['stores', 'shortcut', 'watch'])
    expect(pictures({ native: true, devices: true, projects: true, platform: 'ios' })).toEqual(['shortcut', 'watch'])
    expect(pictures({ native: true, devices: true, projects: true, platform: 'android' })).toEqual(['shortcut-android'])
  })
  it('shows an Android phone its own way to call in one press', () => {
    const [slide] = slidesFor(RELEASES['0.23.0'], { native: true, devices: true, projects: true, platform: 'android' })
    expect(slide).toMatchObject({ title: 'Call your agent in one press', body: 'Hold Murmur’s icon, then drag Call my agent onto your Home screen.' })
  })
})

describe('the mobile apps release', () => {
  const next = { ...browser, current: '0.20.1' }
  const previous = { seen: '0.20.0', fresh: false }
  it('shows both apps on the next update, including an upgrade that skips the patch', () => {
    expect(newsToShow(RELEASES, updated, browser)).toBeNull()
    const news = newsToShow(RELEASES, previous, next)
    expect(news?.slides.map((s) => s.picture)).toEqual(['apps', 'devices', 'private'])
    expect(news?.slides[0]).toMatchObject({ title: 'Murmur for iPhone and Android', action: 'get-app' })
    const justApps = { '0.20.1': RELEASES['0.20.1'] }
    expect(newsToShow(justApps, previous, { ...next, current: '0.21.0' })).toEqual(news)
    expect(replayable(RELEASES, next)).toEqual(news)
  })
  it('skips new installations, native apps, unsupported Devices and repeat visits', () => {
    expect(newsToShow(RELEASES, { fresh: true, seen: null }, next)).toBeNull()
    expect(newsToShow(RELEASES, previous, { ...next, native: true })).toBeNull()
    expect(newsToShow(RELEASES, previous, { ...next, devices: false })).toBeNull()
    expect(newsToShow(RELEASES, { seen: next.current, fresh: false }, next)).toBeNull()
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
  const at = { last: false, paired: false, native: false }
  it('offers the app while there’s no device yet', () => {
    expect(lastButton(getApp, at)).toBe('get-app')
  })
  it('is Next, and Done at the end, once there is one, or inside the app', () => {
    expect(lastButton(getApp, { ...at, paired: true })).toBe('next')
    expect(lastButton(getApp, { ...at, native: true })).toBe('next')
    expect(lastButton({}, { ...at, last: true })).toBe('done')
  })
})

describe('the slides', () => {
  const all = Object.values(RELEASES).flat()
  it('each say one thing: a short headline and one sentence', () => {
    for (const s of all) {
      expect(s.title.length).toBeLessThanOrEqual(36)
      expect(s.body).toMatch(/^[^.]+\.$/)
      expect(s.alt).toBeTruthy()
    }
  })
  it('are at most six a release', () => {
    for (const slides of Object.values(RELEASES)) expect(slides.length).toBeLessThanOrEqual(6)
  })
  it('never name the machinery, or notifications', () => {
    const said = [...all.flatMap((s) => [s.title, s.body, s.alt, s.wide ?? '']), ...Object.values(whatsNewWords).filter((w): w is string => typeof w === 'string'), whatsNewWords.position(0, 3)]
    for (const words of said) {
      expect(words).not.toMatch(/\b(session|profile|token|toolset|cron|server|host|QR|pair|pairing|relay|iroh|peer|tunnel|endpoint|key|notification|notifications|notify|alert)\b/i)
      expect(words).not.toMatch(/umbrel|!/i)
    }
  })
  it('have a picture for each, light and dark', () => {
    const files = Object.keys(import.meta.glob('/public/whats-new/*/*.webp'))
    for (const [version, slides] of Object.entries(RELEASES)) {
      for (const s of slides) for (const dark of [false, true]) for (const wide of [false, true]) expect(files).toContain(`/public${pictureOf(version, s, dark, wide)}`)
    }
  })
  it('show projects as they are on a computer where there’s room, and on a phone elsewhere', () => {
    const [project] = RELEASES['0.24.0']
    expect(pictureOf('0.24.0', project, false, true)).toMatch(/project-wide-light\.webp$/)
    expect(pictureOf('0.24.0', project, true, false)).toMatch(/project-dark\.webp$/)
    // A slide with no wide picture (the phone apps) keeps the one it has.
    expect(pictureOf('0.24.0', slide('stores'), true, true)).toMatch(/stores-dark\.webp$/)
  })
})
