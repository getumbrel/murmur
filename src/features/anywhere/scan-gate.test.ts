// @vitest-environment node
import { afterAll, beforeAll, expect } from 'vitest'
import type { Page } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'
import type { Gate, View } from './scan-gate.page'

// The scan gate: whatever Murmur's codes look like, they have to read. Each is
// drawn for real, in light and dark, photographed, seen the way a camera sees
// it, and read by the reader in Murmur's own app. And once Add a device's code
// has landed, nothing in it may move but the buddies.

declare const gate: Gate

const views: Record<string, View> = {
  'up close': { px: 4 },
  'far away': { px: 2 },
  'out of focus': { px: 4, blur: 0.35 },
  'in poor light': { px: 4, contrast: 0.35 },
  'squeezed hard': { px: 3, jpeg: 0.3 },
  'a little of each': { px: 4, blur: 0.25, contrast: 0.5, jpeg: 0.5 },
}

let page: Page
beforeAll(async () => {
  page = await openBrowser(new URL('./scan-gate.page.tsx', import.meta.url), { viewport: { width: 520, height: 640 }, deviceScaleFactor: 2 })
  await page.goto('https://murmur.test/')
}, 60_000)
afterAll(() => page?.context().browser()?.close())

/** What the reader in Murmur's app gets from a code on the page, seen in each of these ways. */
async function read<T extends string>(code: string, ways: Record<T, View>) {
  const png = (await page.locator(`[data-code="${code}"]`).screenshot({ animations: 'allow' })).toString('base64')
  return page.evaluate(
    async ([code, png, ways]) => Promise.all(ways.map(async ([way, view]) => [way, await gate.read(code, png, view)] as const)),
    [code, png, Object.entries<View>(ways)] as const,
  )
}

inBrowser.for(['light', 'dark'])('reads every code Murmur shows, however a camera sees it, in %s', async (theme) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const check = async (tilted: boolean, ways: Record<string, View>) => {
    for (const { name, text } of await page.evaluate(([theme, tilted]) => gate.show(theme, tilted), [theme, tilted] as const)) {
      for (const [way, said] of await read(name, ways)) expect.soft(said, `${name}, ${way}`).toBe(text)
    }
  }
  await check(false, views)
  await check(true, { 'at an angle': { px: 4 } })
  await page.emulateMedia({ reducedMotion: null })
})

inBrowser('holds perfectly still once it has landed, with no bird left over it', async () => {
  await page.evaluate(() => gate.land())
  await page.waitForFunction(() => !gate.flying())
  // The buddies, who blink and glance about, are masked.
  const still = () => page.locator('.flock-code').screenshot({ mask: [page.locator('.flock-code-mark')], animations: 'allow' })
  const landed = await still()
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(500)
    expect((await still()).equals(landed)).toBe(true)
  }
})

inBrowser('never reads as the old code while a new one takes its seats', async () => {
  const text = await page.evaluate(() => gate.renew(5))
  const now = async () => (await read('flock', { 'up close': { px: 4 } }))[0][1]
  const seen: (string | undefined)[] = []
  while (await page.evaluate(() => gate.flying())) seen.push(await now())
  // (Fewer on a busy machine, where each look takes longer.)
  expect(seen.length).toBeGreaterThan(2)
  expect(seen.filter((said) => said && said !== text)).toEqual([])
  expect(await now()).toBe(text)
})

inBrowser('lifts off into the larger buddies, at a few milliseconds a frame', async () => {
  const { beats, cost } = await page.evaluate(() => gate.lift())
  expect(beats).toEqual(['wide', 'swap', 'clear', 'landed'])
  expect(await page.evaluate(() => gate.flying())).toBe(false)
  // (Headless Chromium draws in software: a device is quicker.)
  expect(cost).toBeLessThan(8)
})
