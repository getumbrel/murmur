import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let page: EventTarget
let over: string[]
let answer: () => Promise<Response>
/** The server's own word on which Murmur it gives (server/app.ts). */
const murmur = (version: string) => async () => new Response(null, { headers: { 'murmur-app-floor': '0.1.0', 'murmur-version': version } })
const go = vi.fn()

beforeEach(async () => {
  page = new EventTarget()
  over = []
  answer = murmur(__MURMUR_VERSION__)
  vi.stubGlobal('window', page)
  vi.stubGlobal('document', { querySelector: (what: string) => over.find((one) => what.includes(one)) ?? null, cookie: 'murmur_servers=main.k3f9' })
  vi.stubGlobal('location', { origin: 'http://127.0.0.1:28687', search: '' })
  vi.stubGlobal('fetch', vi.fn(() => answer()))
  vi.resetModules()
  ;(await import('./opened')).onOpened(go)
})

afterEach(() => {
  vi.unstubAllGlobals()
  go.mockClear()
})

/** As the apps ask it (Android's Bridge.kt, the iPhone's WebScreen.swift): whether the page took it. */
const open = (path: string) => !page.dispatchEvent(new CustomEvent('murmur:open', { detail: path, cancelable: true }))
const settled = () => new Promise((r) => setTimeout(r))

it('goes there itself, time after time', async () => {
  expect(open('/chat/default/abc')).toBe(true)
  await settled()
  expect(open('/new')).toBe(true)
  expect(go.mock.calls).toEqual([['/chat/default/abc'], ['/new']])
})

it('finds the agent on the Hermes a notification names, and leaves that out of the address', () => {
  open('/chat/atlas/s_1?hermes=main')
  open('/chat/atlas/s_2?hermes=k3f9')
  expect(go.mock.calls).toEqual([['/chat/atlas/s_1'], ['/chat/k3f9~atlas/s_2']])
})

it('leaves it to the app when it’s from a Hermes this page has yet to hear of, instead of opening another’s agent', () => {
  expect(open('/chat/default/s_3?hermes=p7q2')).toBe(false)
  expect(go).not.toHaveBeenCalled()
})

it('leaves it to the app when something lies over the screens', () => {
  over = ['[role="menu"]']
  expect(open('/chat/default/abc')).toBe(false)
  expect(go).not.toHaveBeenCalled()
})

it('leaves it to the app once Murmur has been updated, which loads the new one', async () => {
  answer = murmur('99.0.0')
  expect(open('/chat/default/abc')).toBe(true)
  await settled()
  expect(open('/new')).toBe(false)
  expect(go).toHaveBeenCalledTimes(1)
})

it('goes on by itself when Murmur can’t say which it is', async () => {
  for (const none of [() => Promise.reject(new TypeError()), async () => new Response(null, { status: 502 }), async () => new Response(null)]) {
    answer = none
    expect(open('/new')).toBe(true)
    await settled()
  }
  expect(open('/new')).toBe(true)
})
