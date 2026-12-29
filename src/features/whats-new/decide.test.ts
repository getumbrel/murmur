import { describe, expect, it } from 'vitest'
import { lastButton, newsToShow, quiet, replayable, settled, slidesFor, type Where } from './decide'
import { pictureOf, RELEASES, type Slide } from './releases'
import { whatsNewWords } from './words'

const slide = (picture: string, more: Partial<Slide> = {}): Slide => ({ picture, alt: picture, title: picture, body: picture, ...more })
const releases: Record<string, Slide[]> = {
  '0.18.0': [slide('apps', { browserOnly: true, devices: true, action: 'get-app' }), slide('devices', { devices: true }), slide('private', { devices: true })],
  '0.19.0': [slide('one'), slide('two')],
  '0.20.0': [slide('three')],
}
const browser: Where = { current: '0.20.0', native: false, devices: true, projects: true, suggests: true, hands: true, cards: true, apps: true }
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
    expect(newsToShow(releases, updated, { ...browser, current: '0.17.0' })).toBeNull()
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
    expect(slidesFor(releases['0.18.0'], { ...browser, devices: undefined })).toEqual([])
  })
  it('waits until everything it goes by has answered, whatever the answer', () => {
    expect(settled(browser)).toBe(true)
    for (const need of ['devices', 'projects', 'suggests', 'hands', 'cards', 'apps'] as const) {
      expect(settled({ ...browser, [need]: false })).toBe(true)
      expect(settled({ ...browser, [need]: undefined })).toBe(false)
    }
  })
})

describe('the release with one card for every shop', () => {
  const now = { ...browser, current: '0.26.1' }
  const news = (where: Where, seen: string | null = '0.25.0') => newsToShow(RELEASES, { seen, fresh: false }, where)?.slides.map((s) => s.picture)
  it('says only what holds here', () => {
    expect(news(now)).toEqual(['cards', 'ask', 'apps'])
    expect(news({ ...now, native: true, platform: 'android' })).toEqual(['cards', 'ask', 'apps'])
    // One agent, or a page no app can be signed in to from; and a Hermes that keeps a card for one website only.
    expect(news({ ...now, apps: false })).toEqual(['cards', 'ask'])
    expect(news({ ...now, cards: false })).toEqual(['apps'])
  })
  it('is seen once, by whoever came from 0.25 and whoever had 0.26.0 or started on it', () => {
    for (const seen of [null, '0.24.0', '0.25.0', '0.26.0']) expect(news(now, seen)).toHaveLength(3)
    expect(news(now, '0.26.1')).toBeUndefined()
    expect(news({ ...now, current: '0.26.2' }, '0.26.1')).toBeUndefined()
  })
  it('says nothing where none of it holds, and leaves Settings the release before', () => {
    const neither = { ...now, cards: false, apps: false }
    expect(news(neither)).toBeUndefined()
    expect(replayable(RELEASES, neither)?.version).toBe('0.25.0')
  })
})

describe('the release where an agent thinks ahead', () => {
  const now = { ...browser, current: '0.25.0' }
  const news = (where: Where) => newsToShow(RELEASES, { seen: '0.24.0', fresh: false }, where)?.slides.map((s) => s.picture)
  it('says only what the Hermes here can do', () => {
    expect(news(now)).toEqual(['ahead', 'hand', 'viewer'])
    // A Hermes on a Mac has no screen to take over, and one before 1.1 suggests nothing by itself.
    expect(news({ ...now, hands: false })).toEqual(['ahead'])
    expect(news({ ...now, suggests: false })).toEqual(['hand', 'viewer'])
  })
  it('waits for a Hermes that can do any of it, and tells it then', () => {
    expect(news({ ...now, suggests: false, hands: false })).toBeUndefined()
    // Until then Settings still has the release before.
    expect(replayable(RELEASES, { ...now, suggests: false, hands: false })?.version).toBe('0.24.0')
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
    expect(pictures(browser)).toEqual(['stores', 'shortcut', 'watch'])
    expect(pictures({ ...browser, native: true, platform: 'ios' })).toEqual(['shortcut', 'watch'])
    expect(pictures({ ...browser, native: true, platform: 'android' })).toEqual(['shortcut-android'])
  })
  it('shows an Android phone its own way to call in one press', () => {
    const [slide] = slidesFor(RELEASES['0.23.0'], { ...browser, native: true, platform: 'android' })
    expect(slide).toMatchObject({ title: 'Call your agent in one press', body: 'Hold Murmur’s icon, then drag Call my agent onto your Home screen.' })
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
