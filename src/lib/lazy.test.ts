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

/** Murmur's own page, its code where the build puts it. */
const murmur = readFileSync(new URL('../../index.html', import.meta.url), 'utf8').replace('/src/main.tsx', '/assets/index.js')
const code = `root.innerHTML = '<p>Murmur</p>'; dispatchEvent(new Event('murmur:here'))`

inBrowser('asks for the page again when its own code was cut off', async () => {
  let asked = 0
  await page.route('https://murmur.test/index.html', (route) => route.fulfill({ contentType: 'text/html', body: murmur }))
  await page.route('**/assets/index.js', (route) =>
    ++asked < 3 ? route.abort('connectionreset') : route.fulfill({ contentType: 'text/javascript', body: code }),
  )
  await page.goto('https://murmur.test/index.html')
  await see('Murmur', 'p')
  expect(asked).toBe(3)
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0)
})

inBrowser.each(['before', 'after'])('asks for the page six more times when its styles never come, said %s its code runs, and not once more for what something else put in it', async (when) => {
  let asked = 0
  let missing = 'added.js'
  const html = murmur
    // Its waits are over a hundred times sooner.
    .replace('<head>', '<head><script>var later = setTimeout; setTimeout = (go, wait) => later(go, wait / 100)</script>')
    .replace('</head>', '<link rel="stylesheet" href="/assets/list.css"><link rel="stylesheet" href="/assets/index.css"></head>')
    // (On a busy phone it can come to that by itself: the code waits for the styles, but not for what's said of them.)
    .replace('type="module"', when === 'after' ? 'async type="module"' : 'type="module"')
    .replace('</body>', '<script src="https://elsewhere.test/added.js"></script></body>')
  await page.route(/index\.html|assets|added/, async (route) => {
    const url = route.request().url()
    if (url.endsWith(missing)) return void setTimeout(() => route.abort().catch(() => {}), when === 'after' ? 50 : 0)
    if (url.endsWith('.js')) return route.fulfill({ contentType: 'text/javascript', body: code })
    if (url.endsWith('.css')) return route.fulfill({ contentType: 'text/css', body: 'p { color: teal }' })
    asked++
    return route.fulfill({ contentType: 'text/html', body: html })
  })
  await page.goto('https://murmur.test/index.html')
  await see('Murmur', 'p')
  await page.waitForTimeout(500)
  expect(asked).toBe(1)

  missing = '.css'
  await page.goto('https://murmur.test/index.html')
  await expect.poll(() => asked).toBe(8)
  await page.waitForTimeout(500)
  expect(asked).toBe(8)
})
