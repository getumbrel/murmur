import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())

it('offers the call only once, even on the same chat, and never on a link or a return visit', async () => {
  const events = new EventTarget()
  const chat = '/chat/default/new'
  const replaceState = vi.fn()
  vi.stubGlobal('location', { pathname: chat })
  vi.stubGlobal('history', { state: { murmur: 1 }, replaceState })
  vi.stubGlobal('scrollY', 0)
  vi.stubGlobal('addEventListener', events.addEventListener.bind(events))
  const { navigate, takeCallShortcut } = await import('./transitions')

  navigate(chat, { replace: true, call: true })
  expect(replaceState.mock.lastCall?.[2]).toBe(chat)
  expect(replaceState.mock.lastCall?.[0].state).toBeNull()
  expect(takeCallShortcut(1)).toBe(true)
  expect(takeCallShortcut(1)).toBe(false)

  navigate(chat + '?call=1', { replace: true })
  expect(takeCallShortcut(2)).toBe(false)
  navigate(chat, { replace: true, call: true })
  events.dispatchEvent(Object.assign(new Event('popstate'), { state: { murmur: 0 } }))
  expect(takeCallShortcut(3)).toBe(false)
  expect(takeCallShortcut(4)).toBe(false)
})
