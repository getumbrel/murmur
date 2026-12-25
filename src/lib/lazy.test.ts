// @vitest-environment node
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, expect } from 'vitest'
import type { Page } from 'playwright'
import { inBrowser, openBrowser } from '@/ui/browser-page'

let page: Page
/** How many more times the part is cut off on its way. */
let cuts = 0
/** Whether Murmur's server answers. */
let there = true

beforeAll(async () => {
  page = await openBrowser(new URL('./lazy.page.tsx', import.meta.url))
  await page.exposeFunction('cut', () => cuts-- > 0)
  await page.route('https://murmur.test/', (route) => {
    if (route.request().method() !== 'HEAD') return route.fallback()
    return there ? route.fulfill({ headers: { 'murmur-app-floor': '0.1.0' } }) : route.abort()
  })
}, 60_000)
afterAll(() => page?.context().browser()?.close())
beforeEach(() => page?.evaluate(() => sessionStorage.clear()).catch(() => {}))

const open = (scene: string) => page.goto('https://murmur.test/?scene=' + scene)
const see = (words: string, tag: string) => page.locator(tag, { hasText: words }).waitFor()
/** How many pages have loaded since. */
const loads = () => {
  let count = 0
  page.on('load', () => count++)
  return () => count
}

inBrowser('asks for a part until the connection is back, with what stands in for it on screen', async () => {
  cuts = 2
  there = false
  const began = Date.now()
  await open('words')
  await see('A message', 'em')
  await see('A message', 'strong')
  expect(cuts).toBe(-1)
  // Half a second later, then a second.
  expect(Date.now() - began).toBeGreaterThan(1400)
})

inBrowser('goes on showing what stands in for a part Murmur no longer has', async () => {
  cuts = 2
  there = true
  const failed = page.waitForEvent('console', (said) => said.type() === 'error')
  await open('words')
  await failed
  await see('A message', 'em')
})

inBrowser('loads the page anew for a screen Murmur no longer has, and only once', async () => {
  there = true
  cuts = 2
  const loaded = loads()
  await open('screen')
  await see('A screen', 'strong')
  expect(loaded()).toBe(2)

  cuts = Infinity
  await open('screen')
  await see('Can’t open this right now', 'h1')
  expect(loaded()).toBe(3)
  // Starting again isn't going back to the same place.
  await page.evaluate(() => sessionStorage.setItem('murmur:place', '[{"path":"/chat/default/abc"}]'))
  await page.getByRole('button', { name: 'Start again' }).click()
  await page.waitForURL('https://murmur.test/')
  expect(await page.evaluate(() => sessionStorage.getItem('murmur:place'))).toBe(null)
})

inBrowser('says at once that it can’t open when there’s no Murmur to load it from', async () => {
  there = false
  const loaded = loads()
  await open('undrawable')
  await see('Can’t open this right now', 'h1')
  expect(loaded()).toBe(1)
})

inBrowser('leaves the chat standing around a message that can’t be drawn, and tries it again once it changes', async () => {
  await open('chat')
  await see('Hello', 'p')
  await page.getByRole('button', { name: 'Break' }).click()
  await see('Can’t show this part of the chat.', 'p')
  await see('The one before', 'p')
  await page.getByRole('button', { name: 'Mend' }).click()
  await see('Mended', 'p')
})

inBrowser('asks for the page again when its own code was cut off', async () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
  let asked = 0
  await page.route('https://murmur.test/index.html', (route) => route.fulfill({ contentType: 'text/html', body: html }))
  await page.route('**/src/main.tsx', (route) =>
    ++asked < 3
      ? route.abort('connectionreset')
      : route.fulfill({ contentType: 'text/javascript', body: `root.innerHTML = '<p>Murmur</p>'; dispatchEvent(new Event('murmur:here'))` }),
  )
  await page.goto('https://murmur.test/index.html')
  await see('Murmur', 'p')
  expect(asked).toBe(3)
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0)
})
