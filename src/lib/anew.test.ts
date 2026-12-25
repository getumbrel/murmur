import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadAnew, served } from './anew'

let kept: Record<string, string>
const reload = vi.fn()

beforeEach(() => {
  kept = {}
  vi.useFakeTimers()
  vi.stubGlobal('location', { reload })
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => kept[key] ?? null, setItem: (key: string, value: string) => void (kept[key] = value) })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  reload.mockClear()
})

it('knows Murmur’s own answer from a sign-in page’s, an error’s and none', async () => {
  const headers = { 'murmur-app-floor': '0.1.0', 'murmur-version': '0.25.0' }
  const answers = [
    async () => new Response(null, { headers }),
    async () => new Response(null, { headers: { 'murmur-app-floor': '0.1.0' } }),
    async () => new Response(null),
    async () => new Response(null, { status: 502 }),
    () => Promise.reject(new TypeError()),
  ]
  const said = []
  for (const answer of answers) {
    vi.stubGlobal('fetch', answer)
    said.push(await served())
  }
  expect(said).toEqual([{ version: '0.25.0' }, { version: null }, undefined, undefined, undefined])
})

it('loads the page once, and again only a good while later', () => {
  expect([loadAnew(), loadAnew()]).toEqual([true, false])
  vi.advanceTimersByTime(11 * 60_000)
  expect(loadAnew()).toBe(true)
  expect(reload).toHaveBeenCalledTimes(2)
})

it('never loads it where that can’t be noted', () => {
  vi.stubGlobal('sessionStorage', undefined)
  expect(loadAnew()).toBe(false)
  expect(reload).not.toHaveBeenCalled()
})
