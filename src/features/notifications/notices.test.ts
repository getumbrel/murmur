import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { BANNER_MS, clearNotices } from './notices'

// A window that's in front unless a test says otherwise, and what the browser is showing.
const page = { focused: true }
let showing: string[] = []
const listeners = new Map<string, (event?: object) => void>()
const listen = (type: string, fn: () => void) => void listeners.set(type, fn)

vi.useFakeTimers()
vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => page.focused, addEventListener: listen })
vi.stubGlobal('addEventListener', listen)
vi.stubGlobal('navigator', {
  serviceWorker: {
    getRegistration: async () => ({
      getNotifications: async () => showing.map((tag) => ({ close: () => (showing = showing.filter((t) => t !== tag)) })),
    }),
    addEventListener: listen,
  },
})
afterAll(() => vi.useRealTimers())

const noted = (tag: string) => {
  showing.push(tag)
  listeners.get('message')!({ data: { type: 'murmur:noted' } })
}
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  page.focused = true
  showing = ['tomatoes', 'lisbon']
})

it('takes them all away when Murmur opens, and whenever you’re back', async () => {
  clearNotices()
  await settle()
  expect(showing).toEqual([])
  page.focused = false
  noted('tomatoes')
  noted('shed')
  await vi.advanceTimersByTimeAsync(BANNER_MS * 10)
  expect(showing).toEqual(['tomatoes', 'shed'])
  page.focused = true
  listeners.get('focus')!()
  await settle()
  expect(showing).toEqual([])
})

it('lets one that lands while you’re here be seen, and not stay', async () => {
  showing = []
  noted('tomatoes')
  await vi.advanceTimersByTimeAsync(BANNER_MS - 1)
  // One right behind it has its moment too.
  noted('lisbon')
  await vi.advanceTimersByTimeAsync(BANNER_MS - 1)
  expect(showing).toEqual(['tomatoes', 'lisbon'])
  await vi.advanceTimersByTimeAsync(1)
  expect(showing).toEqual([])
})

it('leaves it where it is if you go before then', async () => {
  showing = []
  noted('tomatoes')
  page.focused = false
  await vi.advanceTimersByTimeAsync(BANNER_MS)
  expect(showing).toEqual(['tomatoes'])
})
