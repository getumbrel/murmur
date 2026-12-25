// @vitest-environment node
import { afterAll, beforeAll, expect } from 'vitest'
import type { Page } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'

let page: Page
beforeAll(async () => {
  page = await openBrowser(new URL('./shell.page.tsx', import.meta.url), { viewport: { width: 390, height: 844 } })
  // Whatever rises stays at its first frame.
  const inspector = await page.context().newCDPSession(page)
  await inspector.send('Animation.enable')
  await inspector.send('Animation.setPlaybackRate', { playbackRate: 0 })
}, 60_000)
afterAll(() => page?.context().browser()?.close())

/** How much there is to see of each part of the screen with that title. */
async function seen(title: string) {
  await page.getByRole('heading', { name: title }).waitFor({ state: 'attached' })
  return page.locator('.animate-rise, .hero-in').evaluateAll((parts) => parts.map((part) => getComputedStyle(part).opacity))
}

inBrowser.each([
  ['This iPhone’s Murmur', '?mock=connected'],
  ['This phone’s Murmur', '/?mock=connected&device=phone'],
  ['Can’t reach your Murmur', '/?mock=unreachable'],
  ['Open a different Murmur?', '/?mock=connected&code=murmur://anywhere/' + 'a'.repeat(69)],
])('the app’s own page is all there as it comes up over Murmur: %s', async (title, at) => {
  await page.goto('https://murmur.test/__app' + at)
  // (Its title, the line under it, its own thing and its buttons.)
  expect(await seen(title)).toEqual(['1', '1', '1', '1'])
})

inBrowser('its next screen rises in, and so does a first one with no Murmur under it', async () => {
  await page.goto('https://murmur.test/__app/?mock=connected')
  await page.getByRole('button', { name: 'Add another Murmur' }).click()
  expect(await seen('Connect to your Murmur')).toEqual(['0', '0', '0'])
  await page.goto('https://murmur.test/__app/?mock=none')
  expect(await seen('Connect to your Murmur')).toEqual(['0', '0', '0'])
  // (Standing in for Murmur, at Murmur's own address.)
  await page.goto('https://murmur.test/?mock=unreachable')
  expect(await seen('Can’t reach your Murmur')).toEqual(['0', '0', '0', '0'])
})
