import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Page } from 'playwright'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { inBrowser, openBrowser } from './browser-page'
import { Buddy, BuddyStack } from './buddy'
import { DRESSED } from './christmas.page'

/** The pieces in a drawing: what's inside each picture on it. */
const pieces = (html: string) => [...html.matchAll(/src="data:image\/svg\+xml,([^"]+)"/g)].map(([, svg]) => decodeURIComponent(svg).replace(/^<svg[^>]*>|<\/svg>$/g, ''))
const buddy = (props: Partial<Parameters<typeof Buddy>[0]>) => renderToStaticMarkup(createElement(Buddy, { hue: 278, ...props }))
const heads = (html: string) => html.match(/buddy-(hat|antlers)"/g)?.length ?? 0

describe('what the Buddies wear', () => {
  afterEach(() => vi.useRealTimers())
  const on = (...day: [number, number, number, number, number, number]) => vi.setSystemTime(new Date(...day))

  it('goes on as the 25th of December begins where you are, and off as the 6th of January ends', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const dressed = () => heads(DRESSED.map((seed) => buddy({ seed })).join(''))
    on(2026, 11, 24, 23, 59, 59)
    expect(dressed()).toBe(0)
    on(2026, 11, 25, 0, 0, 0)
    expect(dressed()).toBe(4)
    on(2027, 0, 6, 23, 59, 59)
    expect(dressed()).toBe(4)
    on(2027, 0, 7, 0, 0, 0)
    expect(dressed()).toBe(0)
    on(2026, 10, 25, 12, 0, 0)
    expect(dressed()).toBe(0)
  })

  it('is an agent’s own, the same at every size, moving or still', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    on(2026, 11, 27, 12, 0, 0)
    const seeds = [...DRESSED, 'murmur', 'atlas', 'moss', 'k3f9~default']
    for (const seed of seeds) {
      const small = pieces(buddy({ seed, size: 20 }))
      expect(small.length, seed).toBeGreaterThan(0)
      for (const size of [28, 44, 148]) expect(pieces(buddy({ seed, size })), seed).toEqual(expect.arrayContaining(small))
      const [still] = pieces(buddy({ seed, size: 20, still: true }))
      // (The drawings of a still one are put in its picture whole; only how they're turned differs.)
      for (const piece of small) expect(still, seed).toContain(piece)
    }
    // All four are about.
    expect(new Set(DRESSED.map((seed) => pieces(buddy({ seed, size: 20 })).join(''))).size).toBe(4)
  })

  it('hides no one in a group: the one in front of two others keeps its hat off', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    on(2026, 11, 27, 12, 0, 0)
    const group = (n: number) => renderToStaticMarkup(createElement(BuddyStack, { hues: [278, 28, 160].slice(0, n), seeds: DRESSED }))
    expect(heads(group(2))).toBe(2)
    expect(heads(group(3))).toBe(2)
    // It isn't left out of the fun.
    expect(group(3)).toContain('buddy-scarf')
  })
})

describe('with the app left open', () => {
  let page: Page
  beforeAll(async () => {
    page = await openBrowser(new URL('./christmas.page.tsx', import.meta.url), { viewport: { width: 640, height: 640 }, reducedMotion: 'reduce' })
  }, 60_000)
  afterAll(() => page?.context().browser()?.close())

  inBrowser('changes by itself at midnight, and leaves every face where it was', async () => {
    await page.clock.install({ time: new Date(2026, 11, 24, 23, 59, 45) })
    await page.goto('https://murmur.test/')
    await page.locator('img').first().waitFor()
    const hats = () => page.locator('.buddy-hat, .buddy-antlers').count()
    /** Where the feet of the still ones are, and how wide each is. */
    const stills = () => page.locator('img[width]').evaluateAll((all) => all.map((img) => {
      const { left, bottom, width } = img.getBoundingClientRect()
      return [left, bottom, width].map(Math.round)
    }))
    expect(await hats()).toBe(0)
    const before = await stills()
    expect(before).toHaveLength(9)
    // Two side by side are the same size.
    expect(before[4][2]).toBe(before[5][2])

    // (Each is drawn a frame or two later.)
    await page.clock.runFor(31_000)
    await expect.poll(hats).toBe(8)
    await expect.poll(stills).toEqual(before)

    await page.clock.setSystemTime(new Date(2027, 0, 7, 0, 0, 1))
    await page.clock.runFor(31_000)
    await expect.poll(hats).toBe(0)
  })

  inBrowser('has nothing it wears cut off at the edge of its picture', async () => {
    await page.clock.setSystemTime(new Date(2026, 11, 27))
    await page.goto('https://murmur.test/')
    const cut = await page.locator('.buddy img, img[width]').evaluateAll(async (all) => {
      const found = new Set<string>()
      for (const { src } of all as HTMLImageElement[]) {
        const img = new Image(), canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
        img.src = src
        await img.decode()
        const [w, h] = [(canvas.width = img.naturalWidth), (canvas.height = img.naturalHeight)]
        ctx.drawImage(img, 0, 0, w, h)
        const edge = [[0, 0, w, 1], [0, 0, 1, h], [w - 1, 0, 1, h], [0, h - 1, w, 1]]
        if (edge.some(([x, y, w, h]) => ctx.getImageData(x, y, w, h).data.some((v, i) => i % 4 === 3 && v > 8))) found.add(decodeURIComponent(src).slice(0, 400))
      }
      return [...found]
    })
    expect(cut).toEqual([])
  })
})
