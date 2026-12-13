import { afterEach, describe, expect, it, vi } from 'vitest'
import { readingWindow, returningTo, watchPosition } from './restore'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('returning to a screen', () => {
  const chat = '/chat/second~atlas/river'

  it('reopens the last screen from the Home Screen icon and respects an explicit destination', () => {
    expect(returningTo('/', chat, true)).toBe(chat)
    expect(returningTo('/', chat, false)).toBeUndefined()
    expect(returningTo(chat, chat, false)).toBe(chat)
    expect(returningTo('/agent/atlas', chat, true)).toBeUndefined()
    expect(returningTo('/new', chat, true)).toBeUndefined()
  })

  it('never replays an action or opens a link from storage', () => {
    for (const path of ['/new', '/welcome', '/__app/enter', '//another', '/agent/%', '/chat/a/%2e.', chat + '?go=1', chat + '#here']) {
      expect(returningTo('/', path, true)).toBeUndefined()
    }
  })

  it('opens a long chat around the same row even when the pages on either side changed', () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ id: 'h' + (i + 200) }))
    const reading = { row: 'h320', first: 'h230', last: 'h350', offset: -12, top: 2400 }
    expect(readingWindow(rows, reading, 60)).toEqual({ first: 'h230', last: 'h350' })
    expect(readingWindow(rows.slice(50), reading, 60)).toEqual({ first: 'h260', last: 'h350' })
    expect(readingWindow(rows.slice(150), reading, 60)).toBeUndefined()
  })

  it('takes a last reading before a pending scroll can settle, and lets go when the screen closes', () => {
    vi.useFakeTimers()
    const page = new EventTarget()
    const doc = Object.assign(new EventTarget(), { hidden: false })
    vi.stubGlobal('window', page)
    vi.stubGlobal('document', doc)
    const save = vi.fn()
    const stop = watchPosition(window, save)
    page.dispatchEvent(new Event('scroll'))
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(save).not.toHaveBeenCalled()
    doc.hidden = true
    doc.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(150)
    expect(save).toHaveBeenCalledTimes(1)
    doc.dispatchEvent(new Event('freeze'))
    page.dispatchEvent(new Event('pagehide'))
    stop()
    page.dispatchEvent(new Event('pagehide'))
    expect(save).toHaveBeenCalledTimes(3)
  })
})

describe('where a phone keeps its place', () => {
  async function device(installed: boolean) {
    vi.resetModules()
    const storage = () => {
      const values: Record<string, string> = {}
      return Object.assign(values, {
        getItem: (key: string) => values[key] ?? null,
        setItem: (key: string, value: string) => void (values[key] = value),
        removeItem: (key: string) => delete values[key],
      })
    }
    vi.stubGlobal('document', { cookie: 'murmur_servers=river', documentElement: { dataset: {} } })
    vi.stubGlobal('location', { pathname: '/', search: '', hash: '' })
    vi.stubGlobal('history', { replaceState: (_: unknown, _title: string, path: string) => (location.pathname = path) })
    vi.stubGlobal('window', { matchMedia: () => ({ matches: installed }) })
    vi.stubGlobal('localStorage', storage())
    vi.stubGlobal('sessionStorage', storage())
    return import('./restore')
  }

  it('keeps a bounded list for this tab, without taking another tab there', async () => {
    const { markPlace, pageTop, restorePlace, leavePlace } = await device(false)
    for (let i = 0; i < 50; i++) {
      location.pathname = '/agent/' + i
      markPlace(location.pathname, { top: i })
    }
    expect(JSON.parse(sessionStorage.getItem('murmur@river:place')!)).toHaveLength(40)
    expect(localStorage.getItem('murmur@river:place')).toBeNull()
    restorePlace()
    expect(pageTop('/agent/49')).toBe(49)
    expect(pageTop('/agent/48')).toBe(0)
    expect(pageTop('/agent/48', true)).toBe(48)
    leavePlace('/agent/48', true)
    expect(pageTop('/agent/48', true)).toBe(0)
  })

  it('returns to the previous page after deleting just one chat, even after a late scroll', async () => {
    const { markPlace, restorePlace, pageTop } = await device(true)
    const { forgetKeptChat } = await import('@/state/kept')
    Object.assign(window, { localStorage, sessionStorage })
    const key = 'murmur@river:place'
    for (const path of ['/chat/other~atlas/walk', '/chat/atlas/walks', '/agent/atlas', '/chat/atlas/walk']) {
      location.pathname = path
      markPlace(path, { top: 12 })
    }
    sessionStorage.setItem(key, localStorage.getItem(key)!)
    restorePlace()
    forgetKeptChat('walk', 'atlas')
    markPlace(location.pathname, { top: 48 })
    expect.soft(pageTop(location.pathname)).toBe(0)
    for (const storage of [sessionStorage, localStorage]) {
      const paths = JSON.parse(storage.getItem(key)!).map((p: { path: string }) => p.path)
      expect.soft(paths).toEqual(['/agent/atlas', '/chat/atlas/walks', '/chat/other~atlas/walk'])
    }
    location.pathname = '/'
    restorePlace()
    expect(location.pathname).toBe('/agent/atlas')
  })

  it('forgets the removed agent’s pages even if the old chat takes one last reading', async () => {
    const { markPlace, forgetAgentPlaces, pageTop } = await device(false)
    const { forgetKeptAgent, agentListed } = await import('@/state/kept')
    Object.assign(window, { localStorage, sessionStorage })
    for (const path of ['/agent/atlas2', '/agent/atlas', '/chat/atlas/walk']) {
      location.pathname = path
      markPlace(path, { top: 40 })
    }
    const key = 'murmur@river:place'
    localStorage.setItem(key, sessionStorage.getItem(key)!)
    const chats = new Set<string>()
    forgetAgentPlaces('atlas', chats)
    await forgetKeptAgent('atlas', chats, false)
    markPlace(location.pathname, { top: 50 })
    expect([...chats]).toEqual(['walk'])
    for (const storage of [sessionStorage, localStorage]) {
      expect(JSON.parse(storage.getItem(key)!)).toEqual([{ path: '/agent/atlas2', top: 40 }])
    }
    agentListed('atlas')
    markPlace(location.pathname, { top: 20 })
    expect(pageTop(location.pathname, true)).toBe(20)
  })

  it.each(['removal', 'replacement'])('forgets a picked list on %s without losing the open pane', async (change) => {
    const { markPlace, restorePlace, savedHome, forgetAgentPlaces } = await device(true)
    const { setHermesIds } = await import('@/hermes/instance')
    const { forgetKeptFor } = await import('@/state/kept')
    setHermesIds(['river', 'hill'])
    Object.assign(window, { localStorage, sessionStorage })
    const key = 'murmur@river:place'
    markPlace('/', { homeAgent: 'hill~sky', top: 500, anchor: { row: 'old', offset: 30 } })
    location.pathname = '/agent/sky'
    markPlace(location.pathname, { homeAgent: 'hill~sky', sidebarTop: 320, top: 75 })
    sessionStorage.setItem(key, localStorage.getItem(key)!)
    restorePlace()
    if (change === 'removal') forgetAgentPlaces('hill~sky', new Set())
    else forgetKeptFor('hill')
    expect.soft(savedHome()).toEqual({ path: '/agent/sky', top: 75 })
    for (const storage of [localStorage, sessionStorage]) {
      expect.soft(JSON.parse(storage.getItem(key)!)).toEqual([{ path: '/agent/sky', top: 75 }, { path: '/' }])
    }
  })

  it('only restores the position of an explicit pick on that same page', async () => {
    const { markPlace, restorePlace, savedHome } = await device(true)
    location.pathname = '/agent/default'
    markPlace(location.pathname, { top: 15 })
    location.pathname = '/'
    location.search = '?agent=scout'
    restorePlace()
    expect(location.pathname).toBe('/')
    markPlace('/', { homeAgent: 'other', top: 80 })
    restorePlace()
    expect(savedHome()).toBeUndefined()
    markPlace('/', { homeAgent: 'scout', top: 12 })
    restorePlace()
    expect(savedHome()?.top).toBe(12)
  })

  it('holds a row still through a late arrival above it, until a touch', async () => {
    const { markPlace, restorePlace, watchPage } = await device(false)
    vi.useFakeTimers()
    vi.stubGlobal('window', Object.assign(new EventTarget(), window))
    vi.stubGlobal('document', Object.assign(new EventTarget(), document))
    vi.stubGlobal('CSS', { escape: (value: string) => value })
    let resized: (() => void) | undefined
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { resized = cb }
      observe() {}
      disconnect() { resized = undefined }
    })
    let start = 920
    const page = Object.assign(new EventTarget(), {
      children: [{}],
      scrollTop: 0,
      querySelector: (selector: string) => selector === '[data-place="river"]'
        ? { getBoundingClientRect: () => ({ top: start - page.scrollTop }) }
        : null,
    })
    markPlace('/', { top: 830, anchor: { row: 'river', offset: 90 } })
    restorePlace()
    const stop = watchPage(page as unknown as HTMLElement, '/', 830)
    expect(page.scrollTop).toBe(830)
    start += 192
    resized?.()
    expect(page.scrollTop).toBe(1022)
    page.dispatchEvent(new Event('pointerdown'))
    expect(resized).toBeUndefined()
    stop()
  })

  it('returns from the icon, leaves links alone and cannot write the old place back after sign-out', async () => {
    const { markPlace, restorePlace, readingAt, forgetPlaces } = await device(true)
    const path = '/chat/atlas/walk'
    location.pathname = path
    const reading = { row: 'h123', offset: -10, top: 1030 }
    markPlace(path, { reading })
    location.pathname = '/'
    location.search = '?hermes=other'
    restorePlace()
    expect(location.pathname).toBe('/')
    location.search = ''
    restorePlace()
    expect(location.pathname).toBe(path)
    expect(readingAt(path)).toEqual(reading)
    forgetPlaces()
    markPlace(path, { top: 20 })
    expect(localStorage.getItem('murmur@river:place')).toBeNull()
    expect(readingAt(path)).toBeUndefined()
  })

  it.each(['/chat/sky/old-chat', '/group/trip'])('ignores a final scroll after replacing the server for %s', async path => {
    const { markPlace, restorePlace, watchSidebar } = await device(true)
    const page = Object.assign(new EventTarget(), window)
    vi.stubGlobal('window', page)
    vi.stubGlobal('document', Object.assign(new EventTarget(), document))
    const { forgetKeptFor } = await import('@/state/kept')
    Object.assign(window, { localStorage, sessionStorage })
    markPlace('/', { top: 10 })
    location.pathname = path
    markPlace(path, { top: 70 })
    const el = Object.assign(new EventTarget(), { scrollTop: 88 })
    const stop = watchSidebar(el as never, path)
    forgetKeptFor('river')
    expect(JSON.parse(localStorage.getItem('murmur@river:place')!)).toEqual([{ path: '/', top: 10 }])
    page.dispatchEvent(new Event('pagehide'))
    stop()
    location.pathname = '/'
    restorePlace()
    expect(location.pathname).toBe('/')
  })
})
